//! Actualizare automata din Releases-ul de pe GitHub.
//! Verifica ultimul release, descarca installerul, ii verifica SHA256-ul
//! (din SHA256SUMS.txt sau din textul release-ului) si il porneste.

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

/// Repository-ul din care vin actualizarile.
pub const REPO: &str = "ItsCRM-BiH/EcM-Launcher";

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current: String,
    pub latest: String,
    pub newer: bool,
    pub notes: String,
    pub page: String,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: u64,
    pub sha256: Option<String>,
}

#[derive(Serialize, Clone)]
struct Progress {
    done: u64,
    total: u64,
}

fn agent() -> Result<ureq::Agent, String> {
    let tls = native_tls::TlsConnector::new().map_err(|e| e.to_string())?;
    Ok(ureq::AgentBuilder::new()
        .tls_connector(Arc::new(tls))
        .try_proxy_from_env(true)
        .timeout_connect(std::time::Duration::from_secs(10))
        .timeout_read(std::time::Duration::from_secs(30))
        .user_agent(concat!("EcM-Launcher/", env!("CARGO_PKG_VERSION")))
        .build())
}

fn get_json(url: &str) -> Result<serde_json::Value, String> {
    let resp = agent()?
        .get(url)
        .set("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| match e {
            ureq::Error::Status(404, _) => "Nu există încă niciun release publicat (sau repository-ul e privat).".to_string(),
            ureq::Error::Status(403, _) => "GitHub a limitat temporar cererile. Încearcă peste câteva minute.".to_string(),
            ureq::Error::Status(c, _) => format!("GitHub a răspuns cu eroarea {c}."),
            ureq::Error::Transport(t) => format!("Fără conexiune la GitHub: {t}"),
        })?;
    let text = resp.into_string().map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

fn parse_ver(v: &str) -> Vec<u64> {
    v.trim()
        .trim_start_matches(['v', 'V'])
        .split(['-', '+'])
        .next()
        .unwrap_or("")
        .split('.')
        .map(|p| p.parse().unwrap_or(0))
        .collect()
}

fn is_newer(latest: &str, current: &str) -> bool {
    let (mut a, mut b) = (parse_ver(latest), parse_ver(current));
    let n = a.len().max(b.len());
    a.resize(n, 0);
    b.resize(n, 0);
    a > b
}

/// Cauta pe o linie numele fisierului si un hash de 64 de caractere hex.
fn find_hash(text: &str, file: &str) -> Option<String> {
    text.lines().filter(|l| l.contains(file)).find_map(|l| {
        l.split(|c: char| !c.is_ascii_hexdigit())
            .find(|w| w.len() == 64)
            .map(|w| w.to_ascii_lowercase())
    })
}

