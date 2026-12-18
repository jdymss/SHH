#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cloud;
mod hosts;
mod monitor;
mod rdp;
mod rdp_client;
#[cfg(windows)]
mod rdp_win;
mod ssh;
mod sshconfig;

use hosts::Host;
use serde_json::{json, Value};
use ssh::{Cmd, ListResult, SessionHandle};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use tokio::sync::oneshot;

#[derive(Default)]
struct AppState {
    sessions: Mutex<HashMap<String, SessionHandle>>,
    rdp_sessions: Mutex<HashMap<String, rdp_client::RdpSessionHandle>>,
    #[cfg(windows)]
    native_rdp: Mutex<HashMap<String, rdp_win::NativeRdpHandle>>,
}

fn tx_for(state: &State<'_, AppState>, sid: &str) -> Result<std::sync::mpsc::Sender<Cmd>, String> {
    state
        .sessions
        .lock()
        .unwrap()
        .get(sid)
        .map(|h| h.tx.clone())
        .ok_or_else(|| "会话不存在或已断开".to_string())
}

#[tauri::command]
async fn list_hosts() -> Result<Vec<Host>, String> {
    Ok(hosts::load_hosts())
}

#[tauri::command]
async fn read_ssh_config() -> Result<Vec<sshconfig::SshConfigEntry>, String> {
    Ok(sshconfig::read_ssh_config())
}

#[tauri::command]
async fn read_ssh_config_raw() -> Result<Value, String> {
    let (path, content) = sshconfig::read_raw()?;
    Ok(json!({ "path": path, "content": content }))
}

#[tauri::command]
async fn write_ssh_config_raw(content: String) -> Result<(), String> {
    sshconfig::write_raw(&content)
}

#[tauri::command]
async fn transfer_cancel(state: State<'_, AppState>, task_id: String) -> Result<(), String> {
    let sessions = state.sessions.lock().unwrap();
    if sessions.is_empty() {
        return Err("没有活动会话".into());
    }
    // 广播到所有会话工作线程；非本线程的任务会被忽略
    for h in sessions.values() {
        let _ = h.tx.send(Cmd::Cancel { task_id: task_id.clone() });
    }
    Ok(())
}

#[tauri::command]
async fn save_host(mut host: Host, password: Option<String>) -> Result<Host, String> {
    if host.id.is_empty() {
        // 新建时命中同 (地址,端口,用户名) 的已有主机 → 合并更新，避免重复设备
        let all = hosts::load_hosts();
        if let Some(old) = all
            .iter()
            .find(|h| h.protocol == host.protocol && h.host == host.host && h.port == host.port && h.username == host.username)
        {
            host.id = old.id.clone();
        } else {
            host.id = uuid::Uuid::new_v4().to_string();
        }
    }
    if host.name.trim().is_empty() {
        host.name = host.host.clone();
    }
    if host.group.trim().is_empty() {
        host.group = "默认分组".into();
    }
    let mut all = hosts::load_hosts();
    match all.iter_mut().find(|h| h.id == host.id) {
        Some(old) => *old = host.clone(),
        None => all.push(host.clone()),
    }
    hosts::save_hosts(&all)?;
    match password {
        Some(p) if !p.is_empty() && host.save_password => hosts::set_secret(&host.id, &p)?,
        _ if !host.save_password => hosts::delete_secret(&host.id),
        _ => {}
    }
    Ok(host)
}

#[tauri::command]
async fn delete_host(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let mut all = hosts::load_hosts();
    all.retain(|h| h.id != id);
    hosts::save_hosts(&all)?;
    hosts::delete_secret(&id);
    // 关闭该主机的活动会话
    let mut sessions = state.sessions.lock().unwrap();
    let sids: Vec<String> = sessions
        .iter()
        .filter(|(_, h)| h.host_id == id)
        .map(|(k, _)| k.clone())
        .collect();
    for sid in sids {
        if let Some(h) = sessions.remove(&sid) {
            let _ = h.tx.send(Cmd::Disconnect);
        }
    }
    Ok(())
}

