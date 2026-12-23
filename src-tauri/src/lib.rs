mod diag;
mod gpu;
mod runtime;
mod saves;
mod shortcut;
mod updater;
mod util;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

/// Jocurile pornite din launcher: id joc -> PID.
#[derive(Default)]
struct AppState {
    running: Mutex<HashMap<String, u32>>,
    /// jocul cerut cu `--launch <id>` (dintr-o scurtatura de pe Desktop)
    pending_launch: Mutex<Option<String>>,
}

#[derive(Serialize)]
struct SystemInfo {
    os: String,
    os_version: String,
    cpu: String,
    cpu_cores: usize,
    ram_mb: u64,
    gpus: Vec<gpu::GpuInfo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LaunchRequest {
    game_id: String,
    exe: String,
    args: Vec<String>,
    env: HashMap<String, String>,
    working_dir: Option<String>,
    /// Comanda care "imbraca" executabilul, ex. ["wine"] sau ["gamemoderun", "mangohud"]
    wrapper: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LaunchResult {
    pid: u32,
    /// false cand jocul a pornit ca administrator: nu-i putem urmari iesirea
    tracked: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct GameExited {
    game_id: String,
    code: Option<i32>,
    seconds: u64,
}

#[derive(Serialize)]
struct LoadResult {
    settings: serde_json::Value,
    /// "backup" daca fisierul principal era stricat si am folosit copia de rezerva
    recovered: Option<String>,
}

/* ---------------- setari ---------------- */

fn config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn read_json(path: &Path) -> Option<serde_json::Value> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

#[tauri::command]
async fn load_settings(app: AppHandle) -> Result<LoadResult, String> {
    let dir = config_dir(&app)?;
    let main = dir.join("settings.json");
    let backup = dir.join("settings.bak.json");

    if !main.exists() {
        return Ok(LoadResult { settings: serde_json::Value::Null, recovered: None });
    }
    if let Some(v) = read_json(&main) {
        return Ok(LoadResult { settings: v, recovered: None });
    }
    // Fisier stricat (ex. curent cazut in timpul scrierii): il pastram pentru diagnostic
    // si revenim la ultima copie buna.
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let _ = std::fs::rename(&main, dir.join(format!("settings.corrupt-{stamp}.json")));
    log::warn!("settings.json era stricat; incerc copia de rezerva");
    match read_json(&backup) {
        Some(v) => Ok(LoadResult { settings: v, recovered: Some("backup".into()) }),
        None => Ok(LoadResult { settings: serde_json::Value::Null, recovered: Some("reset".into()) }),
    }
}

#[tauri::command]
async fn save_settings(app: AppHandle, settings: serde_json::Value) -> Result<(), String> {
    let dir = config_dir(&app)?;
    let main = dir.join("settings.json");
    let tmp = dir.join("settings.json.tmp");
    let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;

    // copie de rezerva a ultimei versiuni bune, apoi scriere atomica
    if read_json(&main).is_some() {
        let _ = std::fs::copy(&main, dir.join("settings.bak.json"));
    }
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &main).map_err(|e| e.to_string())
}

/* ---------------- sistem ---------------- */

#[tauri::command]
async fn system_info() -> SystemInfo {
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    sys.refresh_cpu_all();
    let cpu = sys
        .cpus()
        .first()
        .map(|c| c.brand().trim().to_string())
        .unwrap_or_default();
    SystemInfo {
        os: sysinfo::System::name().unwrap_or_else(|| std::env::consts::OS.into()),
        os_version: sysinfo::System::os_version().unwrap_or_default(),
        cpu,
        cpu_cores: sys.cpus().len(),
        ram_mb: sys.total_memory() / (1024 * 1024),
        gpus: gpu::detect(),
    }
}

#[tauri::command]
async fn pick_folder(app: AppHandle, title: String) -> Option<String> {
    app.dialog().file().set_title(title).blocking_pick_folder().map(|p| p.to_string())
}

/// Interfata il cere la pornire: daca launcher-ul a fost deschis dintr-o scurtatura.
#[tauri::command]
async fn take_pending_launch(state: State<'_, AppState>) -> Result<Option<String>, String> {
    Ok(state.pending_launch.lock().unwrap().take())
}

#[tauri::command]
fn app_meta(app: AppHandle) -> serde_json::Value {
    serde_json::json!({
        "version": app.package_info().version.to_string(),
        "repo": updater::REPO,
        "os": std::env::consts::OS,
    })
}

#[tauri::command]
async fn check_paths(paths: Vec<String>) -> Vec<bool> {
    paths.iter().map(|p| Path::new(p).is_file()).collect()
}

#[tauri::command]
async fn pick_executable(app: AppHandle) -> Option<String> {
    let mut dialog = app.dialog().file().set_title("Alege executabilul jocului");
    if cfg!(windows) {
        dialog = dialog.add_filter("Executabil", &["exe", "bat", "cmd"]);
    }
    dialog.blocking_pick_file().map(|p| p.to_string())
}

/* ---------------- pornire / oprire joc ---------------- */

#[cfg(windows)]
fn launch_elevated(exe: &Path, args: &[String], dir: Option<&Path>) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    // ghilimele simple PowerShell: ' se dubleaza
    let q = |s: &str| format!("'{}'", s.replace('\'', "''"));
    let arg_list = args
        .iter()
        .map(|a| if a.contains(' ') { format!("\"{a}\"") } else { a.clone() })
        .collect::<Vec<_>>()
        .join(" ");
    let mut script = format!("Start-Process -FilePath {} -Verb RunAs", q(&exe.to_string_lossy()));
    if !arg_list.is_empty() {
        script += &format!(" -ArgumentList {}", q(&arg_list));
    }
    if let Some(d) = dir {
        script += &format!(" -WorkingDirectory {}", q(&d.to_string_lossy()));
    }
    let out = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .creation_flags(0x0800_0000)
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err("Pornirea ca administrator a fost anulată.".into())
    }
}

