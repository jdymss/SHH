//! 主机配置持久化 + 凭据安全存储（Windows Credential Manager）
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

const SERVICE: &str = "LinuxSSH";

fn default_protocol() -> String {
    "ssh".to_string()
}

fn default_rdp_mode() -> String {
    "builtin".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Host {
    pub id: String,
    pub name: String,
    pub group: String,
    #[serde(default = "default_protocol")]
    pub protocol: String,
    #[serde(default = "default_rdp_mode")]
    pub rdp_mode: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    /// "password" | "key"
    pub auth: String,
    pub key_path: Option<String>,
    pub save_password: bool,
}

pub fn config_dir() -> PathBuf {
    let dir = dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LinuxSSH");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn hosts_file() -> PathBuf {
    config_dir().join("hosts.json")
}

pub fn load_hosts() -> Vec<Host> {
    let all: Vec<Host> = std::fs::read_to_string(hosts_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let n = all.len();
    let cleaned = dedupe(all);
    if cleaned.len() != n {
        let _ = save_hosts(&cleaned);
    }
    cleaned
}

/// 按 (地址, 端口, 用户名) 去重；保留已存凭据的那条，丢弃另一条及其凭据
fn dedupe(hosts: Vec<Host>) -> Vec<Host> {
    let mut out: Vec<Host> = Vec::new();
    for h in hosts {
        if let Some(pos) = out
            .iter()
            .position(|o| o.protocol == h.protocol && o.host == h.host && o.port == h.port && o.username == h.username)
        {
            if get_secret(&h.id).is_some() && get_secret(&out[pos].id).is_none() {
                let old_id = out[pos].id.clone();
                out[pos] = h;
                delete_secret(&old_id);
            } else {
                delete_secret(&h.id);
            }
        } else {
            out.push(h);
        }
    }
    out
}

pub fn save_hosts(hosts: &[Host]) -> Result<(), String> {
    let json = serde_json::to_string_pretty(hosts).map_err(|e| e.to_string())?;
    std::fs::write(hosts_file(), json).map_err(|e| e.to_string())
}

pub fn set_secret(host_id: &str, secret: &str) -> Result<(), String> {
    keyring::Entry::new(SERVICE, host_id)
        .map_err(|e| e.to_string())?
        .set_password(secret)
        .map_err(|e| format!("写入凭据管理器失败: {e}"))
}

pub fn get_secret(host_id: &str) -> Option<String> {
    keyring::Entry::new(SERVICE, host_id)
        .ok()?
        .get_password()
        .ok()
}

pub fn delete_secret(host_id: &str) {
    if let Ok(entry) = keyring::Entry::new(SERVICE, host_id) {
        let _ = entry.delete_credential();
    }
}

// ---- 主机密钥 TOFU（首次信任，变更告警）----

fn known_file() -> PathBuf {
    config_dir().join("known_hosts.json")
}

fn load_known() -> HashMap<String, String> {
    std::fs::read_to_string(known_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

/// 首次连接记录指纹；再次连接比对，不一致则拒绝连接
pub fn verify_host_key(addr: &str, fingerprint: &str) -> Result<(), String> {
    let mut known = load_known();
    match known.get(addr) {
        Some(old) if old != fingerprint => Err(format!(
            "主机 {addr} 的密钥指纹已变更，可能存在中间人攻击风险，已拒绝连接。确认服务器重装过系统后，可删除 known_hosts.json 中对应记录。"
        )),
        _ => {
            known.insert(addr.to_string(), fingerprint.to_string());
            if let Ok(json) = serde_json::to_string_pretty(&known) {
                let _ = std::fs::write(known_file(), json);
            }
            Ok(())
        }
    }
}