fn pick_asset(assets: &[serde_json::Value]) -> Option<&serde_json::Value> {
    let name = |a: &serde_json::Value| a["name"].as_str().unwrap_or("").to_ascii_lowercase();
    if cfg!(windows) {
        assets.iter().find(|a| name(a).ends_with("setup.exe"))
            .or_else(|| assets.iter().find(|a| name(a).ends_with(".msi")))
    } else {
        assets.iter().find(|a| name(a).ends_with(".appimage"))
    }
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<UpdateInfo, String> {
    let rel = get_json(&format!("https://api.github.com/repos/{REPO}/releases/latest"))?;
    let latest = rel["tag_name"].as_str().unwrap_or("").to_string();
    let current = app.package_info().version.to_string();
    let notes = rel["body"].as_str().unwrap_or("").to_string();
    let assets = rel["assets"].as_array().cloned().unwrap_or_default();
    let asset = pick_asset(&assets);
    let asset_name = asset.and_then(|a| a["name"].as_str()).map(str::to_string);

    // SHA256: intai din SHA256SUMS.txt, apoi din textul release-ului
    let mut sha256 = None;
    if let Some(name) = &asset_name {
        if let Some(sums) = assets.iter().find(|a| a["name"].as_str().map(|n| n.eq_ignore_ascii_case("SHA256SUMS.txt")).unwrap_or(false)) {
            if let Some(url) = sums["browser_download_url"].as_str() {
                if let Ok(r) = agent()?.get(url).call() {
                    sha256 = r.into_string().ok().and_then(|t| find_hash(&t, name));
                }
            }
        }
        if sha256.is_none() {
            sha256 = find_hash(&notes, name);
        }
    }

    Ok(UpdateInfo {
        newer: is_newer(&latest, &current),
        current,
        latest,
        notes,
        page: rel["html_url"].as_str().unwrap_or("").to_string(),
        asset_url: asset.and_then(|a| a["browser_download_url"].as_str()).map(str::to_string),
        asset_size: asset.and_then(|a| a["size"].as_u64()).unwrap_or(0),
        asset_name,
        sha256,
    })
}

/// Descarca installerul, verifica hash-ul si il porneste; launcher-ul se inchide.
#[tauri::command]
pub async fn install_update(app: AppHandle, url: String, name: String, sha256: Option<String>) -> Result<(), String> {
    if !url.starts_with("https://github.com/") && !url.starts_with("https://objects.githubusercontent.com/") {
        return Err("Adresă de descărcare neașteptată.".into());
    }
    let file_name = std::path::Path::new(&name).file_name().ok_or("Nume invalid")?.to_owned();
    let dir = std::env::temp_dir().join("ecm-launcher-update");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(file_name);

    let resp = agent()?.get(&url).call().map_err(|e| format!("Descărcare eșuată: {e}"))?;
    let total: u64 = resp.header("Content-Length").and_then(|v| v.parse().ok()).unwrap_or(0);
    let mut reader = resp.into_reader();
    let mut file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut done = 0u64;
    let mut last_emit = 0u64;
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("Descărcare întreruptă: {e}"))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        hasher.update(&buf[..n]);
        done += n as u64;
        if done - last_emit > 256 * 1024 || done == total {
            last_emit = done;
            let _ = app.emit("update-progress", Progress { done, total });
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    drop(file);
    if total > 0 && done != total {
        let _ = std::fs::remove_file(&path);
        return Err("Descărcarea e incompletă. Încearcă din nou.".into());
    }

    let got = format!("{:x}", hasher.finalize());
    if let Some(expected) = sha256.filter(|s| !s.is_empty()) {
        if !got.eq_ignore_ascii_case(&expected) {
            let _ = std::fs::remove_file(&path);
            log::error!("SHA256 gresit pentru {name}: {got} != {expected}");
            return Err("Fișierul descărcat nu corespunde (SHA256 diferit). Actualizarea a fost oprită.".into());
        }
    }
    log::info!("actualizare descarcata: {} ({done} octeti, sha256 {got})", path.display());

    #[cfg(not(windows))]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755));
    }
    std::process::Command::new(&path)
        .spawn()
        .map_err(|e| format!("Nu am putut porni installerul: {e}"))?;
    // installerul trebuie sa poata inlocui executabilul
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub async fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    if !url.starts_with("https://") {
        return Err("Doar adrese https.".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn versions() {
        assert!(is_newer("v0.2.0", "0.1.0"));
        assert!(is_newer("v1.0", "0.9.9"));
        assert!(!is_newer("v0.1.0", "0.1.0"));
        assert!(!is_newer("v0.1.0-beta", "0.1.0"));
        assert!(!is_newer("", "0.1.0"));
    }
    /// Cerere reala catre GitHub (ruleaza cu: cargo test -- --ignored)
    #[test]
    #[ignore]
    fn live_github() {
        let rel = get_json("https://api.github.com/repos/tauri-apps/tauri/releases/latest").unwrap();
        assert!(rel["tag_name"].as_str().is_some());
        println!("ultimul release tauri: {}", rel["tag_name"]);
    }
    #[test]
    fn hashes() {
        let body = "- `EcM-Launcher-Setup.exe`: `8CC245E20B0540C4A251E7AA96AA4D8961B6C08A37522231C18612E8415466B8`\n- other";
        assert_eq!(find_hash(body, "EcM-Launcher-Setup.exe").unwrap(), "8cc245e20b0540c4a251e7aa96aa4d8961b6c08a37522231c18612e8415466b8");
        let sums = "9c68b6766956e0098ee1b4aea0f21de77041bf9b310b079983804d12f370f19c  EcM-Launcher-win64-portable.zip";
        assert!(find_hash(sums, "EcM-Launcher-Setup.exe").is_none());
    }
}
