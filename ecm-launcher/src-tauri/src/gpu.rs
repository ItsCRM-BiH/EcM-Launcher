//! Detectarea placii video si a memoriei VRAM pe Windows si Linux.
//! Fara drivere sau SDK-uri: folosim nvidia-smi daca exista, apoi sursele native
//! ale sistemului (registry pe Windows, /sys si lspci pe Linux).

use serde::Serialize;
use std::process::Command;

#[derive(Debug, Clone, Serialize)]
pub struct GpuInfo {
    pub name: String,
    pub vendor: String,
    /// VRAM in MiB (0 daca nu s-a putut afla)
    pub vram_mb: u64,
    pub source: String,
}

#[cfg_attr(not(windows), allow(dead_code))]
fn vendor_from_name(name: &str) -> String {
    let n = name.to_lowercase();
    if n.contains("nvidia") || n.contains("geforce") || n.contains("rtx") || n.contains("quadro") {
        "NVIDIA".into()
    } else if n.contains("amd") || n.contains("radeon") || n.contains("ati ") {
        "AMD".into()
    } else if n.contains("intel") || n.contains("arc") || n.contains("iris") || n.contains("uhd") {
        "Intel".into()
    } else {
        "Necunoscut".into()
    }
}

fn hidden_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Ruleaza o comanda externa, dar renunta dupa `secs` secunde (un driver blocat
/// sau un PowerShell lent nu trebuie sa tina pe loc launcher-ul).
fn output_timeout(mut cmd: Command, secs: u64) -> Option<std::process::Output> {
    use std::process::Stdio;
    use std::time::{Duration, Instant};
    let mut child = cmd.stdout(Stdio::piped()).stderr(Stdio::null()).stdin(Stdio::null()).spawn().ok()?;
    let deadline = Instant::now() + Duration::from_secs(secs);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return child.wait_with_output().ok(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(40)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                log::warn!("comanda de detectare GPU a depasit {secs}s si a fost oprita");
                return None;
            }
        }
    }
}

/// nvidia-smi functioneaza identic pe Windows si Linux cand driverul NVIDIA e instalat.
fn from_nvidia_smi() -> Vec<GpuInfo> {
    let mut cmd = hidden_command("nvidia-smi");
    cmd.args(["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
    let Some(out) = output_timeout(cmd, 5) else { return vec![] };
    if !out.status.success() {
        return vec![];
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| {
            let mut parts = line.split(',').map(str::trim);
            let name = parts.next()?.to_string();
            let vram = parts.next()?.parse::<u64>().ok()?;
            Some(GpuInfo {
                vendor: "NVIDIA".into(),
                name,
                vram_mb: vram,
                source: "nvidia-smi".into(),
            })
        })
        .collect()
}

#[cfg(windows)]
fn from_os() -> Vec<GpuInfo> {
    // Win32_VideoController.AdapterRAM se opreste la 4 GB, asa ca citim
    // HardwareInformation.qwMemorySize direct din clasa de drivere de display.
    let script = r#"
$ErrorActionPreference='SilentlyContinue'
$present = @(Get-CimInstance Win32_VideoController | Where-Object { $_.Status -eq 'OK' } | ForEach-Object { $_.Name })
$base='HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}'
Get-ChildItem $base | Where-Object { $_.PSChildName -match '^\d{4}$' } | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath
  if ($p.DriverDesc -and ($present.Count -eq 0 -or $present -contains $p.DriverDesc)) {
    $q = $p.'HardwareInformation.qwMemorySize'
    $m = $p.'HardwareInformation.MemorySize'
    if ($m -is [byte[]]) { $m = [BitConverter]::ToUInt32($m,0) }
    $mem = if ($q) { [uint64]$q } elseif ($m) { [uint64]$m } else { 0 }
    "{0}|{1}" -f $p.DriverDesc, $mem
  }
}
"#;
    let mut cmd = hidden_command("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script]);
    let Some(out) = output_timeout(cmd, 10) else { return vec![] };
    let mut seen = std::collections::HashSet::new();
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| {
            let (name, mem) = line.trim().rsplit_once('|')?;
            let name = name.trim().to_string();
            if name.is_empty() || name.contains("Basic Display") || !seen.insert(name.clone()) {
                return None;
            }
            let bytes = mem.trim().parse::<u64>().unwrap_or(0);
            Some(GpuInfo {
                vendor: vendor_from_name(&name),
                name,
                vram_mb: bytes / (1024 * 1024),
                source: "registry".into(),
            })
        })
        .collect()
}

#[cfg(not(windows))]
fn from_os() -> Vec<GpuInfo> {
    use std::fs;
    let mut gpus = vec![];
    let Ok(entries) = fs::read_dir("/sys/class/drm") else { return gpus };
    let mut cards: Vec<_> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.starts_with("card") && !n.contains('-'))
                .unwrap_or(false)
        })
        .collect();
    cards.sort();

    for card in cards {
        let dev = card.join("device");
        let read = |f: &str| fs::read_to_string(dev.join(f)).map(|s| s.trim().to_string()).ok();
        let vendor_id = read("vendor").unwrap_or_default();
        let vendor = match vendor_id.as_str() {
            "0x10de" => "NVIDIA",
            "0x1002" => "AMD",
            "0x8086" => "Intel",
            _ => "Necunoscut",
        }
        .to_string();

        // amdgpu (si unele drivere Intel) expun VRAM-ul direct
        let vram_mb = read("mem_info_vram_total")
            .and_then(|v| v.parse::<u64>().ok())
            .map(|b| b / (1024 * 1024))
            .unwrap_or(0);

        // Numele comercial il luam din lspci, folosind slotul PCI
        let slot = read("uevent").and_then(|u| {
            u.lines()
                .find_map(|l| l.strip_prefix("PCI_SLOT_NAME=").map(str::to_string))
        });
        let name = slot
            .and_then(|s| {
                let mut c = hidden_command("lspci");
                c.args(["-vmm", "-s", &s]);
                output_timeout(c, 3)
            })
            .and_then(|o| {
                String::from_utf8_lossy(&o.stdout)
                    .lines()
                    .find_map(|l| l.strip_prefix("Device:").map(|d| d.trim().to_string()))
            })
            .unwrap_or_else(|| format!("{vendor} GPU"));

        gpus.push(GpuInfo {
            name: format!("{vendor} {name}").replace("NVIDIA NVIDIA", "NVIDIA"),
            vendor,
            vram_mb,
            source: "sysfs".into(),
        });
    }
    gpus
}

/// Returneaza placile video, cea mai puternica (cel mai mult VRAM) prima.
pub fn detect() -> Vec<GpuInfo> {
    let mut gpus = from_nvidia_smi();
    for g in from_os() {
        // nu dublam placile NVIDIA deja gasite cu nvidia-smi
        if g.vendor == "NVIDIA" && gpus.iter().any(|x| x.vendor == "NVIDIA") {
            continue;
        }
        gpus.push(g);
    }
    gpus.sort_by(|a, b| b.vram_mb.cmp(&a.vram_mb));
    gpus
}
