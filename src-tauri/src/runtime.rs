//! Verifica componentele de care au nevoie majoritatea jocurilor.
//! Multe erori de tipul "lipseste MSVCP140.dll" sau "d3dx9_43.dll" vin de aici.

#[allow(unused_imports)]
use crate::util::{hidden_command, output_timeout, which};
use serde::Serialize;

#[derive(Serialize)]
pub struct Component {
    pub id: String,
    pub name: String,
    /// None = nu se poate verifica
    pub installed: Option<bool>,
    pub detail: String,
    pub url: String,
}

fn comp(id: &str, name: &str, installed: Option<bool>, detail: impl Into<String>, url: &str) -> Component {
    Component { id: id.into(), name: name.into(), installed, detail: detail.into(), url: url.into() }
}

#[cfg(windows)]
fn reg_value(key: &str, value: &str) -> Option<String> {
    let mut cmd = hidden_command("reg");
    cmd.args(["query", key, "/v", value]);
    let out = output_timeout(cmd, 5)?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .find(|l| l.trim_start().starts_with(value))
        .and_then(|l| l.split_whitespace().last().map(str::to_string))
}

#[cfg(windows)]
pub fn status() -> Vec<Component> {
    use std::path::Path;
    let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into());
    let mut out = vec![];

    // Visual C++ 2015-2022 (x64 si x86)
    let vc = |arch: &str, node: &str| {
        let key = format!(r"HKLM\SOFTWARE\{node}Microsoft\VisualStudio\14.0\VC\Runtimes\{arch}");
        let ok = reg_value(&key, "Installed").map(|v| v == "0x1").unwrap_or(false);
        let ver = reg_value(&key, "Version").unwrap_or_default();
        (ok, ver)
    };
    let (x64, v64) = vc("x64", "");
    out.push(comp("vc64", "Visual C++ 2015–2022 (x64)", Some(x64), v64, "https://aka.ms/vs/17/release/vc_redist.x64.exe"));
    let (x86, v86) = vc("x86", r"WOW6432Node\");
    out.push(comp("vc86", "Visual C++ 2015–2022 (x86)", Some(x86), v86, "https://aka.ms/vs/17/release/vc_redist.x86.exe"));

    // DirectX 9-11 componente vechi (June 2010)
    let dx = Path::new(&windir).join(r"System32\d3dx9_43.dll").is_file()
        && Path::new(&windir).join(r"System32\xinput1_3.dll").is_file();
    out.push(comp("dx", "DirectX End-User Runtime (jocuri vechi)", Some(dx), "d3dx9 / xinput1_3",
        "https://www.microsoft.com/download/details.aspx?id=35"));

    // .NET Desktop Runtime
    let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".into());
    let dn = Path::new(&pf).join(r"dotnet\shared\Microsoft.WindowsDesktop.App");
    let mut vers: Vec<String> = std::fs::read_dir(&dn)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    vers.sort();
    out.push(comp("dotnet", ".NET Desktop Runtime", Some(!vers.is_empty()), vers.join(", "),
        "https://dotnet.microsoft.com/download/dotnet"));

    // WebView2 (necesar launcher-ului)
    let guid = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    let wv = reg_value(&format!(r"HKLM\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{guid}"), "pv")
        .or_else(|| reg_value(&format!(r"HKCU\Software\Microsoft\EdgeUpdate\Clients\{guid}"), "pv"))
        .filter(|v| v != "0.0.0.0");
    out.push(comp("webview2", "Microsoft Edge WebView2", Some(wv.is_some()), wv.unwrap_or_default(),
        "https://developer.microsoft.com/microsoft-edge/webview2/"));
    out
}

#[cfg(not(windows))]
pub fn status() -> Vec<Component> {
    let ver = |prog: &str, arg: &str| -> String {
        let mut c = hidden_command(prog);
        c.arg(arg);
        output_timeout(c, 4)
            .map(|o| String::from_utf8_lossy(&o.stdout).lines().next().unwrap_or("").trim().to_string())
            .unwrap_or_default()
    };
    let has = |p: &str| which(p).is_some();
    let vulkan = ["/usr/share/vulkan/icd.d", "/etc/vulkan/icd.d"]
        .iter()
        .any(|d| std::fs::read_dir(d).map(|mut r| r.next().is_some()).unwrap_or(false));
    vec![
        comp("wine", "Wine (pentru jocuri .exe)", Some(has("wine")), if has("wine") { ver("wine", "--version") } else { String::new() }, "https://wiki.winehq.org/Download"),
        comp("vulkan", "Driver Vulkan (DXVK / VKD3D)", Some(vulkan), "", "https://github.com/doitsujin/dxvk/wiki/Driver-support"),
        comp("gamemode", "Feral GameMode (opțional)", Some(has("gamemoderun")), "", "https://github.com/FeralInteractive/gamemode"),
        comp("mangohud", "MangoHud (opțional, FPS pe ecran)", Some(has("mangohud")), "", "https://github.com/flightlessmango/MangoHud"),
    ]
}

#[tauri::command]
pub async fn runtime_status() -> Vec<Component> {
    status()
}
