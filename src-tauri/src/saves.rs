//! Backup si restaurare pentru salvarile jocurilor.
//! Fiecare backup e o copie a folderului de salvari in
//! <date aplicatie>/backups/<id joc>/<secunde>[-eticheta]/

use crate::util::now_secs;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// Cate backup-uri pastram pe joc (cele vechi se sterg automat).
const KEEP: usize = 15;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub id: String,
    pub date: u64,
    pub label: String,
    pub size_bytes: u64,
    pub files: u64,
}

fn safe_id(id: &str) -> Result<&str, String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Identificator invalid".into());
    }
    Ok(id)
}

fn game_dir(app: &AppHandle, game_id: &str) -> Result<PathBuf, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(base.join("backups").join(safe_id(game_id)?))
}

/// Copiaza recursiv; intoarce (fisiere, octeti).
fn copy_dir(from: &Path, to: &Path) -> std::io::Result<(u64, u64)> {
    fs::create_dir_all(to)?;
    let (mut files, mut bytes) = (0, 0);
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        let target = to.join(entry.file_name());
        if ty.is_dir() {
            let (f, b) = copy_dir(&entry.path(), &target)?;
            files += f;
            bytes += b;
        } else if ty.is_file() {
            bytes += fs::copy(entry.path(), &target)?;
            files += 1;
        }
    }
    Ok((files, bytes))
}

fn dir_stats(dir: &Path) -> (u64, u64) {
    let mut files = 0;
    let mut bytes = 0;
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            match e.file_type() {
                Ok(t) if t.is_dir() => {
                    let (f, b) = dir_stats(&e.path());
                    files += f;
                    bytes += b;
                }
                Ok(t) if t.is_file() => {
                    files += 1;
                    bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
                }
                _ => {}
            }
        }
    }
    (files, bytes)
}

fn parse_name(name: &str) -> Option<(u64, String)> {
    let (ts, label) = name.split_once('-').unwrap_or((name, ""));
    Some((ts.parse().ok()?, label.to_string()))
}

fn list(dir: &Path) -> Vec<BackupInfo> {
    let mut out: Vec<BackupInfo> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let (date, label) = parse_name(&name)?;
            let (files, size_bytes) = dir_stats(&e.path());
            Some(BackupInfo { id: name, date, label, size_bytes, files })
        })
        .collect();
    out.sort_by(|a, b| b.date.cmp(&a.date).then(b.id.cmp(&a.id)));
    out
}

fn backup_into(app: &AppHandle, game_id: &str, saves_dir: &str, label: &str) -> Result<BackupInfo, String> {
    let src = Path::new(saves_dir);
    if saves_dir.trim().is_empty() || !src.is_dir() {
        return Err("Folderul de salvări nu există. Alege-l din nou în editorul jocului.".into());
    }
    let root = game_dir(app, game_id)?;
    // doua backup-uri in aceeasi secunda: mutam marcajul de timp o secunda mai departe
    let mut ts = now_secs();
    let make = |ts: u64| if label.is_empty() { ts.to_string() } else { format!("{ts}-{label}") };
    let mut target = root.join(make(ts));
    while target.exists() {
        ts += 1;
        target = root.join(make(ts));
    }
    let (files, size_bytes) = copy_dir(src, &target).map_err(|e| {
        let _ = fs::remove_dir_all(&target);
        format!("Backup eșuat: {e}. Închide jocul dacă rulează și încearcă din nou.")
    })?;
    log::info!("backup salvari {game_id}: {files} fisiere, {size_bytes} octeti");

    // pastram doar cele mai noi KEEP
    for old in list(&root).into_iter().skip(KEEP) {
        let _ = fs::remove_dir_all(root.join(&old.id));
    }
    let id = target.file_name().unwrap().to_string_lossy().into_owned();
    let (date, label) = parse_name(&id).unwrap_or((now_secs(), String::new()));
    Ok(BackupInfo { id, date, label, size_bytes, files })
}

