//! 云端账号会话管理与端到端加密（AES-256-GCM + PBKDF2-HMAC-SHA256）同步模块

use crate::hosts::{self, Host};
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use pbkdf2::pbkdf2_hmac;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

const CLOUD_SERVICE: &str = "LinuxSSH-Cloud";
const REFRESH_KEY: &str = "refresh_token";
const ACCESS_KEY: &str = "access_token";
const PBKDF2_ITERS: u32 = 100_000;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CloudMeta {
    pub server_url: String,
    pub username: String,
    pub vault_version: i64,
    pub last_sync_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SyncSecretItem {
    host_id: String,
    secret: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct VaultPayload {
    schema: u32,
    exported_at: i64,
    hosts: Vec<Host>,
    secrets: Vec<SyncSecretItem>,
}

fn meta_file() -> PathBuf {
    hosts::config_dir().join("cloud.json")
}

pub fn load_meta() -> CloudMeta {
    std::fs::read_to_string(meta_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_meta(meta: &CloudMeta) -> Result<(), String> {
    let text = serde_json::to_string_pretty(meta).map_err(|e| e.to_string())?;
    std::fs::write(meta_file(), text).map_err(|e| format!("保存云端配置失败: {e}"))
}

fn set_cloud_secret(key: &str, val: &str) -> Result<(), String> {
    keyring::Entry::new(CLOUD_SERVICE, key)
        .map_err(|e| e.to_string())?
        .set_password(val)
        .map_err(|e| format!("保存云端凭证失败: {e}"))
}

fn get_cloud_secret(key: &str) -> Option<String> {
    keyring::Entry::new(CLOUD_SERVICE, key)
        .ok()?
        .get_password()
        .ok()
        .filter(|s| !s.is_empty())
}

fn del_cloud_secret(key: &str) {
    if let Ok(e) = keyring::Entry::new(CLOUD_SERVICE, key) {
        let _ = e.delete_credential();
    }
}

fn normalize_url(url: &str) -> Result<String, String> {
    let u = url.trim().trim_end_matches('/').to_string();
    if !u.starts_with("http://") && !u.starts_with("https://") {
        return Err("云端服务器地址必须以 http:// 或 https:// 开头".into());
    }
    Ok(u)
}

fn now_ts() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn derive_key(passphrase: &str, salt: &[u8]) -> [u8; 32] {
    let mut key = [0u8; 32];
    pbkdf2_hmac::<Sha256>(passphrase.as_bytes(), salt, PBKDF2_ITERS, &mut key);
    key
}

fn encrypt_vault(payload: &VaultPayload, passphrase: &str) -> Result<(String, String, String), String> {
    if passphrase.len() < 6 {
        return Err("同步加密口令至少需要 6 位字符".into());
    }
    let json_bytes = serde_json::to_vec(payload).map_err(|e| e.to_string())?;
    let mut salt = [0u8; 16];
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut salt);
    rand::thread_rng().fill_bytes(&mut nonce_bytes);

    let key = derive_key(passphrase, &salt);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "初始化加密器失败".to_string())?;
    let cipher_bytes = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), json_bytes.as_slice())
        .map_err(|_| "加密配置数据失败".to_string())?;

    Ok((
        B64.encode(cipher_bytes),
        B64.encode(salt),
        B64.encode(nonce_bytes),
    ))
}

fn decrypt_vault(cipher_b64: &str, salt_b64: &str, nonce_b64: &str, passphrase: &str) -> Result<VaultPayload, String> {
    let cipher_bytes = B64.decode(cipher_b64).map_err(|_| "云端密文格式错误")?;
    let salt = B64.decode(salt_b64).map_err(|_| "云端盐值格式错误")?;
    let nonce_bytes = B64.decode(nonce_b64).map_err(|_| "云端随机数格式错误")?;
    if nonce_bytes.len() != 12 {
        return Err("云端随机数长度无效".into());
    }
    let key = derive_key(passphrase, &salt);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "初始化解密器失败".to_string())?;
    let plain = cipher
        .decrypt(Nonce::from_slice(&nonce_bytes), cipher_bytes.as_slice())
        .map_err(|_| "同步加密口令不正确或云端数据已损坏".to_string())?;
    serde_json::from_slice::<VaultPayload>(&plain).map_err(|_| "解密后的数据格式无效".to_string())
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("LinuxSSH-Desktop/0.4.5")
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("创建网络客户端失败: {e}"))
}

async fn parse_error(resp: reqwest::Response) -> String {
    let status = resp.status();
    if let Ok(j) = resp.json::<Value>().await {
        if let Some(d) = j["detail"].as_str() {
            return d.to_string();
        }
    }
    format!("请求失败（HTTP {status}）")
}

