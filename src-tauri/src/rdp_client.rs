//! 软件内置 Windows 远程桌面（RDP）客户端引擎（基于纯 Rust IronRDP）

use crate::hosts::Host;
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use ironrdp::connector::{self, ConnectionResult, Credentials};
use ironrdp::pdu::gcc::{ConnectionType, KeyboardType, RdpVersion};
use ironrdp::pdu::input::fast_path::{FastPathInputEvent, KeyboardFlags};
use ironrdp::pdu::input::mouse::{MousePdu, PointerFlags};
use ironrdp::pdu::rdp::capability_sets::{MajorPlatformType, RailSupportLevel};
use ironrdp::pdu::rdp::client_info::{CompressionType, PerformanceFlags, TimezoneInfo};
use ironrdp::session::image::DecodedImage;
use ironrdp::session::{ActiveStageBuilder, ActiveStageOutput};
use serde::Deserialize;
use serde_json::json;
use sspi::network_client::reqwest_network_client::ReqwestNetworkClient;
use std::io::{self, Read, Write as _};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::mpsc::{self, Receiver, Sender};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio_rustls::rustls;

pub enum RdpCmd {
    Input(Vec<FastPathInputEvent>),
    Disconnect,
}

pub struct RdpSessionHandle {
    pub tx: Sender<RdpCmd>,
    pub host_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind")]
pub enum FrontendRdpInput {
    #[serde(rename = "mouse")]
    Mouse {
        x: u16,
        y: u16,
        flags: u16,
        wheel: i16,
    },
    #[serde(rename = "key")]
    Key {
        scancode: u8,
        down: bool,
        extended: bool,
    },
    #[serde(rename = "unicode")]
    Unicode {
        code: u16,
        down: bool,
    },
}

impl FrontendRdpInput {
    pub fn into_fastpath(self) -> FastPathInputEvent {
        match self {
            FrontendRdpInput::Mouse { x, y, flags, wheel } => {
                let mut pf = PointerFlags::from_bits_truncate(flags);
                let number_of_wheel_rotation_units = if wheel != 0 {
                    pf.insert(PointerFlags::VERTICAL_WHEEL);
                    if wheel < 0 {
                        pf.insert(PointerFlags::WHEEL_NEGATIVE);
                    }
                    wheel
                } else {
                    0
                };
                FastPathInputEvent::MouseEvent(MousePdu {
                    flags: pf,
                    number_of_wheel_rotation_units,
                    x_position: x,
                    y_position: y,
                })
            }
            FrontendRdpInput::Key { scancode, down, extended } => {
                let mut kf = KeyboardFlags::empty();
                if !down {
                    kf.insert(KeyboardFlags::RELEASE);
                }
                if extended {
                    kf.insert(KeyboardFlags::EXTENDED);
                }
                FastPathInputEvent::KeyboardEvent(kf, scancode)
            }
            FrontendRdpInput::Unicode { code, down } => {
                let mut kf = KeyboardFlags::empty();
                if !down {
                    kf.insert(KeyboardFlags::RELEASE);
                }
                FastPathInputEvent::UnicodeKeyboardEvent(kf, code)
            }
        }
    }
}

struct TimeoutTcpStream {
    stream: TcpStream,
}

impl TimeoutTcpStream {
    fn new(stream: TcpStream) -> Self {
        Self { stream }
    }
}

impl Read for TimeoutTcpStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.stream.read(buf)
    }
}

impl io::Write for TimeoutTcpStream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.stream.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.stream.flush()
    }
}

enum RdpStream {
    Plain(TimeoutTcpStream),
    Tls(Box<rustls::StreamOwned<rustls::ClientConnection, TimeoutTcpStream>>),
}

impl RdpStream {
    fn set_read_timeout(&mut self, timeout: Option<Duration>) {
        match self {
            RdpStream::Plain(s) => {
                let _ = s.stream.set_read_timeout(timeout);
            }
            RdpStream::Tls(s) => {
                let _ = s.get_mut().stream.set_read_timeout(timeout);
            }
        }
    }
}

impl Read for RdpStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self {
            RdpStream::Plain(s) => s.read(buf),
            RdpStream::Tls(s) => s.read(buf),
        }
    }
}

