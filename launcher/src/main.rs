#![cfg_attr(windows, windows_subsystem = "windows")]

use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;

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

fn main() {
    let exe_dir = env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("."));

    let is_x64 = is_64bit_windows();
    let prefer_wv2 = exe_dir
        .join("runtime")
        .join(if is_x64 { "webview2-x64" } else { "webview2-x86" });
    let fallback_wv2 = exe_dir
        .join("runtime")
        .join(if is_x64 { "webview2-x86" } else { "webview2-x64" });
    let wv2_dir = if prefer_wv2.join("msedgewebview2.exe").is_file() {
        prefer_wv2
    } else {
        fallback_wv2
    };

    let app_name = if is_x64 { "Telnet-x64.exe" } else { "Telnet-x86.exe" };
    let target_app = exe_dir.join("bin").join(app_name);
    let fallback_app = exe_dir.join("bin").join("Telnet-x86.exe");
    let launch_path = if target_app.is_file() { target_app } else { fallback_app };

    let mut cmd = Command::new(launch_path);
    // 直接使用绿色包内免安装 WebView2 运行时，不安装、不写注册表、无 UAC 弹窗、双击秒开
    if wv2_dir.join("msedgewebview2.exe").is_file() {
        cmd.env("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", &wv2_dir);
    }
    let data_dir = exe_dir.join("data");
    let _ = std::fs::create_dir_all(&data_dir);
    cmd.env("WEBVIEW2_USER_DATA_FOLDER", &data_dir);

    let _ = cmd.spawn();
}