async fn refresh_access_token(client: &reqwest::Client, server_url: &str) -> Result<String, String> {
    let rt = get_cloud_secret(REFRESH_KEY).ok_or("未登录云端账号或登录已过期")?;
    let resp = client
        .post(format!("{server_url}/api/auth/refresh"))
        .json(&json!({ "refresh_token": rt }))
        .send()
        .await
        .map_err(|e| format!("连接云端服务器失败: {e}"))?;
    if !resp.status().is_success() {
        let msg = parse_error(resp).await;
        if msg.contains("过期") || msg.contains("失效") {
            del_cloud_secret(ACCESS_KEY);
            del_cloud_secret(REFRESH_KEY);
        }
        return Err(msg);
    }
    let j: Value = resp.json().await.map_err(|e| e.to_string())?;
    let at = j["access_token"].as_str().ok_or("响应缺少 access_token")?.to_string();
    let new_rt = j["refresh_token"].as_str().ok_or("响应缺少 refresh_token")?;
    set_cloud_secret(ACCESS_KEY, &at)?;
    set_cloud_secret(REFRESH_KEY, new_rt)?;
    Ok(at)
}

async fn auth_get(client: &reqwest::Client, server_url: &str, path: &str) -> Result<Value, String> {
    let mut at = match get_cloud_secret(ACCESS_KEY) {
        Some(t) => t,
        None => refresh_access_token(client, server_url).await?,
    };
    let url = format!("{server_url}{path}");
    let resp = client.get(&url).bearer_auth(&at).send().await.map_err(|e| format!("网络请求失败: {e}"))?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        at = refresh_access_token(client, server_url).await?;
        let resp2 = client.get(&url).bearer_auth(&at).send().await.map_err(|e| format!("网络请求失败: {e}"))?;
        if !resp2.status().is_success() {
            return Err(parse_error(resp2).await);
        }
        return resp2.json::<Value>().await.map_err(|e| e.to_string());
    }
    if !resp.status().is_success() {
        return Err(parse_error(resp).await);
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

async fn auth_put(client: &reqwest::Client, server_url: &str, path: &str, body: Value) -> Result<Value, String> {
    let mut at = match get_cloud_secret(ACCESS_KEY) {
        Some(t) => t,
        None => refresh_access_token(client, server_url).await?,
    };
    let url = format!("{server_url}{path}");
    let resp = client.put(&url).bearer_auth(&at).json(&body).send().await.map_err(|e| format!("网络请求失败: {e}"))?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        at = refresh_access_token(client, server_url).await?;
        let resp2 = client.put(&url).bearer_auth(&at).json(&body).send().await.map_err(|e| format!("网络请求失败: {e}"))?;
        if !resp2.status().is_success() {
            return Err(parse_error(resp2).await);
        }
        return resp2.json::<Value>().await.map_err(|e| e.to_string());
    }
    if !resp.status().is_success() {
        return Err(parse_error(resp).await);
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

pub fn get_status() -> Value {
    let meta = load_meta();
    let logged_in = !meta.username.is_empty() && get_cloud_secret(REFRESH_KEY).is_some();
    json!({
        "server_url": meta.server_url,
        "username": if logged_in { meta.username } else { String::new() },
        "logged_in": logged_in,
        "vault_version": meta.vault_version,
        "last_sync_at": meta.last_sync_at,
    })
}

pub async fn auth_submit(server_url: &str, username: &str, password: &str, is_register: bool) -> Result<Value, String> {
    let url = normalize_url(server_url)?;
    let endpoint = if is_register { "/api/auth/register" } else { "/api/auth/login" };
    let client = http_client()?;
    let resp = client
        .post(format!("{url}{endpoint}"))
        .json(&json!({ "username": username.trim(), "password": password }))
        .send()
        .await
        .map_err(|e| format!("连接云端服务器失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(parse_error(resp).await);
    }
    let j: Value = resp.json().await.map_err(|e| e.to_string())?;
    let at = j["access_token"].as_str().ok_or("响应缺少 access_token")?;
    let rt = j["refresh_token"].as_str().ok_or("响应缺少 refresh_token")?;
    let uname = j["user"]["username"].as_str().unwrap_or(username.trim()).to_string();

    set_cloud_secret(ACCESS_KEY, at)?;
    set_cloud_secret(REFRESH_KEY, rt)?;

    let mut meta = load_meta();
    meta.server_url = url;
    meta.username = uname;
    save_meta(&meta)?;
    Ok(get_status())
}

pub async fn logout(all_devices: bool) -> Result<Value, String> {
    let mut meta = load_meta();
    if !meta.server_url.is_empty() {
        if let Ok(client) = http_client() {
            if let Some(at) = get_cloud_secret(ACCESS_KEY) {
                let rt = get_cloud_secret(REFRESH_KEY);
                let _ = client
                    .post(format!("{}/api/auth/logout", meta.server_url))
                    .bearer_auth(at)
                    .json(&json!({ "refresh_token": rt, "all_devices": all_devices }))
                    .send()
                    .await;
            }
        }
    }
    del_cloud_secret(ACCESS_KEY);
    del_cloud_secret(REFRESH_KEY);
    meta.username.clear();
    meta.vault_version = 0;
    meta.last_sync_at = 0;
    save_meta(&meta)?;
    Ok(get_status())
}

pub async fn push_vault(passphrase: &str, include_secrets: bool) -> Result<Value, String> {
    let mut meta = load_meta();
    if meta.server_url.is_empty() || meta.username.is_empty() {
        return Err("请先登录云端账号".into());
    }
    let client = http_client()?;
    let remote = auth_get(&client, &meta.server_url, "/api/vault").await?;
    let remote_ver = remote["version"].as_i64().unwrap_or(0);

    let local_hosts = hosts::load_hosts();
    let mut secrets = Vec::new();
    if include_secrets {
        for h in &local_hosts {
            if h.save_password {
                if let Some(sec) = hosts::get_secret(&h.id) {
                    secrets.push(SyncSecretItem {
                        host_id: h.id.clone(),
                        secret: sec,
                    });
                }
            }
        }
    }

    let payload = VaultPayload {
        schema: 1,
        exported_at: now_ts(),
        hosts: local_hosts,
        secrets,
    };
    let (cipher_blob, salt, nonce) = encrypt_vault(&payload, passphrase)?;

    let res = auth_put(
        &client,
        &meta.server_url,
        "/api/vault",
        json!({
            "expected_version": remote_ver,
            "cipher_blob": cipher_blob,
            "salt": salt,
            "nonce": nonce,
        }),
    )
    .await?;

    meta.vault_version = res["version"].as_i64().unwrap_or(remote_ver + 1);
    meta.last_sync_at = res["updated_at"].as_i64().unwrap_or_else(now_ts);
    save_meta(&meta)?;

    Ok(json!({
        "status": get_status(),
        "host_count": payload.hosts.len(),
        "secret_count": payload.secrets.len(),
    }))
}

pub async fn pull_vault(passphrase: &str, merge_local: bool) -> Result<Value, String> {
    let mut meta = load_meta();
    if meta.server_url.is_empty() || meta.username.is_empty() {
        return Err("请先登录云端账号".into());
    }
    let client = http_client()?;
    let remote = auth_get(&client, &meta.server_url, "/api/vault").await?;
    let remote_ver = remote["version"].as_i64().unwrap_or(0);
    if remote_ver == 0 {
        return Err("云端尚无备份数据，请先执行一次「上传到云端」".into());
    }

    let cipher_blob = remote["cipher_blob"].as_str().unwrap_or("");
    let salt = remote["salt"].as_str().unwrap_or("");
    let nonce = remote["nonce"].as_str().unwrap_or("");
    let vault = decrypt_vault(cipher_blob, salt, nonce, passphrase)?;

    let mut merged = if merge_local { hosts::load_hosts() } else { Vec::new() };
    let mut imported_count = 0usize;
    for rh in vault.hosts {
        let pos = merged.iter().position(|lh| {
            lh.id == rh.id
                || (lh.protocol == rh.protocol
                    && lh.host == rh.host
                    && lh.port == rh.port
                    && lh.username == rh.username)
        });
        let target_id = match pos {
            Some(idx) => {
                let existing_id = merged[idx].id.clone();
                let mut updated = rh.clone();
                updated.id = existing_id.clone();
                merged[idx] = updated;
                existing_id
            }
            None => {
                merged.push(rh.clone());
                imported_count += 1;
                rh.id.clone()
            }
        };
        if let Some(sec) = vault.secrets.iter().find(|s| s.host_id == rh.id) {
            if !sec.secret.is_empty() {
                let _ = hosts::set_secret(&target_id, &sec.secret);
            }
        }
    }
    hosts::save_hosts(&merged)?;

    meta.vault_version = remote_ver;
    meta.last_sync_at = remote["updated_at"].as_i64().unwrap_or_else(now_ts);
    save_meta(&meta)?;

    Ok(json!({
        "status": get_status(),
        "total_hosts": merged.len(),
        "added_hosts": imported_count,
        "secret_count": vault.secrets.len(),
    }))
}
