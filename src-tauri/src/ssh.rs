//! SSH 核心：每连接一个工作线程，统一处理终端 IO 与 SFTP 命令。
//! 终端输出通过事件流式推给前端；文件操作在命令间隙分块执行，保证终端不卡。
use crate::hosts::{self, Host};
use crate::monitor::{MonState, MonitorStats, MON_SCRIPT};
use base64::Engine;
use serde::Serialize;
use ssh2::{Channel, OpenFlags, OpenType, Session, Sftp};
use std::collections::{HashSet, VecDeque};
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::Path;
use std::sync::mpsc::{Receiver, Sender, TryRecvError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

pub struct SessionHandle {
    pub tx: Sender<Cmd>,
    pub host_id: String,
    pub title: String,
}

pub struct ConnectOutcome {
    pub session_id: String,
    pub latency_ms: u64,
    pub tx: Sender<Cmd>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime: u64,
    pub perm: u32,
    pub uid: u32,
    pub gid: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct ListResult {
    pub path: String,
    pub entries: Vec<FileEntry>,
}

pub enum Cmd {
    Input(Vec<u8>),
    Resize(u32, u32),
    List {
        path: String,
        reply: oneshot::Sender<Result<ListResult, String>>,
    },
    Mkdir {
        path: String,
        reply: oneshot::Sender<Result<(), String>>,
    },
    Remove {
        path: String,
        is_dir: bool,
        reply: oneshot::Sender<Result<(), String>>,
    },
    Download {
        remote: String,
        local: String,
        task_id: String,
    },
    Upload {
        local: String,
        remote: String,
        task_id: String,
    },
    Cancel {
        task_id: String,
    },
    MonitorStart,
    MonitorStop,
    Disconnect,
}

#[derive(Clone, Serialize)]
struct TermData<'a> {
    session_id: &'a str,
    data: String, // base64
}

#[derive(Clone, Serialize)]
struct TermClosed<'a> {
    session_id: &'a str,
}

#[derive(Clone, Serialize)]
struct Progress<'a> {
    task_id: &'a str,
    name: &'a str,
    kind: &'a str,
    transferred: u64,
    total: u64,
    done: bool,
    error: Option<String>,
}

#[derive(Clone, Serialize)]
struct MonitorPayload<'a> {
    session_id: &'a str,
    stats: MonitorStats,
}

#[derive(Clone, Serialize)]
struct MonitorError<'a> {
    session_id: &'a str,
    error: String,
}

pub fn connect(
    app: AppHandle,
    host: Host,
    secret: Option<String>,
    cols: u32,
    rows: u32,
) -> Result<ConnectOutcome, String> {
    let started = Instant::now();
    let addr_str = format!("{}:{}", host.host, host.port);
    let sock = addr_str
        .to_socket_addrs()
        .map_err(|e| format!("无法解析地址 {addr_str}: {e}"))?
        .next()
        .ok_or_else(|| format!("无法解析地址 {addr_str}"))?;
    let tcp = TcpStream::connect_timeout(&sock, Duration::from_secs(10))
        .map_err(|e| format!("连接 {addr_str} 失败: {e}"))?;
    let _ = tcp.set_nodelay(true);

    let mut session = Session::new().map_err(|e| e.to_string())?;
    session.set_tcp_stream(tcp);
    session
        .handshake()
        .map_err(|e| format!("SSH 握手失败: {e}"))?;

    // 主机密钥 TOFU：首次记录，变更拒连
    let fp_bytes = session
        .host_key_hash(ssh2::HashType::Sha256)
        .ok_or("无法读取主机密钥指纹")?;
    let fp: String = fp_bytes.iter().map(|b| format!("{b:02x}")).collect();
    hosts::verify_host_key(&addr_str, &fp)?;

    if host.auth == "key" {
        let key = host
            .key_path
            .clone()
            .filter(|s| !s.is_empty())
            .ok_or("未配置私钥文件路径")?;
        session
            .userauth_pubkey_file(&host.username, None, Path::new(&key), secret.as_deref())
            .map_err(|e| format!("私钥认证失败: {e}"))?;
    } else {
        let pass = secret.ok_or("需要密码，请编辑主机并填写密码")?;
        session
            .userauth_password(&host.username, &pass)
            .map_err(|e| format!("认证失败: {e}"))?;
    }
    if !session.authenticated() {
        return Err("认证失败：用户名、密码或私钥不正确".into());
    }

    let mut channel = session
        .channel_session()
        .map_err(|e| format!("打开通道失败: {e}"))?;
    channel
        .request_pty("xterm-256color", None, Some((cols, rows, 0, 0)))
        .map_err(|e| format!("申请终端失败: {e}"))?;
    channel
        .shell()
        .map_err(|e| format!("启动 Shell 失败: {e}"))?;
    session.set_blocking(false);

    let sid = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = std::sync::mpsc::channel();
    let app2 = app.clone();
    let sid2 = sid.clone();
    std::thread::spawn(move || worker(app2, sid2, session, channel, rx));

    Ok(ConnectOutcome {
        session_id: sid,
        latency_ms: started.elapsed().as_millis() as u64,
        tx,
    })
}

