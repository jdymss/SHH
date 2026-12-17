//! Windows 远程桌面（RDP）客户端拉起模块（支持 Windows mstsc 与 macOS Windows App / Microsoft Remote Desktop）
use crate::hosts;
use std::path::PathBuf;

fn rdp_temp_file(host_id: &str) -> PathBuf {
    std::env::temp_dir().join(format!("linuxssh_{host_id}.rdp"))
}

/// 生成标准 .rdp 配置文件并通过系统原生远程桌面程序打开
pub fn launch_rdp(host_id: &str, password: Option<String>) -> Result<String, String> {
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
    let secret = provided.or_else(|| hosts::get_secret(&host.id));

    let addr = if host.port == 3389 || host.port == 0 {
        host.host.clone()
    } else {
        format!("{}:{}", host.host, host.port)
    };

    let rdp_content = format!(
        "full address:s:{addr}\n\
         username:s:{user}\n\
         prompt for credentials:i:{prompt}\n\
         administrative session:i:0\n\
         screen mode id:i:2\n\
         use multimon:i:0\n\
         desktopwidth:i:1440\n\
         desktopheight:i:900\n\
         session bpp:i:32\n\
         compression:i:1\n\
         redirectclipboard:i:1\n",
        addr = addr,
        user = host.username,
        prompt = if secret.is_some() { 0 } else { 1 },
    );

    let rdp_path = rdp_temp_file(&host.id);
    std::fs::write(&rdp_path, rdp_content).map_err(|e| format!("写入 RDP 配置文件失败: {e}"))?;

    #[cfg(windows)]
    {
        if let Some(pass) = &secret {
            // 写入 Windows 凭据管理器以便 mstsc 免密连接
            let target = format!("TERMSRV/{}", host.host);
            let _ = std::process::Command::new("cmdkey")
                .args([
                    &format!("/generic:{target}"),
                    &format!("/user:{}", host.username),
                    &format!("/pass:{pass}"),
                ])
                .output();
        }
        let windir = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
        #[cfg(target_arch = "x86_64")]
        let candidates = [
            format!("{windir}\\System64\\mstsc.exe"),
            format!("{windir}\\System32\\mstsc.exe"),
        ];
        #[cfg(not(target_arch = "x86_64"))]
        let candidates = [
            format!("{windir}\\System32\\mstsc.exe"),
            format!("{windir}\\Sysnative\\mstsc.exe"),
        ];
        let mstsc_bin = candidates
            .into_iter()
            .find(|p| std::path::Path::new(p).exists())
            .unwrap_or_else(|| "mstsc".to_string());

        std::process::Command::new(&mstsc_bin)
            .arg(&rdp_path)
            .spawn()
            .map_err(|e| format!("启动 Windows 远程桌面 ({mstsc_bin}) 失败: {e}"))?;
        return Ok(format!("已启动 Windows 远程桌面（{mstsc_bin}）：{}", host.name));
    }

    #[cfg(target_os = "macos")]
    {
        // 优先尝试新版「Windows App」，其次「Microsoft Remote Desktop」，最后系统默认关联打开
        let candidates = [
            ("Windows App", vec!["-a", "Windows App"]),
            ("Microsoft Remote Desktop", vec!["-a", "Microsoft Remote Desktop"]),
        ];
        for (_, args) in candidates {
            if let Ok(status) = std::process::Command::new("open")
                .args(&args)
                .arg(&rdp_path)
                .status()
            {
                if status.success() {
                    return Ok(format!("已通过远程桌面客户端打开：{}", host.name));
                }
            }
        }
        let fallback = std::process::Command::new("open")
            .arg(&rdp_path)
            .status()
            .map_err(|e| format!("打开 RDP 文件失败: {e}"))?;
        if fallback.success() {
            return Ok(format!("已打开远程桌面连接：{}", host.name));
        }
        return Err("未检测到 macOS 远程桌面客户端，请在 App Store 安装免费的「Windows App」（原 Microsoft Remote Desktop）".into());
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = &secret;
        Err("当前操作系统暂不支持内置唤起 Windows 远程桌面，请手动连接 RDP".into())
    }
}