impl io::Write for RdpStream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match self {
            RdpStream::Plain(s) => s.write(buf),
            RdpStream::Tls(s) => s.write(buf),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match self {
            RdpStream::Plain(s) => s.flush(),
            RdpStream::Tls(s) => s.flush(),
        }
    }
}

type UpgradedFramed = ironrdp_blocking::Framed<RdpStream>;

#[allow(deprecated)]
fn build_connector_config(
    host: &Host,
    password: String,
    width: u16,
    height: u16,
    standard_only: bool,
) -> connector::Config {
    let (domain, username) = if let Some((d, u)) = host.username.split_once('\\') {
        (Some(d.to_string()), u.to_string())
    } else {
        (None, host.username.clone())
    };

    connector::Config {
        credentials: Credentials::UsernamePassword { username, password },
        domain,
        enable_tls: !standard_only,
        enable_credssp: !standard_only,
        enable_standard_rdp_security: true,
        keyboard_type: KeyboardType::IBM_ENHANCED,
        keyboard_subtype: 0,
        keyboard_layout: 0,
        keyboard_functional_keys_count: 12,
        connection_type: ConnectionType::Lan,
        ime_file_name: String::new(),
        dig_product_id: String::new(),
        desktop_size: connector::DesktopSize { width, height },
        monitor_layout: None,
        bitmap: None,
        client_build: 0,
        client_name: "Telnet-RDP".to_owned(),
        client_dir: "C:\\Windows\\System32\\mstscax.dll".to_owned(),
        #[cfg(windows)]
        platform: MajorPlatformType::WINDOWS,
        #[cfg(target_os = "macos")]
        platform: MajorPlatformType::MACINTOSH,
        #[cfg(not(any(windows, target_os = "macos")))]
        platform: MajorPlatformType::UNIX,
        enable_server_pointer: false,
        request_data: None,
        autologon: true,
        enable_audio_playback: false,
        enable_audio_capture: false,
        audio_playback_mode: None,
        compression_type: Some(CompressionType::Rdp61),
        pointer_software_rendering: true,
        multitransport_flags: None,
        support_dyn_vc_gfx_protocol: false,
        rdp_version: RdpVersion::V5_PLUS,
        performance_flags: PerformanceFlags::default(),
        desktop_scale_factor: 0,
        desktop_physical_size: None,
        desktop_orientation: None,
        device_scale_factor: None,
        monitor_extended_layout: None,
        relative_mouse_input: false,
        hardware_id: None,
        license_cache: None,
        timezone_info: TimezoneInfo::default(),
        alternate_shell: String::new(),
        work_dir: String::new(),
        remote_application_mode: false,
        rail_support_level: RailSupportLevel::empty(),
    }
}

fn tls_upgrade(
    stream: TcpStream,
    server_name: &str,
) -> Result<(rustls::StreamOwned<rustls::ClientConnection, TimeoutTcpStream>, Vec<u8>), String> {
    let config = std::sync::Arc::new(
        ironrdp_tls::rustls_client_config(
            ironrdp_tls::CertificateValidation::DangerouslyAcceptInvalidCertificate,
            server_name,
            None,
        )
        .map_err(|e| format!("初始化 RDP TLS 配置失败: {e}"))?,
    );

    let sname: rustls::pki_types::ServerName<'_> = server_name
        .to_string()
        .try_into()
        .map_err(|e| format!("无效的主机名: {e}"))?;

    let client = rustls::ClientConnection::new(config, sname)
        .map_err(|e| format!("创建 TLS 连接失败: {e}"))?;

    let mut tls_stream = rustls::StreamOwned::new(client, TimeoutTcpStream::new(stream));
    tls_stream.flush().map_err(|e| format!("TLS 握手失败: {e}"))?;

    let cert = tls_stream
        .conn
        .peer_certificates()
        .and_then(|c| c.first())
        .ok_or_else(|| "服务器未提供 TLS 证书".to_string())?;

    use x509_cert::der::Decode as _;
    let parsed = x509_cert::Certificate::from_der(cert).map_err(|e| format!("解析服务器证书失败: {e}"))?;
    let pub_key = parsed
        .tbs_certificate()
        .subject_public_key_info()
        .subject_public_key
        .as_bytes()
        .ok_or_else(|| "服务器公钥格式异常".to_string())?
        .to_owned();

    Ok((tls_stream, pub_key))
}

