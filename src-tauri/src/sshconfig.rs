//! 解析 ~/.ssh/config：Host 块、Include、~ 展开、通配符过滤
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
pub struct SshConfigEntry {
    pub alias: String,
    pub host_name: String,
    pub port: u16,
    pub user: Option<String>,
    pub identity_file: Option<String>,
    pub proxy_jump: Option<String>,
}

#[derive(Default)]
struct Block {
    aliases: Vec<String>,
    host_name: Option<String>,
    port: Option<u16>,
    user: Option<String>,
    identity_file: Option<String>,
    proxy_jump: Option<String>,
}

impl Block {
    fn flush(self, home: &Path, out: &mut Vec<SshConfigEntry>, seen: &mut HashSet<String>) {
        for alias in self.aliases {
            if alias.contains('*') || alias.contains('?') || alias.starts_with('!') {
                continue;
            }
            if !seen.insert(alias.clone()) {
                continue; // ssh 语义：首次出现的配置生效
            }
            out.push(SshConfigEntry {
                host_name: self.host_name.clone().unwrap_or_else(|| alias.clone()),
                port: self.port.unwrap_or(22),
                user: self.user.clone(),
                identity_file: self.identity_file.as_deref().map(|p| expand_user(p, home)),
                proxy_jump: self.proxy_jump.clone(),
                alias,
            });
        }
    }
}

fn expand_user(p: &str, home: &Path) -> String {
    let p = p.trim_matches('"');
    if let Some(rest) = p.strip_prefix("~/").or_else(|| p.strip_prefix("~\\")) {
        home.join(rest).to_string_lossy().to_string()
    } else {
        p.replace("%d", &home.to_string_lossy())
    }
}

/// 简易通配符匹配（* 与 ?），用于 Include 的文件名
fn wildcard_match(pattern: &str, text: &str) -> bool {
    fn inner(p: &[char], t: &[char]) -> bool {
        if p.is_empty() {
            return t.is_empty();
        }
        match p[0] {
            '*' => {
                for i in 0..=t.len() {
                    if inner(&p[1..], &t[i..]) {
                        return true;
                    }
                }
                false
            }
            '?' => !t.is_empty() && inner(&p[1..], &t[1..]),
            c => !t.is_empty() && t[0].eq_ignore_ascii_case(&c) && inner(&p[1..], &t[1..]),
        }
    }
    inner(&pattern.chars().collect::<Vec<_>>(), &text.chars().collect::<Vec<_>>())
}

fn split_line(line: &str) -> Option<(String, Vec<String>)> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
        return None;
    }
    // 支持 keyword=value 与 keyword value 两种写法
    let (kw, rest) = match line.find(|c: char| c.is_whitespace() || c == '=') {
        Some(i) => (&line[..i], line[i..].trim_start_matches(['=', ' ', '\t'])),
        None => return None,
    };
    let args: Vec<String> = rest
        .split_whitespace()
        .map(|s| s.trim_matches('"').to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if args.is_empty() {
        return None;
    }
    Some((kw.to_ascii_lowercase(), args))
}

fn parse_file(
    path: &Path,
    home: &Path,
    out: &mut Vec<SshConfigEntry>,
    seen: &mut HashSet<String>,
    depth: u32,
) {
    if depth > 5 {
        return;
    }
    let Ok(content) = std::fs::read_to_string(path) else {
        return;
    };
    let mut block = Block::default();
    let mut in_match = false;

    for line in content.lines() {
        let Some((kw, args)) = split_line(line) else {
            continue;
        };
        match kw.as_str() {
            "host" => {
                std::mem::take(&mut block).flush(home, out, seen);
                in_match = false;
                block.aliases = args;
            }
            "match" => {
                std::mem::take(&mut block).flush(home, out, seen);
                in_match = true;
            }
            "include" => {
                for raw in &args {
                    let expanded = expand_user(raw, home);
                    let p = PathBuf::from(&expanded);
                    let p = if p.is_absolute() {
                        p
                    } else {
                        // 用户配置中的相对 Include 基于 ~/.ssh
                        home.join(".ssh").join(p)
                    };
                    let parent = p.parent().unwrap_or(Path::new("."));
                    let pattern = p
                        .file_name()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_default();
                    if pattern.contains('*') || pattern.contains('?') {
                        if let Ok(rd) = std::fs::read_dir(parent) {
                            let mut names: Vec<PathBuf> = rd
                                .flatten()
                                .filter(|e| {
                                    wildcard_match(
                                        &pattern,
                                        &e.file_name().to_string_lossy(),
                                    )
                                })
                                .map(|e| e.path())
                                .collect();
                            names.sort();
                            for f in names {
                                parse_file(&f, home, out, seen, depth + 1);
                            }
                        }
                    } else {
                        parse_file(&p, home, out, seen, depth + 1);
                    }
                }
            }
            _ if in_match || block.aliases.is_empty() => {}
            "hostname" => {
                if block.host_name.is_none() {
                    block.host_name = Some(args[0].clone());
                }
            }
            "port" => {
                if block.port.is_none() {
                    block.port = args[0].parse().ok();
                }
            }
            "user" => {
                if block.user.is_none() {
                    block.user = Some(args[0].clone());
                }
            }
            "identityfile" => {
                if block.identity_file.is_none() {
                    block.identity_file = Some(args[0].clone());
                }
            }
            "proxyjump" => {
                if block.proxy_jump.is_none() {
                    block.proxy_jump = Some(args[0].clone());
                }
            }
            _ => {}
        }
    }
    block.flush(home, out, seen);
}

pub fn read_ssh_config() -> Vec<SshConfigEntry> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    parse_file(&home.join(".ssh").join("config"), &home, &mut out, &mut seen, 0);
    out
}

pub fn config_path() -> PathBuf {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    home.join(".ssh").join("config")
}

/// 读取原始文本供编辑器使用；文件不存在返回空串
pub fn read_raw() -> Result<(String, String), String> {
    let p = config_path();
    let content = if p.exists() {
        std::fs::read_to_string(&p).map_err(|e| format!("读取 {} 失败: {e}", p.display()))?
    } else {
        String::new()
    };
    Ok((p.to_string_lossy().to_string(), content))
}

/// 覆盖写入；旧文件备份为 config.bak；unix 下收紧权限 0600
pub fn write_raw(content: &str) -> Result<(), String> {
    let p = config_path();
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建 ~/.ssh 失败: {e}"))?;
    }
    if p.exists() {
        let _ = std::fs::copy(&p, p.with_extension("bak"));
    }
    std::fs::write(&p, content).map_err(|e| format!("写入 {} 失败: {e}", p.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}