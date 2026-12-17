#![cfg_attr(windows, windows_subsystem = "windows")]

use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const WV2_GUID: &str = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";

fn is_64bit_windows() -> bool {
    if env::var_os("PROCESSOR_ARCHITEW6432").is_some() {
        return true;
    }
    if let Ok(arch) = env::var("PROCESSOR_ARCHITECTURE") {
        if arch.eq_ignore_ascii_case("AMD64") || arch.eq_ignore_ascii_case("ARM64") {
            return true;
        }
    }
    Path::new(r"C:\Windows\SysWOW64").exists()
}

fn reg_has_wv2(key: &str) -> bool {
    let mut cmd = Command::new("reg");
    cmd.args(["query", key, "/v", "pv"]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let Ok(out) = cmd.output() else {
        return false;
    };
    if !out.status.success() {
        return false;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    // 确保 pv 值存在且非 0.0.0.0
    text.lines().any(|line| {
        line.contains("pv") && line.contains("REG_SZ") && !line.trim_end().ends_with("0.0.0.0")
    })
}

fn is_webview2_installed() -> bool {
    let keys = [
        format!(r"HKLM\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{WV2_GUID}"),
        format!(r"HKLM\SOFTWARE\Microsoft\EdgeUpdate\Clients\{WV2_GUID}"),
        format!(r"HKCU\SOFTWARE\Microsoft\EdgeUpdate\Clients\{WV2_GUID}"),
    ];
    keys.iter().any(|k| reg_has_wv2(k))
}

fn main() {
    let exe_dir = env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("."));

    let is_x64 = is_64bit_windows();

    if !is_webview2_installed() {
        let installer_name = if is_x64 {
            "MicrosoftEdgeWebView2RuntimeInstallerX64.exe"
        } else {
            "MicrosoftEdgeWebView2RuntimeInstallerX86.exe"
        };
        let installer = exe_dir.join("runtime").join(installer_name);
        if installer.is_file() {
            let _ = Command::new(&installer)
                .args(["/silent", "/install"])
                .status();
        }
    }

    let app_name = if is_x64 { "Telnet-x64.exe" } else { "Telnet-x86.exe" };
    let target_app = exe_dir.join("bin").join(app_name);
    let fallback_app = exe_dir.join("bin").join("Telnet-x86.exe");

    let launch_path = if target_app.is_file() {
        target_app
    } else {
        fallback_app
    };

    let _ = Command::new(launch_path).spawn();
}