fn try_connect_rdp(
    host: &Host,
    password: String,
    width: u16,
    height: u16,
    standard_only: bool,
) -> Result<(ConnectionResult, UpgradedFramed), (String, bool)> {
    let port = if host.port == 0 { 3389 } else { host.port };
    let addr = (host.host.as_str(), port)
        .to_socket_addrs()
        .map_err(|e| (format!("解析主机地址失败: {e}"), false))?
        .next()
        .ok_or_else(|| ("无法解析主机 IP 地址".to_string(), false))?;

    let tcp = TcpStream::connect_timeout(&addr, Duration::from_secs(10))
        .map_err(|e| (format!("连接远程桌面端口失败: {e}"), false))?;
    tcp.set_read_timeout(Some(Duration::from_secs(8)))
        .map_err(|e| (format!("设置套接字超时失败: {e}"), false))?;
    let client_addr = tcp.local_addr().map_err(|e| (e.to_string(), false))?;

    let cfg = build_connector_config(host, password, width.max(640), height.max(480), standard_only);
    let mut framed = ironrdp_blocking::Framed::new(tcp);
    let mut connector = connector::ClientConnector::new(cfg, client_addr);

    let should_upgrade = match ironrdp_blocking::connect_begin(&mut framed, &mut connector) {
        Ok(u) => u,
        Err(e) => {
            let msg = format!("{e}");
            let need_fallback = !standard_only && msg.contains("Standard RDP Security");
            return Err((format!("RDP 握手失败: {msg}"), need_fallback));
        }
    };

    let initial_stream = framed.into_inner_no_leftover();
    let (rdp_stream, server_pub_key) = if standard_only {
        (RdpStream::Plain(TimeoutTcpStream::new(initial_stream)), Vec::new())
    } else {
        let (tls, pk) = tls_upgrade(initial_stream, &host.host).map_err(|e| (e, false))?;
        (RdpStream::Tls(Box::new(tls)), pk)
    };

    let upgraded = ironrdp_blocking::mark_as_upgraded(should_upgrade, &mut connector);
    let mut upgraded_framed = ironrdp_blocking::Framed::new(rdp_stream);

    let mut network_client = ReqwestNetworkClient;
    let res = ironrdp_blocking::connect_finalize(
        upgraded,
        connector,
        &mut upgraded_framed,
        &mut network_client,
        host.host.clone().into(),
        server_pub_key,
        None,
    )
    .and_then(connector::ConnectionOutcome::into_connected)
    .map_err(|e| {
        let msg = if standard_only {
            format!("该服务器仅支持传统 Standard RDP 安全协议，内置引擎暂不支持其加密层（详细: {e:?}）")
        } else {
            format!("RDP 身份认证或协商失败: {e:?}")
        };
        (msg, false)
    })?;

    // 进入交互阶段后改用短超时，以便及时轮询前端键鼠输入队列
    upgraded_framed
        .get_inner_mut()
        .0
        .set_read_timeout(Some(Duration::from_millis(16)));

    Ok((res, upgraded_framed))
}

fn connect_rdp_sync(
    host: &Host,
    password: String,
    width: u16,
    height: u16,
) -> Result<(ConnectionResult, UpgradedFramed), String> {
    match try_connect_rdp(host, password.clone(), width, height, false) {
        Ok(ok) => Ok(ok),
        Err((_, true)) => try_connect_rdp(host, password, width, height, true).map_err(|(e, _)| e),
        Err((e, false)) => Err(e),
    }
}

