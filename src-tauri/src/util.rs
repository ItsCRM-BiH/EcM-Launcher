//! Utilitare comune: comenzi de sistem fara fereastra de consola, cu limita de timp.

use std::path::PathBuf;
use std::process::Command;

pub fn hidden_command(program: &str) -> Command {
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
pub fn output_timeout(mut cmd: Command, secs: u64) -> Option<std::process::Output> {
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


/// Cauta un program in PATH (echivalentul lui `which`).
pub fn which(program: &str) -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    std::env::split_paths(&paths).find_map(|dir| {
        let p = dir.join(program);
        if p.is_file() {
            return Some(p);
        }
        if cfg!(windows) {
            let exe = dir.join(format!("{program}.exe"));
            if exe.is_file() {
                return Some(exe);
            }
        }
        None
    })
}

/// Secunde de la 1970 (folosite ca nume de backup si pentru date).
pub fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}