#[cfg(not(windows))]
fn launch_elevated(_exe: &Path, _args: &[String], _dir: Option<&Path>) -> Result<(), String> {
    Err("Pornirea ca administrator există doar pe Windows.".into())
}

#[tauri::command]
async fn launch_game(
    app: AppHandle,
    state: State<'_, AppState>,
    req: LaunchRequest,
) -> Result<LaunchResult, String> {
    let exe = PathBuf::from(&req.exe);
    if !exe.is_file() {
        return Err(format!("Fișierul nu există: {}", req.exe));
    }
    if state.running.lock().unwrap().contains_key(&req.game_id) {
        return Err("Jocul rulează deja.".into());
    }
    let is_win_exe = exe
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("exe"))
        .unwrap_or(false);
    if !cfg!(windows) && is_win_exe && req.wrapper.is_empty() {
        return Err("Pe Linux, un .exe are nevoie de un wrapper: scrie „wine” (sau calea către Proton) la Wrapper, în editorul jocului.".into());
    }

    let mut cmd = if let Some((first, rest)) = req.wrapper.split_first() {
        let mut c = Command::new(first);
        c.args(rest).arg(&exe);
        c
    } else {
        Command::new(&exe)
    };
    cmd.args(&req.args).envs(&req.env);
    // Pe Linux jocul primeste propriul grup de procese, ca "Opreste" sa inchida
    // si procesele pornite de wrapper (wine, gamemoderun etc.).
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    let dir = req
        .working_dir
        .filter(|d| !d.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| exe.parent().map(Path::to_path_buf));
    if let Some(d) = &dir {
        if !d.is_dir() {
            return Err(format!("Folderul de lucru nu există: {}", d.display()));
        }
        cmd.current_dir(d);
    }

    log::info!("pornesc {} {:?} (wrapper {:?})", req.exe, req.args, req.wrapper);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            // 740 = ERROR_ELEVATION_REQUIRED: jocul cere drepturi de administrator
            if cfg!(windows) && e.raw_os_error() == Some(740) {
                log::info!("jocul cere administrator; pornesc cu UAC");
                launch_elevated(&exe, &req.args, dir.as_deref())?;
                return Ok(LaunchResult { pid: 0, tracked: false });
            }
            log::error!("nu am putut porni {}: {e}", req.exe);
            return Err(match e.kind() {
                std::io::ErrorKind::NotFound => format!("Nu găsesc programul: {}", req.wrapper.first().unwrap_or(&req.exe)),
                std::io::ErrorKind::PermissionDenied => "Fișierul nu poate fi executat (lipsesc drepturile de execuție).".into(),
                _ => format!("Nu am putut porni jocul: {e}"),
            });
        }
    };

    let pid = child.id();
    let game_id = req.game_id;
    state.running.lock().unwrap().insert(game_id.clone(), pid);

    // Asteptam jocul pe alt fir: masuram timpul jucat si readucem launcher-ul la final.
    std::thread::spawn(move || {
        let start = Instant::now();
        let code = child.wait().ok().and_then(|s| s.code());
        let seconds = start.elapsed().as_secs();
        log::info!("jocul {game_id} s-a inchis (cod {code:?}, {seconds}s)");
        app.state::<AppState>().running.lock().unwrap().remove(&game_id);
        if let Some(w) = app.get_webview_window("main") {
            if w.is_minimized().unwrap_or(false) {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }
        let _ = app.emit("game-exited", GameExited { game_id, code, seconds });
    });
    Ok(LaunchResult { pid, tracked: true })
}