fn emit_dirty_rect(
    app: &AppHandle,
    session_id: &str,
    image: &DecodedImage,
    x: u16,
    y: u16,
    w: u16,
    h: u16,
) {
    let dw = image.width();
    let dh = image.height();
    if w == 0 || h == 0 || x >= dw || y >= dh {
        return;
    }
    let cw = w.min(dw - x);
    let ch = h.min(dh - y);
    let stride = usize::from(dw) * 4;
    let row_bytes = usize::from(cw) * 4;
    let data = image.data();
    let mut rect_buf = Vec::with_capacity(row_bytes * usize::from(ch));
    for row in 0..usize::from(ch) {
        let start = (usize::from(y) + row) * stride + usize::from(x) * 4;
        let end = start + row_bytes;
        if end <= data.len() {
            rect_buf.extend_from_slice(&data[start..end]);
        }
    }
    let _ = app.emit(
        "rdp:frame",
        json!({
            "session_id": session_id,
            "x": x,
            "y": y,
            "w": cw,
            "h": ch,
            "desktop_w": dw,
            "desktop_h": dh,
            "data": B64.encode(rect_buf),
        }),
    );
}

pub fn spawn_rdp_session(
    app: AppHandle,
    session_id: String,
    host: Host,
    password: String,
    width: u16,
    height: u16,
) -> Result<(Sender<RdpCmd>, u16, u16), String> {
    let (connection_result, mut framed) = connect_rdp_sync(&host, password, width, height)?;
    let dw = connection_result.desktop_size.width;
    let dh = connection_result.desktop_size.height;
    let (tx, rx): (Sender<RdpCmd>, Receiver<RdpCmd>) = mpsc::channel();

    std::thread::spawn(move || {
        let mut image = DecodedImage::new(
            ironrdp::graphics::image_processing::PixelFormat::RgbA32,
            dw,
            dh,
        );
        let mut active_stage = ActiveStageBuilder {
            static_channels: connection_result.static_channels,
            user_channel_id: connection_result.user_channel_id,
            io_channel_id: connection_result.io_channel_id,
            message_channel_id: connection_result.message_channel_id,
            share_id: connection_result.share_id,
            compression_type: connection_result.compression_type,
            enable_server_pointer: connection_result.enable_server_pointer,
            pointer_software_rendering: connection_result.pointer_software_rendering,
        }
        .build();

        let mut close_reason = "远程桌面连接已断开".to_string();

        'session: loop {
            // 1. 排空前端输入指令队列
            let mut batch = Vec::new();
            while let Ok(cmd) = rx.try_recv() {
                match cmd {
                    RdpCmd::Disconnect => {
                        close_reason = "已主动断开远程桌面".to_string();
                        break 'session;
                    }
                    RdpCmd::Input(ev) => batch.extend(ev),
                }
            }
            if !batch.is_empty() {
                if let Ok(outputs) = active_stage.process_fastpath_input(&mut image, &batch) {
                    for out in outputs {
                        if let ActiveStageOutput::ResponseFrame(frame) = out {
                            if framed.write_all(&frame).is_err() {
                                break 'session;
                            }
                        }
                    }
                }
            }

            // 2. 读取服务器 PDU（16ms 短超时，不阻塞输入）
            match framed.read_pdu() {
                Ok((action, payload)) => {
                    match active_stage.process(&mut image, action, &payload, framed.last_read_at()) {
                        Ok(outputs) => {
                            for out in outputs {
                                match out {
                                    ActiveStageOutput::ResponseFrame(frame) => {
                                        if framed.write_all(&frame).is_err() {
                                            break 'session;
                                        }
                                    }
                                    ActiveStageOutput::GraphicsUpdate(region) => {
                                        let w = region.right.saturating_sub(region.left);
                                        let h = region.bottom.saturating_sub(region.top);
                                        emit_dirty_rect(&app, &session_id, &image, region.left, region.top, w, h);
                                    }
                                    ActiveStageOutput::Terminate(_) => {
                                        close_reason = "服务器结束了远程桌面会话".to_string();
                                        break 'session;
                                    }
                                    _ => {}
                                }
                            }
                        }
                        Err(e) => {
                            close_reason = format!("RDP 会话处理异常: {e}");
                            break 'session;
                        }
                    }
                }
                Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => {
                    continue;
                }
                Err(e) => {
                    close_reason = format!("网络读取中断: {e}");
                    break 'session;
                }
            }
        }

        let _ = app.emit(
            "rdp:closed",
            json!({ "session_id": session_id, "reason": close_reason }),
        );
    });

    Ok((tx, dw, dh))
}