// ---------------- 工作线程 ----------------

fn worker(
    app: AppHandle,
    sid: String,
    session: Session,
    mut channel: Channel,
    rx: Receiver<Cmd>,
) {
    let mut sftp: Option<Sftp> = None;
    let mut backlog: VecDeque<Cmd> = VecDeque::new();
    let mut buf = vec![0u8; 32768];
    let mut closed = false;
    let mut mon_channel: Option<Channel> = None;
    let mut mon_state = MonState::default();
    let mut cancelled: HashSet<String> = HashSet::new();

    while !closed {
        if pump_output(&mut channel, &app, &sid, &mut buf) {
            break;
        }
        // 收取命令
        loop {
            match rx.try_recv() {
                Ok(cmd) => backlog.push_back(cmd),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    closed = true;
                    break;
                }
            }
        }
        if closed {
            break;
        }
        // 泵监控通道
        if let Some(ch) = mon_channel.as_mut() {
            let mut dead = false;
            loop {
                match ch.read(&mut buf) {
                    Ok(0) => {
                        if ch.eof() {
                            dead = true;
                        }
                        break;
                    }
                    Ok(n) => {
                        for stats in mon_state.feed(&buf[..n]) {
                            let _ = app.emit(
                                "monitor:stats",
                                MonitorPayload { session_id: &sid, stats },
                            );
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                    Err(_) => {
                        dead = true;
                        break;
                    }
                }
            }
            if dead {
                mon_channel = None;
                mon_state.reset();
                let _ = app.emit(
                    "monitor:error",
                    MonitorError {
                        session_id: &sid,
                        error: "监控通道已关闭（服务器可能不支持 /proc 或命令被限制）".into(),
                    },
                );
            }
        }
        // 每轮处理一个命令；文件命令内部会持续泵终端输出
        if let Some(cmd) = backlog.pop_front() {
            match cmd {
                Cmd::Input(data) => write_nb(&mut channel, &data),
                Cmd::Resize(cols, rows) => {
                    let _ = channel.request_pty_size(cols, rows, None, None);
                }
                Cmd::MonitorStart => {
                    if mon_channel.is_none() {
                        session.set_blocking(true);
                        let res = session.channel_session().and_then(|mut ch| {
                            ch.exec(MON_SCRIPT)?;
                            Ok(ch)
                        });
                        session.set_blocking(false);
                        match res {
                            Ok(ch) => {
                                mon_state.reset();
                                mon_channel = Some(ch);
                            }
                            Err(e) => {
                                let _ = app.emit(
                                    "monitor:error",
                                    MonitorError {
                                        session_id: &sid,
                                        error: format!("启动监控失败: {e}"),
                                    },
                                );
                            }
                        }
                    }
                }
                Cmd::MonitorStop => {
                    if let Some(mut ch) = mon_channel.take() {
                        let _ = ch.close();
                    }
                    mon_state.reset();
                }
                Cmd::Disconnect => closed = true,
                Cmd::Cancel { task_id } => {
                    if owns_task(&backlog, &task_id) {
                        cancelled.insert(task_id);
                    }
                }
                Cmd::List { path, reply } => {
                    session.set_blocking(true);
                    let res = do_list(&session, &mut sftp, &path);
                    session.set_blocking(false);
                    let _ = reply.send(res);
                }
                Cmd::Mkdir { path, reply } => {
                    session.set_blocking(true);
                    let res = ensure_sftp(&session, &mut sftp)
                        .and_then(|s| s.mkdir(Path::new(&path), 0o755).map_err(|e| e.to_string()));
                    session.set_blocking(false);
                    let _ = reply.send(res);
                }
                Cmd::Remove { path, is_dir, reply } => {
                    session.set_blocking(true);
                    let res = ensure_sftp(&session, &mut sftp).and_then(|s| {
                        if is_dir {
                            s.rmdir(Path::new(&path)).map_err(|e| e.to_string())
                        } else {
                            s.unlink(Path::new(&path)).map_err(|e| e.to_string())
                        }
                    });
                    session.set_blocking(false);
                    let _ = reply.send(res);
                }
                Cmd::Download {
                    remote,
                    local,
                    task_id,
                } => {
                    let name = file_name(&remote);
                    if cancelled.remove(&task_id) {
                        emit_progress(&app, &task_id, &name, "download", 0, 0, true, Some("传输已取消".into()));
                        continue;
                    }
                    session.set_blocking(true);
                    let is_dir = ensure_sftp(&session, &mut sftp)
                        .and_then(|s| s.stat(Path::new(&remote)).map_err(|e| e.to_string()))
                        .map(|st| st.is_dir())
                        .unwrap_or(false);
                    session.set_blocking(false);
                    let res = if is_dir {
                        run_dir_download(
                            &app, &sid, &session, &mut sftp, &mut channel, &rx, &mut backlog,
                            &mut buf, &task_id, &name, &remote, &local, &mut cancelled,
                        )
                    } else {
                        run_transfer(
                            &app, &sid, &session, &mut sftp, &mut channel, &rx, &mut backlog,
                            &mut buf, &task_id, &name, "download", &remote, &local, 0, 0,
                            &mut cancelled,
                        )
                    };
                    cancelled.remove(&task_id);
                    match res {
                        Ok((t, total)) => {
                            emit_progress(&app, &task_id, &name, "download", t, total, true, None)
                        }
                        Err(e) => {
                            emit_progress(&app, &task_id, &name, "download", 0, 0, true, Some(e))
                        }
                    }
                }
                Cmd::Upload {
                    local,
                    remote,
                    task_id,
                } => {
                    let name = file_name(&local);
                    if cancelled.remove(&task_id) {
                        emit_progress(&app, &task_id, &name, "upload", 0, 0, true, Some("传输已取消".into()));
                        continue;
                    }
                    let res = run_transfer(
                        &app, &sid, &session, &mut sftp, &mut channel, &rx, &mut backlog, &mut buf,
                        &task_id, &name, "upload", &local, &remote, 0, 0, &mut cancelled,
                    );
                    cancelled.remove(&task_id);
                    match res {
                        Ok((t, total)) => {
                            emit_progress(&app, &task_id, &name, "upload", t, total, true, None)
                        }
                        Err(e) => {
                            emit_progress(&app, &task_id, &name, "upload", 0, 0, true, Some(e))
                        }
                    }
                }
            }
        } else {
            std::thread::sleep(Duration::from_millis(8));
        }
    }

    let _ = channel.close();
    let _ = app.emit("term:closed", TermClosed { session_id: &sid });
}

/// 泵出终端 stdout/stderr，返回是否已断开
fn pump_output(channel: &mut Channel, app: &AppHandle, sid: &str, buf: &mut [u8]) -> bool {
    let b64 = base64::engine::general_purpose::STANDARD;
    loop {
        match channel.read(buf) {
            Ok(0) => return channel.eof(),
            Ok(n) => {
                let _ = app.emit(
                    "term:data",
                    TermData {
                        session_id: sid,
                        data: b64.encode(&buf[..n]),
                    },
                );
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
            Err(_) => return true,
        }
    }
    loop {
        match channel.stderr().read(buf) {
            Ok(0) => break,
            Ok(n) => {
                let _ = app.emit(
                    "term:data",
                    TermData {
                        session_id: sid,
                        data: b64.encode(&buf[..n]),
                    },
                );
            }
            Err(_) => break,
        }
    }
    false
}

fn write_nb(channel: &mut Channel, mut data: &[u8]) {
    let mut retries = 0;
    while !data.is_empty() {
        match channel.write(data) {
            Ok(0) => break,
            Ok(n) => data = &data[n..],
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(2));
                retries += 1;
                if retries > 2500 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
}

fn ensure_sftp<'a>(
    session: &'a Session,
    slot: &'a mut Option<Sftp>,
) -> Result<&'a mut Sftp, String> {
    if slot.is_none() {
        *slot = Some(session.sftp().map_err(|e| format!("打开 SFTP 失败: {e}"))?);
    }
    Ok(slot.as_mut().unwrap())
}

fn join_remote(base: &str, name: &str) -> String {
    if base.ends_with('/') {
        format!("{base}{name}")
    } else {
        format!("{base}/{name}")
    }
}

fn file_name(path: &str) -> String {
    path.rsplit(['/', '\\']).next().unwrap_or(path).to_string()
}

/// 该任务是否属于本工作线程（正在跑或排队中）
fn owns_task(backlog: &VecDeque<Cmd>, tid: &str) -> bool {
    backlog.iter().any(|c| match c {
        Cmd::Download { task_id, .. } | Cmd::Upload { task_id, .. } => task_id == tid,
        _ => false,
    })
}

fn do_list(
    session: &Session,
    sftp: &mut Option<Sftp>,
    path: &str,
) -> Result<ListResult, String> {
    let s = ensure_sftp(session, sftp)?;
    let real = s
        .realpath(Path::new(if path.is_empty() { "." } else { path }))
        .map_err(|e| format!("路径不存在: {e}"))?;
    let real_str = real.to_string_lossy().replace('\\', "/");
    let raw = s.readdir(&real).map_err(|e| format!("读取目录失败: {e}"))?;
    let mut entries: Vec<FileEntry> = raw
        .into_iter()
        .filter_map(|(p, stat)| {
            let name = p.file_name()?.to_string_lossy().to_string();
            if name == "." || name == ".." {
                return None;
            }
            Some(FileEntry {
                path: join_remote(&real_str, &name),
                name,
                is_dir: stat.is_dir(),
                size: stat.size.unwrap_or(0),
                mtime: stat.mtime.unwrap_or(0),
                perm: stat.perm.unwrap_or(0),
                uid: stat.uid.unwrap_or(0),
                gid: stat.gid.unwrap_or(0),
            })
        })
        .collect();
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then(a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(ListResult {
        path: real_str,
        entries,
    })
}

fn emit_progress(
    app: &AppHandle,
    task_id: &str,
    name: &str,
    kind: &str,
    transferred: u64,
    total: u64,
    done: bool,
    error: Option<String>,
) {
    let _ = app.emit(
        "transfer:progress",
        Progress {
            task_id,
            name,
            kind,
            transferred,
            total,
            done,
            error,
        },
    );
}

/// 分块传输；每块之间泵终端输出并响应输入，保证终端流畅。
/// download: src=remote dst=local；upload: src=local dst=remote
/// display/base/grand：文件夹下载时多文件聚合为一条任务进度（base=已完成字节，grand=总字节；grand=0 表示单文件用自己的 total）
#[allow(clippy::too_many_arguments)]
fn run_transfer(
    app: &AppHandle,
    sid: &str,
    session: &Session,
    sftp_slot: &mut Option<Sftp>,
    channel: &mut Channel,
    rx: &Receiver<Cmd>,
    backlog: &mut VecDeque<Cmd>,
    buf: &mut [u8],
    task_id: &str,
    display: &str,
    kind: &str,
    src: &str,
    dst: &str,
    base: u64,
    grand: u64,
    cancelled: &mut HashSet<String>,
) -> Result<(u64, u64), String> {
    const CHUNK: usize = 65536;
    session.set_blocking(true);
    let result = (|| -> Result<(u64, u64), String> {
        let mut chunk = vec![0u8; CHUNK];
        let mut transferred: u64 = 0;
        let mut last_emit = Instant::now();

        // 打开源与目标
        let (mut remote_file, mut local_file, total, is_download) = if kind == "download" {
            let s = ensure_sftp(session, sftp_slot)?;
            let mut rf = s
                .open_mode(Path::new(src), OpenFlags::READ, 0, OpenType::File)
                .map_err(|e| format!("打开远程文件失败: {e}"))?;
            let total = rf.stat().ok().and_then(|st| st.size).unwrap_or(0);
            let lf = std::fs::File::create(dst).map_err(|e| format!("创建本地文件失败: {e}"))?;
            (Some(rf), Some(lf), total, true)
        } else {
            let lf = std::fs::File::open(src).map_err(|e| format!("读取本地文件失败: {e}"))?;
            let total = lf.metadata().map(|m| m.len()).unwrap_or(0);
            let s = ensure_sftp(session, sftp_slot)?;
            let rf = s
                .open_mode(
                    Path::new(dst),
                    OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::TRUNCATE,
                    0o644,
                    OpenType::File,
                )
                .map_err(|e| format!("创建远程文件失败: {e}"))?;
            (Some(rf), Some(lf), total, false)
        };

        emit_progress(app, task_id, display, kind, base, if grand > 0 { grand } else { total }, false, None);

        loop {
            let n = if is_download {
                remote_file
                    .as_mut()
                    .unwrap()
                    .read(&mut chunk)
                    .map_err(|e| format!("读取远程文件失败: {e}"))?
            } else {
                local_file
                    .as_mut()
                    .unwrap()
                    .read(&mut chunk)
                    .map_err(|e| format!("读取本地文件失败: {e}"))?
            };
            if n == 0 {
                break;
            }
            if is_download {
                local_file
                    .as_mut()
                    .unwrap()
                    .write_all(&chunk[..n])
                    .map_err(|e| format!("写入本地文件失败: {e}"))?;
            } else {
                remote_file
                    .as_mut()
                    .unwrap()
                    .write_all(&chunk[..n])
                    .map_err(|e| format!("写入远程文件失败: {e}"))?;
            }
            transferred += n as u64;
            if last_emit.elapsed() > Duration::from_millis(100) {
                emit_progress(app, task_id, display, kind, base + transferred, if grand > 0 { grand } else { total }, false, None);
                last_emit = Instant::now();
            }

            // 块间隙：保持终端活跃
            session.set_blocking(false);
            let dead = pump_output(channel, app, sid, buf);
            while let Ok(cmd) = rx.try_recv() {
                match cmd {
                    Cmd::Input(data) => write_nb(channel, &data),
                    Cmd::Resize(c, r) => {
                        let _ = channel.request_pty_size(c, r, None, None);
                    }
                    Cmd::Disconnect => {
                        backlog.push_back(Cmd::Disconnect);
                        session.set_blocking(true);
                        return Err("连接已断开，传输取消".into());
                    }
                    Cmd::Cancel { task_id: tid } => {
                        if tid == task_id || owns_task(backlog, &tid) {
                            cancelled.insert(tid);
                        }
                    }
                    other => backlog.push_back(other),
                }
            }
            if dead {
                backlog.push_back(Cmd::Disconnect);
                session.set_blocking(true);
                return Err("连接已断开，传输取消".into());
            }
            if cancelled.contains(task_id) {
                session.set_blocking(true);
                return Err("传输已取消".into());
            }
            session.set_blocking(true);
        }
        emit_progress(app, task_id, display, kind, base + transferred, if grand > 0 { grand } else { total }, false, None);
        Ok((transferred, total))
    })();
    session.set_blocking(false);
    result
}

/// 文件夹递归下载：先扫描整棵树汇总总大小，再逐文件传输，聚合为一条任务进度。
/// 跳过符号链接防循环；层级上限 64；任一文件失败则整个任务报错（已下载部分保留）。
#[allow(clippy::too_many_arguments)]
fn run_dir_download(
    app: &AppHandle,
    sid: &str,
    session: &Session,
    sftp_slot: &mut Option<Sftp>,
    channel: &mut Channel,
    rx: &Receiver<Cmd>,
    backlog: &mut VecDeque<Cmd>,
    buf: &mut [u8],
    task_id: &str,
    name: &str,
    remote_root: &str,
    local_root: &str,
    cancelled: &mut HashSet<String>,
) -> Result<(u64, u64), String> {
    fn scan(
        s: &Sftp,
        base: &str,
        rel: &str,
        depth: u32,
        files: &mut Vec<(String, String, u64)>,
        dirs: &mut Vec<String>,
    ) -> Result<(), String> {
        if depth > 64 {
            return Err("目录层级超过 64 层，已中止下载".into());
        }
        let entries = s
            .readdir(Path::new(base))
            .map_err(|e| format!("读取目录 {base} 失败: {e}"))?;
        for (p, st) in entries {
            let fname = match p.file_name() {
                Some(n) => n.to_string_lossy().to_string(),
                None => continue,
            };
            if fname == "." || fname == ".." {
                continue;
            }
            // 跳过符号链接，避免环路与重复下载
            if st.perm.unwrap_or(0) & 0o170000 == 0o120000 {
                continue;
            }
            let rrel = if rel.is_empty() {
                fname.clone()
            } else {
                format!("{rel}/{fname}")
            };
            let rpath = join_remote(base, &fname);
            if st.is_dir() {
                dirs.push(rrel.clone());
                scan(s, &rpath, &rrel, depth + 1, files, dirs)?;
            } else {
                files.push((rpath, rrel, st.size.unwrap_or(0)));
            }
        }
        Ok(())
    }

    session.set_blocking(true);
    let result = (|| -> Result<(u64, u64), String> {
        let (files, dirs, grand) = {
            let s = ensure_sftp(session, sftp_slot)?;
            let mut files: Vec<(String, String, u64)> = Vec::new();
            let mut dirs: Vec<String> = vec![String::new()];
            scan(s, remote_root, "", 0, &mut files, &mut dirs)?;
            let grand: u64 = files.iter().map(|f| f.2).sum();
            (files, dirs, grand)
        };
        for d in &dirs {
            let p = Path::new(local_root).join(d.replace('/', std::path::MAIN_SEPARATOR_STR));
            std::fs::create_dir_all(&p)
                .map_err(|e| format!("创建本地目录 {} 失败: {e}", p.display()))?;
        }
        emit_progress(app, task_id, name, "download", 0, grand, false, None);
        let mut done_bytes: u64 = 0;
        for (rpath, rel, _) in &files {
            if cancelled.contains(task_id) {
                return Err("传输已取消".into());
            }
            let lpath = Path::new(local_root).join(rel.replace('/', std::path::MAIN_SEPARATOR_STR));
            let lstr = lpath.to_string_lossy().to_string();
            let (t, _) = run_transfer(
                app, sid, session, sftp_slot, channel, rx, backlog, buf,
                task_id, name, "download", rpath, &lstr, done_bytes, grand, cancelled,
            )?;
            done_bytes += t;
        }
        Ok((done_bytes, grand))
    })();
    session.set_blocking(false);
    result
}