#[tauri::command]
async fn connect_host(
    app: AppHandle,
    state: State<'_, AppState>,
    host_id: String,
    password: Option<String>,
    cols: u32,
    rows: u32,
) -> Result<Value, String> {
    let host = hosts::load_hosts()
        .into_iter()
        .find(|h| h.id == host_id)
        .ok_or("主机不存在")?;
    let provided = password.filter(|p| !p.is_empty());
    if let Some(p) = &provided {
        if host.save_password {
            let _ = hosts::set_secret(&host.id, p);
        }
    }
    let secret = provided.or_else(|| hosts::get_secret(&host_id));
    let h = host.clone();
    let outcome =
        tokio::task::spawn_blocking(move || ssh::connect(app, h, secret, cols, rows))
            .await
            .map_err(|e| e.to_string())??;
    let title = host.name.clone();
    state.sessions.lock().unwrap().insert(
        outcome.session_id.clone(),
        SessionHandle {
            tx: outcome.tx,
            host_id: host.id.clone(),
            title: title.clone(),
        },
    );
    Ok(json!({
        "session_id": outcome.session_id,
        "title": title,
        "host_id": host.id,
        "latency_ms": outcome.latency_ms,
    }))
}

#[tauri::command]
async fn term_write(state: State<'_, AppState>, session_id: String, data: String) -> Result<(), String> {
    tx_for(&state, &session_id)?.send(Cmd::Input(data.into_bytes())).map_err(|_| "会话已关闭".into())
}

#[tauri::command]
async fn term_resize(state: State<'_, AppState>, session_id: String, cols: u32, rows: u32) -> Result<(), String> {
    tx_for(&state, &session_id)?.send(Cmd::Resize(cols, rows)).map_err(|_| "会话已关闭".into())
}

#[tauri::command]
async fn disconnect(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    if let Some(h) = state.sessions.lock().unwrap().remove(&session_id) {
        let _ = h.tx.send(Cmd::Disconnect);
    }
    Ok(())
}

#[tauri::command]
async fn monitor_start(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    tx_for(&state, &session_id)?.send(Cmd::MonitorStart).map_err(|_| "会话已关闭".into())
}

#[tauri::command]
async fn monitor_stop(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    tx_for(&state, &session_id)?.send(Cmd::MonitorStop).map_err(|_| "会话已关闭".into())
}

#[tauri::command]
async fn sftp_list(state: State<'_, AppState>, session_id: String, path: String) -> Result<ListResult, String> {
    let tx = tx_for(&state, &session_id)?;
    let (reply_tx, reply_rx) = oneshot::channel();
    tx.send(Cmd::List { path, reply: reply_tx }).map_err(|_| "会话已关闭")?;
    tokio::time::timeout(std::time::Duration::from_secs(20), reply_rx)
        .await
        .map_err(|_| "读取目录超时".to_string())?
        .map_err(|_| "会话已关闭".to_string())?
}

#[tauri::command]
async fn sftp_mkdir(state: State<'_, AppState>, session_id: String, path: String) -> Result<(), String> {
    let tx = tx_for(&state, &session_id)?;
    let (reply_tx, reply_rx) = oneshot::channel();
    tx.send(Cmd::Mkdir { path, reply: reply_tx }).map_err(|_| "会话已关闭")?;
    reply_rx.await.map_err(|_| "会话已关闭".to_string())?
}

#[tauri::command]
async fn sftp_remove(state: State<'_, AppState>, session_id: String, path: String, is_dir: bool) -> Result<(), String> {
    let tx = tx_for(&state, &session_id)?;
    let (reply_tx, reply_rx) = oneshot::channel();
    tx.send(Cmd::Remove { path, is_dir, reply: reply_tx }).map_err(|_| "会话已关闭")?;
    reply_rx.await.map_err(|_| "会话已关闭".to_string())?
}

#[tauri::command]
async fn sftp_download(state: State<'_, AppState>, session_id: String, remote: String, local: String) -> Result<String, String> {
    let tx = tx_for(&state, &session_id)?;
    let task_id = uuid::Uuid::new_v4().to_string();
    tx.send(Cmd::Download { remote, local, task_id: task_id.clone() }).map_err(|_| "会话已关闭")?;
    Ok(task_id)
}

#[tauri::command]
async fn sftp_upload(state: State<'_, AppState>, session_id: String, local: String, remote: String) -> Result<String, String> {
    let tx = tx_for(&state, &session_id)?;
    let task_id = uuid::Uuid::new_v4().to_string();
    tx.send(Cmd::Upload { local, remote, task_id: task_id.clone() }).map_err(|_| "会话已关闭")?;
    Ok(task_id)
}

#[tauri::command]
fn get_host_password(host_id: String) -> Option<String> {
    hosts::get_secret(&host_id)
}