#[tauri::command]
async fn running_games(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    Ok(state.running.lock().unwrap().keys().cloned().collect())
}

/// Opreste fortat un joc blocat (impreuna cu procesele pornite de el pe Windows).
#[tauri::command]
async fn stop_game(state: State<'_, AppState>, game_id: String) -> Result<(), String> {
    let pid = *state.running.lock().unwrap().get(&game_id).ok_or("Jocul nu rulează.")?;
    log::warn!("opresc fortat jocul {game_id} (pid {pid})");
    #[cfg(windows)]
    let status = {
        use std::os::windows::process::CommandExt;
        Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(0x0800_0000)
            .status()
    };
    #[cfg(not(windows))]
    let status = Command::new("kill").args(["-TERM", "--", &format!("-{pid}")]).status();
    match status {
        Ok(s) if s.success() => Ok(()),
        _ => Err("Nu am putut opri jocul.".into()),
    }
}

/// Scrie un fisier cu setarile grafice langa joc, pentru jocurile/modurile care il pot citi.
#[tauri::command]
async fn write_game_config(exe: String, file_name: String, contents: String) -> Result<String, String> {
    let name = Path::new(&file_name)
        .file_name()
        .ok_or("Nume de fișier invalid")?
        .to_owned();
    let dir = Path::new(&exe).parent().ok_or("Folder invalid")?;
    let target = dir.join(name);
    std::fs::write(&target, contents).map_err(|e| {
        format!("Nu pot scrie {} ({e}). Jocul poate fi într-un folder protejat, ca Program Files.", target.display())
    })?;
    Ok(target.to_string_lossy().into_owned())
}

#[tauri::command]
async fn open_folder(app: AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let p = Path::new(&path);
    let dir = if p.is_file() { p.parent().unwrap_or(p) } else { p };
    if !dir.exists() {
        return Err(format!("Folderul nu există: {}", dir.display()));
    }
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn open_log_dir(app: AppHandle) -> Result<(), String> {
    let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    open_folder(app, dir.to_string_lossy().into_owned()).await
}

/// Erorile din interfata ajung in acelasi jurnal cu cele din backend.
#[tauri::command]
fn log_frontend(level: String, message: String) {
    match level.as_str() {
        "error" => log::error!("[ui] {message}"),
        "warn" => log::warn!("[ui] {message}"),
        _ => log::info!("[ui] {message}"),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use tauri_plugin_log::{RotationStrategy, Target, TargetKind};

    tauri::Builder::default()
        // trebuie sa fie primul: a doua pornire doar aduce in fata fereastra existenta
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
            // scurtatura folosita cat launcher-ul era deja deschis
            if let Some(id) = shortcut::launch_arg(&args) {
                let _ = app.emit("launch-request", id);
            }
        }))
        .plugin(
            tauri_plugin_log::Builder::new()
                .clear_targets()
                .target(Target::new(TargetKind::LogDir { file_name: Some("ecm-launcher".into()) }))
                .target(Target::new(TargetKind::Stdout))
                .level(log::LevelFilter::Info)
                .max_file_size(1_000_000)
                .rotation_strategy(RotationStrategy::KeepOne)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState {
            pending_launch: Mutex::new(shortcut::launch_arg(&std::env::args().collect::<Vec<_>>())),
            ..Default::default()
        })
        .invoke_handler(tauri::generate_handler![
            system_info,
            check_paths,
            load_settings,
            save_settings,
            pick_executable,
            launch_game,
            running_games,
            stop_game,
            write_game_config,
            open_folder,
            open_log_dir,
            log_frontend,
            pick_folder,
            take_pending_launch,
            app_meta,
            saves::backup_saves,
            saves::list_backups,
            saves::restore_backup,
            saves::delete_backup,
            saves::backups_dir,
            shortcut::create_shortcut,
            runtime::runtime_status,
            updater::check_update,
            updater::install_update,
            updater::open_url,
            diag::diagnose_exe
        ])
        .setup(|app| {
            log::info!("EcM Launcher {} pornit", app.package_info().version);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("eroare la pornirea EcM Launcher");
}
