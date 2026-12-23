//! Diagnostic pentru jocurile care se inchid imediat dupa pornire.
//! Citeste lista de DLL-uri importate direct de executabil (formatul PE)
//! si verifica pe care Windows nu le-ar gasi.

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingDll {
    pub dll: String,
    /// componenta care contine DLL-ul, daca o stim
    pub component: Option<String>,
    pub url: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnosis {
    /// "x64" sau "x86"
    pub arch: String,
    /// executabil compilat pentru consola Xbox (cere biblioteci care nu exista pe PC)
    pub xbox_console: bool,
    pub imports: usize,
    pub missing: Vec<MissingDll>,
}

/// Biblioteci de sistem ale consolei Xbox (GDK pentru Xbox One / Series X|S).
/// Nu exista pe Windows; un exe care le cere e un executabil de consola.
fn is_xbox_console_dll(dll: &str) -> bool {
    let d = dll.to_ascii_lowercase();
    let d = d.trim_end_matches(".dll");
    d.ends_with("_xs") || d.ends_with("_x")
        || ["acphal", "xcrdapi", "xmem", "xapu", "xg", "xgameruntime.thunks", "xgameplatform", "xboxgip",
            "ttsaudio", "xamaudio", "xamlib", "xboxservices", "combase_xbox", "appnotify_xbox"]
            .contains(&d)
}

/// DLL-urile cunoscute -> componenta si linkul oficial de descarcare.
fn component_for(dll: &str, x64: bool) -> Option<(String, String)> {
    let d = dll.to_ascii_lowercase();
    let arch = if x64 { "x64" } else { "x86" };
    let vc = |year: &str, url: &str| Some((format!("Visual C++ {year} ({arch})"), url.to_string()));
    if ["msvcp140", "vcruntime140", "vcruntime140_1", "concrt140", "vcomp140", "msvcp140_1", "msvcp140_2", "vccorlib140"]
        .iter()
        .any(|n| d.starts_with(n))
    {
        return vc("2015–2022", &format!("https://aka.ms/vs/17/release/vc_redist.{arch}.exe"));
    }
    if d.starts_with("msvcr120") || d.starts_with("msvcp120") {
        return vc("2013", &format!("https://aka.ms/highdpimfc2013{arch}enu"));
    }
    if d.starts_with("msvcr110") || d.starts_with("msvcp110") {
        return vc("2012", "https://www.microsoft.com/download/details.aspx?id=30679");
    }
    if d.starts_with("msvcr100") || d.starts_with("msvcp100") {
        return vc("2010", "https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist");
    }
    if d.starts_with("d3dx9_") || d.starts_with("d3dx10") || d.starts_with("d3dx11") || d.starts_with("d3dcompiler_4")
        || d.starts_with("xinput1_") || d.starts_with("x3daudio") || d.starts_with("xaudio2_") || d.starts_with("xapofx")
    {
        return Some(("DirectX End-User Runtime (June 2010)".into(), "https://www.microsoft.com/download/details.aspx?id=35".into()));
    }
    if d.starts_with("physxloader") || d.starts_with("physxcore") || d.starts_with("physxcooking") {
        return Some(("NVIDIA PhysX System Software".into(), "https://www.nvidia.com/drivers/physx/physx-9-21-0713-driver/".into()));
    }
    if d.starts_with("openal32") {
        return Some(("OpenAL".into(), "https://www.openal.org/downloads/".into()));
    }
    None
}

fn search_dirs(exe: &Path, working_dir: Option<&Path>, x64: bool) -> Vec<PathBuf> {
    let mut dirs = vec![];
    if let Some(p) = exe.parent() {
        dirs.push(p.to_path_buf());
    }
    if let Some(w) = working_dir {
        dirs.push(w.to_path_buf());
    }
    let windir = PathBuf::from(std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into()));
    // un exe pe 32 de biti vede SysWOW64 in locul lui System32
    dirs.push(windir.join(if x64 { "System32" } else { "SysWOW64" }));
    dirs.push(windir.clone());
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    dirs
}

pub fn diagnose(exe: &Path, working_dir: Option<&Path>) -> Result<Diagnosis, String> {
    let bytes = std::fs::read(exe).map_err(|e| format!("Nu pot citi executabilul: {e}"))?;
    let pe = goblin::pe::PE::parse(&bytes).map_err(|_| "Fișierul nu e un executabil Windows valid.".to_string())?;
    let x64 = pe.is_64;
    let dirs = search_dirs(exe, working_dir, x64);

    let mut missing = vec![];
    for lib in &pe.libraries {
        let lower = lib.to_ascii_lowercase();
        // seturile API (api-ms-win-*, ext-ms-*) sunt rezolvate intern de Windows
        if lower.starts_with("api-ms-") || lower.starts_with("ext-ms-") {
            continue;
        }
        if dirs.iter().any(|d| d.join(lib).is_file()) {
            continue;
        }
        if is_xbox_console_dll(lib) {
            missing.push(MissingDll { dll: lib.to_string(), component: Some("Xbox Series X|S".into()), url: None });
            continue;
        }
        let comp = component_for(lib, x64);
        missing.push(MissingDll {
            dll: lib.to_string(),
            component: comp.as_ref().map(|c| c.0.clone()),
            url: comp.map(|c| c.1),
        });
    }
    log::info!("diagnostic {}: {} importuri, lipsesc {:?}", exe.display(), pe.libraries.len(),
        missing.iter().map(|m| &m.dll).collect::<Vec<_>>());
    let xbox_console = missing.iter().filter(|m| is_xbox_console_dll(&m.dll)).count() >= 2;
    Ok(Diagnosis { arch: if x64 { "x64".into() } else { "x86".into() }, xbox_console, imports: pe.libraries.len(), missing })
}

#[tauri::command]
pub async fn diagnose_exe(exe: String, working_dir: Option<String>) -> Result<Diagnosis, String> {
    let wd = working_dir.filter(|w| !w.trim().is_empty()).map(PathBuf::from);
    diagnose(Path::new(&exe), wd.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_components() {
        assert!(component_for("MSVCP140.dll", true).unwrap().0.contains("2015–2022 (x64)"));
        assert!(component_for("VCRUNTIME140_1.dll", false).unwrap().1.ends_with("vc_redist.x86.exe"));
        assert!(component_for("d3dx9_43.dll", true).unwrap().0.contains("DirectX"));
        assert!(component_for("game_engine.dll", true).is_none());
        for d in ["xg_xs.dll", "d3d12_xs.dll", "xmem.dll", "AcpHal.dll", "xapu.dll", "XCRDAPI.dll"] {
            assert!(is_xbox_console_dll(d), "{d}");
        }
        assert!(!is_xbox_console_dll("steam_api64.dll"));
        assert!(!is_xbox_console_dll("d3d12.dll"));
    }

    /// Executabilul Windows al launcher-ului, daca a fost construit (cross-compile).
    #[test]
    fn parse_real_exe() {
        let exe = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/x86_64-pc-windows-gnu/release/ecm-launcher.exe");
        if !exe.is_file() {
            return;
        }
        let d = diagnose(&exe, None).unwrap();
        assert_eq!(d.arch, "x64");
        assert!(d.imports > 5);
        // pe Linux nu exista System32, deci DLL-urile de sistem apar ca "lipsa";
        // WebView2Loader.dll e langa exe, deci trebuie gasit
        assert!(!d.missing.iter().any(|m| m.dll.eq_ignore_ascii_case("WebView2Loader.dll")));
        assert!(d.missing.iter().any(|m| m.dll.eq_ignore_ascii_case("KERNEL32.dll")));
    }
}