#[tauri::command]
async fn check_update() -> Result<Value, String> {
    let resp = reqwest::Client::builder()
        .user_agent("Telnet-update-check")
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?
        .get("https://api.github.com/repos/jdymss/SHH/releases/latest")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("网络请求失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let j: Value = resp.json().await.map_err(|e| e.to_string())?;
    let assets = j["assets"].as_array();
    #[cfg(target_os = "macos")]
    let setup = {
        let prefer_zip = if cfg!(target_arch = "aarch64") {
            "macOS-arm64.app.zip"
        } else {
            "macOS-x64.app.zip"
        };
        let prefer_dmg = if cfg!(target_arch = "aarch64") {
            "aarch64.dmg"
        } else {
            "x64.dmg"
        };
        assets
            .and_then(|a| {
                a.iter()
                    .find(|x| x["name"].as_str().map(|n| n.ends_with(prefer_zip)).unwrap_or(false))
                    .or_else(|| {
                        a.iter().find(|x| x["name"].as_str().map(|n| n.ends_with(prefer_dmg)).unwrap_or(false))
                    })
                    .or_else(|| {
                        a.iter().find(|x| x["name"].as_str().map(|n| n.ends_with(".app.zip")).unwrap_or(false))
                    })
                    .or_else(|| {
                        a.iter().find(|x| x["name"].as_str().map(|n| n.ends_with(".dmg")).unwrap_or(false))
                    })
            })
            .and_then(|x| x["browser_download_url"].as_str())
            .map(|s| s.to_string())
    };
    #[cfg(not(target_os = "macos"))]
    let setup = {
        let prefer_suffix = if cfg!(target_arch = "x86") {
            "x86-setup.exe"
        } else {
            "x64-setup.exe"
        };
        assets
            .and_then(|a| {
                a.iter()
                    .find(|x| x["name"].as_str().map(|n| n.ends_with(prefer_suffix)).unwrap_or(false))
                    .or_else(|| {
                        a.iter().find(|x| x["name"].as_str().map(|n| n.ends_with("setup.exe")).unwrap_or(false))
                    })
            })
            .and_then(|x| x["browser_download_url"].as_str())
            .map(|s| s.to_string())
    };
    Ok(json!({ "tag_name": j["tag_name"], "html_url": j["html_url"], "setup": setup }))
}

#[tauri::command]
async fn download_update(app: AppHandle, url: String, name: String, dir: Option<String>) -> Result<String, String> {
    use tauri::Emitter;
    use tokio::io::AsyncWriteExt;
    let dir = match dir.filter(|d| !d.trim().is_empty()) {
        Some(d) => std::path::PathBuf::from(d),
        None => std::env::temp_dir().join("LinuxSSH-update"),
    };
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建保存目录：{e}"))?;
    let dest = dir.join(&name);
    let resp = reqwest::Client::new()
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("下载失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("下载失败：HTTP {}", resp.status()));
    }
    let total = resp.content_length().unwrap_or(0);
    let mut got: u64 = 0;
    let mut last_emit: u64 = 0;
    let mut file = tokio::fs::File::create(&dest).await.map_err(|e| e.to_string())?;
    let mut resp = resp;
    while let Some(chunk) = resp.chunk().await.map_err(|e| format!("下载中断：{e}"))? {
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        got += chunk.len() as u64;
        if got - last_emit > 262_144 {
            last_emit = got;
            let _ = app.emit("update:progress", json!({ "transferred": got, "total": total }));
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    let _ = app.emit("update:progress", json!({ "transferred": got, "total": total }));
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
async fn install_update(app: AppHandle, path: String, dir: Option<String>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = &dir;
        let lower = path.to_ascii_lowercase();
        if lower.ends_with(".zip") {
            let extract_dir = std::env::temp_dir().join("Telnet-update-extract");
            let _ = std::fs::remove_dir_all(&extract_dir);
            std::fs::create_dir_all(&extract_dir).map_err(|e| format!("无法创建解压目录：{e}"))?;
            let status = std::process::Command::new("/usr/bin/ditto")
                .args(["-xk", &path])
                .arg(&extract_dir)
                .status()
                .map_err(|e| format!("解压更新包失败：{e}"))?;
            if !status.success() {
                return Err("解压更新包失败（ditto 返回非零状态）".to_string());
            }
            let src_app = std::fs::read_dir(&extract_dir)
                .map_err(|e| format!("读取解压目录失败：{e}"))?
                .filter_map(|e| e.ok())
                .map(|e| e.path())
                .find(|p| p.extension().and_then(|s| s.to_str()) == Some("app"))
                .ok_or_else(|| "更新包中未找到 .app 应用包".to_string())?;

            let target_app = std::env::current_exe()
                .ok()
                .and_then(|exe| {
                    exe.ancestors()
                        .find(|a| a.extension().and_then(|s| s.to_str()) == Some("app"))
                        .map(|p| p.to_path_buf())
                })
                .filter(|p| {
                    let s = p.to_string_lossy();
                    !s.starts_with("/Volumes/") && !s.contains("AppTranslocation")
                })
                .unwrap_or_else(|| std::path::PathBuf::from("/Applications/Telnet.app"));

            std::process::Command::new("/bin/sh")
                .arg("-c")
                .arg("sleep 1; rm -rf \"$2\" && /usr/bin/ditto \"$1\" \"$2\" && /usr/bin/xattr -cr \"$2\" && /usr/bin/open -n \"$2\"")
                .arg("telnet-updater")
                .arg(&src_app)
                .arg(&target_app)
                .spawn()
                .map_err(|e| format!("启动 macOS 更新脚本失败：{e}"))?;
            app.exit(0);
            return Ok(());
        }
        std::process::Command::new("/usr/bin/open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("打开安装包失败：{e}"))?;
        return Ok(());
    }

    #[cfg(not(target_os = "macos"))]
    {
        // 静默安装：安装器钩子会先卸载旧版（保留 APPDATA 配置），装完自动拉起新版
        // 安装目录：用户指定优先；否则跟随当前 exe 所在目录，避免静默装回默认路径
        let target = dir
            .filter(|d| !d.trim().is_empty())
            .or_else(|| {
                std::env::current_exe()
                    .ok()
                    .and_then(|p| p.parent().map(|p| p.to_string_lossy().to_string()))
            })
            .unwrap_or_default();
        let mut cmd = std::process::Command::new(&path);
        cmd.arg("/S");
        #[cfg(windows)]
        if !target.is_empty() {
            // NSIS /D= 必须是最后一个参数且不能带引号（否则引号进路径），故 raw 传参
            use std::os::windows::process::CommandExt;
            cmd.raw_arg(format!("/D={target}"));
        }
        cmd.spawn()
            .map_err(|e| format!("启动安装器失败：{e}"))?;
        app.exit(0);
        Ok(())
    }
}

#[tauri::command]
async fn launch_rdp(host_id: String, password: Option<String>) -> Result<String, String> {
    rdp::launch_rdp(&host_id, password)
}

#[tauri::command]
async fn connect_rdp_builtin(
    app: AppHandle,
    state: State<'_, AppState>,
    host_id: String,
    password: Option<String>,
    x: i32,
    y: i32,
    width: u16,
    height: u16,
) -> Result<Value, String> {
    let host = hosts::load_hosts()
        .into_iter()
        .find(|h| h.id == host_id)
        .ok_or("主机不存在")?;
    if host.protocol != "rdp" {
        return Err("该主机不是 Windows 远程桌面（RDP）连接".into());
    }
    let provided = password.filter(|p| !p.is_empty());
    if let Some(p) = &provided {
        if host.save_password {
            let _ = hosts::set_secret(&host.id, p);
        }
    }
    let secret = provided.or_else(|| hosts::get_secret(&host_id)).unwrap_or_default();
    if secret.is_empty() {
        return Err("请输入远程桌面密码".into());
    }
    let session_id = uuid::Uuid::new_v4().to_string();
    let hid = host.id.clone();
    let title = host.name.clone();

    #[cfg(windows)]
    {
        let handle = rdp_win::spawn_native_rdp(
            &app,
            host,
            secret,
            x,
            y,
            i32::from(width),
            i32::from(height),
        )?;
        state.native_rdp.lock().unwrap().insert(session_id.clone(), handle);
        return Ok(json!({
            "session_id": session_id,
            "host_id": hid,
            "title": title,
            "desktop_w": width,
            "desktop_h": height,
            "native_win": true,
        }));
    }

    #[cfg(not(windows))]
    {
        let _ = (x, y);
        let sid = session_id.clone();
        let app_c = app.clone();
        let h = host.clone();
        let (tx, dw, dh) = tauri::async_runtime::spawn_blocking(move || {
            rdp_client::spawn_rdp_session(app_c, sid, h, secret, width, height)
        })
        .await
        .map_err(|e| format!("RDP 启动任务异常: {e}"))??;

        state.rdp_sessions.lock().unwrap().insert(
            session_id.clone(),
            rdp_client::RdpSessionHandle { tx, host_id: hid.clone() },
        );

        Ok(json!({
            "session_id": session_id,
            "host_id": hid,
            "title": title,
            "desktop_w": dw,
            "desktop_h": dh,
            "native_win": false,
        }))
    }
}

#[tauri::command]
async fn rdp_native_bounds(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    visible: bool,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        if let Some(h) = state.native_rdp.lock().unwrap().get(&session_id) {
            rdp_win::set_native_rdp_bounds(&app, h.hwnd, h.parent_hwnd, x, y, width, height, visible);
        }
    }
    #[cfg(not(windows))]
    let _ = (app, state, session_id, x, y, width, height, visible);
    Ok(())
}

#[tauri::command]
async fn rdp_native_resize(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    width: i32,
    height: i32,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        if let Some(h) = state.native_rdp.lock().unwrap().get(&session_id) {
            rdp_win::update_native_rdp_resolution(&app, h.disp_ptr, width, height);
        }
    }
    #[cfg(not(windows))]
    let _ = (app, state, session_id, width, height);
    Ok(())
}

#[tauri::command]
async fn rdp_input(
    state: State<'_, AppState>,
    session_id: String,
    events: Vec<rdp_client::FrontendRdpInput>,
) -> Result<(), String> {
    let tx = state
        .rdp_sessions
        .lock()
        .unwrap()
        .get(&session_id)
        .map(|h| h.tx.clone())
        .ok_or_else(|| "RDP 会话不存在或已断开".to_string())?;
    let fp: Vec<_> = events.into_iter().map(|e| e.into_fastpath()).collect();
    tx.send(rdp_client::RdpCmd::Input(fp))
        .map_err(|_| "RDP 会话已关闭".to_string())
}

#[tauri::command]
async fn rdp_disconnect(app: AppHandle, state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    #[cfg(windows)]
    if let Some(h) = state.native_rdp.lock().unwrap().remove(&session_id) {
        rdp_win::close_native_rdp(&app, h.hwnd, h.disp_ptr);
    }
    #[cfg(not(windows))]
    let _ = &app;
    if let Some(h) = state.rdp_sessions.lock().unwrap().remove(&session_id) {
        let _ = h.tx.send(rdp_client::RdpCmd::Disconnect);
    }
    Ok(())
}

#[tauri::command]
async fn cloud_status() -> Result<Value, String> {
    Ok(cloud::get_status())
}

#[tauri::command]
async fn cloud_login(server_url: String, username: String, password: String) -> Result<Value, String> {
    cloud::auth_submit(&server_url, &username, &password, false).await
}

#[tauri::command]
async fn cloud_register(server_url: String, username: String, password: String) -> Result<Value, String> {
    cloud::auth_submit(&server_url, &username, &password, true).await
}

#[tauri::command]
async fn cloud_logout(all_devices: bool) -> Result<Value, String> {
    cloud::logout(all_devices).await
}

#[tauri::command]
async fn cloud_push_vault(passphrase: String, include_secrets: bool) -> Result<Value, String> {
    cloud::push_vault(&passphrase, include_secrets).await
}

#[tauri::command]
async fn cloud_pull_vault(passphrase: String, merge_local: bool) -> Result<Value, String> {
    cloud::pull_vault(&passphrase, merge_local).await
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .setup(|app| {
            #[cfg(windows)]
            {
                if let Some(win) = app.get_webview_window("main") {
                    // 仅启用原生窗口阴影，避免 apply_acrylic 在无边框透明窗口外缘产生半透明磨砂溢出
                    let _ = win.set_shadow(true);
                }
            }
            #[cfg(target_os = "macos")]
            {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.set_decorations(true);
                    let _ = win.set_title_bar_style(tauri::TitleBarStyle::Overlay);
                    let _ = win.set_title("");
                    let _ = window_vibrancy::apply_vibrancy(
                        &win,
                        window_vibrancy::NSVisualEffectMaterial::UnderWindowBackground,
                        None,
                        Some(10.0),
                    );
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_hosts,
            read_ssh_config,
            read_ssh_config_raw,
            write_ssh_config_raw,
            transfer_cancel,
            save_host,
            delete_host,
            connect_host,
            term_write,
            term_resize,
            disconnect,
            sftp_list,
            sftp_mkdir,
            sftp_remove,
            sftp_download,
            sftp_upload,
            monitor_start,
            monitor_stop,
            download_update,
            install_update,
            check_update,
            get_host_password,
            launch_rdp,
            connect_rdp_builtin,
            rdp_native_bounds,
            rdp_native_resize,
            rdp_input,
            rdp_disconnect,
            cloud_status,
            cloud_login,
            cloud_register,
            cloud_logout,
            cloud_push_vault,
            cloud_pull_vault,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}