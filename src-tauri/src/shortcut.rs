//! Scurtaturi pe Desktop care deschid EcM Launcher si pornesc direct un joc
//! (cu setarile grafice din launcher): `EcM Launcher.exe --launch <id joc>`.

#[allow(unused_imports)]
use crate::util::{hidden_command, output_timeout};
use std::path::PathBuf;

fn clean_name(name: &str) -> String {
    let n: String = name
        .chars()
        .filter(|c| !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
        .collect();
    let n = n.trim().trim_end_matches('.').to_string();
    if n.is_empty() { "Joc".into() } else { n }
}

/// Executabilul launcher-ului. Pentru AppImage folosim fisierul .AppImage, nu
/// calea temporara din interiorul lui.
fn launcher_path() -> Result<PathBuf, String> {
    if let Some(p) = std::env::var_os("APPIMAGE") {
        return Ok(PathBuf::from(p));
    }
    std::env::current_exe().map_err(|e| e.to_string())
}

/// Citeste `--launch <id>` din argumentele de pornire.
pub fn launch_arg(args: &[String]) -> Option<String> {
    let i = args.iter().position(|a| a == "--launch")?;
    let id = args.get(i + 1)?;
    id.chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        .then(|| id.clone())
}

#[cfg(windows)]
#[tauri::command]
pub async fn create_shortcut(game_id: String, name: String, icon: String) -> Result<String, String> {
    launch_arg(&["--launch".into(), game_id.clone()]).ok_or("Identificator invalid")?;
    let exe = launcher_path()?;
    let q = |s: &str| format!("'{}'", s.replace('\'', "''"));
    let script = format!(
        "$d=[Environment]::GetFolderPath('Desktop');\
         $p=Join-Path $d {name};\
         $s=(New-Object -ComObject WScript.Shell).CreateShortcut($p);\
         $s.TargetPath={exe};$s.Arguments={args};\
         $s.WorkingDirectory={wd};$s.IconLocation={icon};\
         $s.Description='EcM Launcher';$s.Save();$p",
        name = q(&format!("{}.lnk", clean_name(&name))),
        exe = q(&exe.to_string_lossy()),
        args = q(&format!("--launch {game_id}")),
        wd = q(&exe.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default()),
        icon = q(&format!("{icon},0")),
    );
    let mut cmd = hidden_command("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script]);
    let out = output_timeout(cmd, 15).ok_or("PowerShell nu a răspuns.")?;
    let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if !out.status.success() || path.is_empty() {
        return Err("Nu am putut crea scurtătura pe Desktop.".into());
    }
    log::info!("scurtatura creata: {path}");
    Ok(path)
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn create_shortcut(game_id: String, name: String, icon: String) -> Result<String, String> {
    use std::os::unix::fs::PermissionsExt;
    launch_arg(&["--launch".into(), game_id.clone()]).ok_or("Identificator invalid")?;
    let exe = launcher_path()?;
    let home = PathBuf::from(std::env::var_os("HOME").ok_or("HOME lipsește")?);
    let name = clean_name(&name);
    let entry = format!(
        "[Desktop Entry]\nType=Application\nName={name}\nComment=Pornit cu EcM Launcher\n\
         Exec=\"{}\" --launch {game_id}\nIcon={}\nCategories=Game;\nTerminal=false\n",
        exe.display(),
        if icon.ends_with(".png") || icon.ends_with(".svg") { icon.as_str() } else { "applications-games" }
    );
    // meniul de aplicatii
    let apps = home.join(".local/share/applications");
    std::fs::create_dir_all(&apps).map_err(|e| e.to_string())?;
    let file = format!("ecm-{game_id}.desktop");
    std::fs::write(apps.join(&file), &entry).map_err(|e| e.to_string())?;
    // si Desktop-ul, daca exista
    let desktop = crate::util::which("xdg-user-dir")
        .and_then(|_| output_timeout({ let mut c = hidden_command("xdg-user-dir"); c.arg("DESKTOP"); c }, 3))
        .map(|o| PathBuf::from(String::from_utf8_lossy(&o.stdout).trim()))
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| home.join("Desktop"));
    let target = if desktop.is_dir() { desktop.join(&file) } else { apps.join(&file) };
    std::fs::write(&target, &entry).map_err(|e| e.to_string())?;
    let _ = std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755));
    Ok(target.to_string_lossy().into_owned())
}