#[tauri::command]
pub async fn backup_saves(app: AppHandle, game_id: String, saves_dir: String, label: Option<String>) -> Result<BackupInfo, String> {
    let label: String = label
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(20)
        .collect();
    backup_into(&app, &game_id, &saves_dir, &label)
}

#[tauri::command]
pub async fn list_backups(app: AppHandle, game_id: String) -> Result<Vec<BackupInfo>, String> {
    Ok(list(&game_dir(&app, &game_id)?))
}

/// Restaureaza un backup peste folderul de salvari. Inainte facem un backup
/// al starii curente, ca restaurarea sa poata fi anulata.
#[tauri::command]
pub async fn restore_backup(app: AppHandle, game_id: String, backup_id: String, saves_dir: String) -> Result<(), String> {
    let root = game_dir(&app, &game_id)?;
    let src = root.join(safe_id(&backup_id)?);
    if !src.is_dir() {
        return Err("Backup-ul nu mai există.".into());
    }
    if saves_dir.trim().is_empty() {
        return Err("Alege mai întâi folderul de salvări în editorul jocului.".into());
    }
    let dst = Path::new(&saves_dir);
    if dst.is_dir() && dir_stats(dst).0 > 0 {
        backup_into(&app, &game_id, &saves_dir, "inainte")?;
    }
    copy_dir(&src, dst).map_err(|e| format!("Restaurare eșuată: {e}. Închide jocul și încearcă din nou."))?;
    log::info!("restaurat backup {backup_id} pentru {game_id}");
    Ok(())
}

#[tauri::command]
pub async fn delete_backup(app: AppHandle, game_id: String, backup_id: String) -> Result<(), String> {
    let dir = game_dir(&app, &game_id)?.join(safe_id(&backup_id)?);
    fs::remove_dir_all(dir).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backups_dir(app: AppHandle, game_id: String) -> Result<String, String> {
    let dir = game_dir(&app, &game_id)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copy_list_and_prune() {
        let tmp = std::env::temp_dir().join(format!("ecm-test-{}", now_secs()));
        let saves = tmp.join("saves");
        fs::create_dir_all(saves.join("slot1")).unwrap();
        fs::write(saves.join("slot1/save.dat"), b"progress-1").unwrap();
        fs::write(saves.join("profile.cfg"), b"cfg").unwrap();

        let root = tmp.join("backups");
        // 17 backup-uri cu marcaje de timp diferite; dupa curatare trebuie sa ramana 15
        for i in 0..17u64 {
            let (f, b) = copy_dir(&saves, &root.join(format!("{}", 1000 + i))).unwrap();
            assert_eq!((f, b), (2, 13));
        }
        for old in list(&root).into_iter().skip(KEEP) {
            fs::remove_dir_all(root.join(&old.id)).unwrap();
        }
        let l = list(&root);
        assert_eq!(l.len(), KEEP);
        assert_eq!(l[0].id, "1016"); // cel mai nou primul
        assert_eq!(l[0].files, 2);

        // restaurare: copiem peste salvarile "pierdute"
        fs::write(saves.join("slot1/save.dat"), b"corupt").unwrap();
        copy_dir(&root.join("1016"), &saves).unwrap();
        assert_eq!(fs::read(saves.join("slot1/save.dat")).unwrap(), b"progress-1");

        assert_eq!(parse_name("1700000000-inainte"), Some((1700000000, "inainte".into())));
        assert!(safe_id("../etc").is_err());
        fs::remove_dir_all(&tmp).unwrap();
    }

    #[test]
    fn shortcut_args() {
        let a: Vec<String> = ["ecm.exe", "--launch", "abc-123"].iter().map(|s| s.to_string()).collect();
        assert_eq!(crate::shortcut::launch_arg(&a).as_deref(), Some("abc-123"));
        let bad: Vec<String> = ["ecm.exe", "--launch", "x; rm -rf"].iter().map(|s| s.to_string()).collect();
        assert!(crate::shortcut::launch_arg(&bad).is_none());
    }
}
