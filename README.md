# Telnet
![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)
![Python: 3.12+](https://img.shields.io/badge/Python-3.12%2B-green.svg)


一款苹果（macOS）设计风格的远程服务器与桌面管理工具（支持 Windows x86/x64 与 macOS Apple Silicon / Intel）：
**上终端 + 下文件** 的经典分屏布局、左上角三色交通灯苹果风格窗口、磨砂半透明侧栏、**Windows 远程桌面（RDP）一键直连**，以及 **云端账号端到端加密（E2EE）资料同步**。

## 核心亮点

- **纯正苹果（macOS）风格窗口**：Windows 端左上角原生质感红 / 黄 / 绿三色交通灯窗口控制（悬停图标、失焦置灰、磨砂标题栏）；macOS 端启用原生 `Overlay` 透明顶栏融合。
- **云端账号与端到端加密同步**：支持自建轻量云端同步后端（`server/`），主机资料及可选密码 / 口令在客户端本地使用 **PBKDF2-HMAC-SHA256 + AES-256-GCM** 加密后再上传云端，服务器仅存密文，跨设备登录即可一键恢复。
- **Windows 远程桌面（RDP）支持**：新建连接支持切换 **Linux SSH 终端** 与 **Windows 远程桌面 (RDP)**，支持指定端口或留空默认端口；Windows 端自动写入凭据并唤起 `mstsc`，macOS 端自动唤起 `Windows App`（Microsoft Remote Desktop）。
- **SSH / SFTP 与实时监控**：多标签终端、SFTP 文件树与批量传输、CPU / 内存 / 网络 / 进程 / 目录空间实时监控。



## 界面预览

| 服务器列表         | 整页设置中心（Setting） |
| --- | --- |
| ![服务器列表](docs/assets/hosts-dark.png) | ![设置中心](docs/assets/settings.png) |

| 明亮主界面 | 黑暗主界面 |
| --- | --- |
| ![明亮主界面](docs/assets/main-light.png) | ![黑暗主界面](docs/assets/main-dark.png) |

> 预览图为真实前端代码渲染（演示数据），非真机截屏。

## 技术栈

- **外壳**：Tauri 2（Rust）+ WebView2，无边框自绘标题栏，Acrylic/Tabbed 磨砂材质
- **前端**：React 18 + TypeScript + Vite + Zustand，终端渲染 xterm.js
- **SSH 核心**：Rust `ssh2`（libssh2，Windows 下走 WinCNG；macOS 下 vendored OpenSSL 静态链接，不依赖本机环境）
  - 每连接一个工作线程：PTY 终端流式输出（base64 事件推送）+ SFTP 命令队列
  - 文件传输分块执行，块间隙泵终端输出，保证传输时终端不卡
- **凭据安全**：密码存 Windows 凭据管理器 / macOS 钥匙串（`keyring` 分平台后端），主机密钥 TOFU 校验（变更拒连）

## 安装

从 [Releases](../../releases) 下载：

**Windows（10/11，支持 64 位 x64 与 32 位 x86）**

- `Telnet_x.x.x_x64-setup.exe` / `Telnet_x.x.x_x86-setup.exe`：安装版（开始菜单快捷方式 + 卸载项）
- `Telnet-Windows-x64-portable.zip` / `Telnet-Windows-x86-portable.zip`：绿色便携版（解压即用 `Telnet.exe`，无需安装）

WebView2 运行时 Win11 自带、Win10 通常随 Edge 已安装，缺失时安装包会联网补装。
未签名二进制可能触发 SmartScreen 提示（更多信息 → 仍要运行）。

**macOS（11+，Apple Silicon M 系列 / Intel）**

- `Telnet_x.x.x_aarch64.dmg` / `Telnet_x.x.x_x64.dmg`：安装版，拖入 Applications
- `Telnet-macOS-arm64.app.zip` / `Telnet-macOS-x64.app.zip`：绿色版，解压即用
- 芯片不确定：左上角  →「关于本机」，M 开头选 `aarch64 / arm64`，Intel 选 `x64`

未签名包首次打开会被 Gatekeeper 拦截：右键图标 →「打开」→ 再点「打开」；或终端执行 `xattr -cr /Applications/Telnet.app`。
macOS 专属适配：原生 Overlay 标题栏、窗口磨砂 vibrancy、Cmd+C / Cmd+V 复制粘贴、密码存 macOS 钥匙串。

## 云端同步后端部署（可选）

项目内置轻量云端同步服务端（位于 `server/`，基于 FastAPI + SQLite + Argon2id + 双令牌架构）：

```bash
cd server
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
cp .env.example .env   # 请修改 .env 中的 LINUXSSH_JWT_SECRET 为随机强密钥
.venv/bin/uvicorn app:app --host 0.0.0.0 --port 18720
```

覆盖升级不影响连接、凭据与界面偏好；也可在应用内「设置 → 更新」检查新版本（应用内下载 + 静默换装，不跳浏览器）。
更新包保存目录与安装目录均可在设置中指定：安装包下载后保留在所选目录、不自动删除；静默更新默认跟随当前安装位置，也可装进新目录（旧版从原位置卸载）。

## 功能（v0.4）

### 连接与终端

- 主机管理、搜索、密码/私钥认证、记住密码；同地址连接自动去重
- **新建连接时自动读取 `~/.ssh/config`**：单条填表 / 一键全部导入（支持 Include、~ 展开）；另有 ssh config 可视化编辑器
- **顶栏终端多标签**：同主机开新终端、跨主机切换、"+"菜单新建连接；标签标题随改名同步
- 终端（xterm-256color、常亮光标、断线提示与重连）；复制粘贴全套键位：
  Ctrl+Shift+C/V、Ctrl+C 有选区复制否则 SIGINT、Ctrl+V / 右键 / Shift+Insert 粘贴、Ctrl+Insert 复制；
  macOS 下 Cmd+C / Cmd+V 生效（Cmd+C 无选区时也复制）

### 文件与传输

- SFTP：目录浏览/面包屑、上传（按钮/拖拽）、下载、**文件夹递归下载**、新建文件夹、删除；
  完整列：名称/大小/类型/修改时间/权限(rwx)/用户(组)；文件图标按类型着色
- **左侧目录树侧栏**：懒加载子目录、自动展开当前路径祖先链（上一级与兄弟目录一眼可见）、
  点击跳转/箭头展开、可折叠且偏好记忆；**分隔线拖拽调宽（150–420px）并记忆**；回退按钮为左箭头、紧贴路径右侧；表头整行吸顶
- **传输记录面板**：实时速度（指数平滑防抖）、进度、**任务取消**、已完成/失败留痕，可清除

### 监控（免 agent）

- 侧栏监控/系统信息双页签；**连接 IP 行 + CPU 环形仪表 + 趋势曲线**
- **进程 Top5（瞬时口径）**：/proc ticks 差值计算瞬时 CPU，按瞬时降序，热力着色；BusyBox 环境回退 ps 均值
- **目录空间段**：根目录各文件夹占用（du -x，不跨子挂载）+ 所在文件系统可用（df），青色占用条；
  占用与可用为不同口径（文件夹内容体积 vs 盘级剩余），悬停可见盘级总量；≥1T 自动进位 T
- 目录扫描整体后台化，不阻塞采样循环；内存/交换/磁盘语义配色占用条、网络速率双曲线、负载；系统信息大字号宽松排版
- **按主机常驻采样**：切换标签不重置曲线；2 秒采样；复用 SSH 连接跑持久采集循环（/proc + df + ps + du + uname）
- 完整监控页（大曲线 + 进程表）；侧栏宽度可拖拽；状态栏常驻迷你 CPU 与连接延迟

### 服务器列表与设置中心（v0.4 升级）

- **服务器列表（hosts）**：常驻 `hosts` 标签页，支持实时搜索过滤、一键克隆主机、新建独立终端、单主机专属终端主题切换、编辑配置与二次确认删除。
- **整页设置中心（Setting）**：
  - **默认主题**：字号选择 + 6 套终端配色卡片（Base / Dark / Solarized Light / Solarized Dark / Dracula / Ocean）。
  - **其他设置**：右键粘贴、终端鼠标滚轮信号、选中即复制到剪切板、光标闪烁、光标样式（block / underline / bar）、`Option/Alt+Insert` 粘贴及黑暗/明亮/跟随系统外观切换。
  - **危险命令**：支持多行自定义危险命令规则，终端按回车执行前自动拦截并弹出二次确认。
  - **关于与更新**：Rust 原生通道比对 GitHub Releases，支持应用内下载与静默换装重启，以及自定义更新保存与安装目录。

### 视觉

- 暖纸白底 + 语义多色仪表盘、三级字阶、发丝线分隔、指数缓动、reduced-motion 与键盘焦点环
- 右侧两段布局：终端 / 文件管理，分隔线可拖拽
- macOS 下窗口磨砂 vibrancy + 10px 圆角，与系统桌面材质融合

规划中：命令片段、端口转发、跳板机（ProxyJump）、⌘K 命令面板、多会话广播输入。

## 开发

```powershell
npm install          # 前端依赖
npm run tauri dev    # 开发模式（需要 Rust MSVC 工具链 + VS Build Tools C++ 工作负载）
npm run tauri build  # 打包 NSIS 安装包
```

Linux 交叉编译 Windows 包（本仓库 Windows Release 产物的构建方式）：

```bash
npm run tauri build -- --runner cargo-xwin --target x86_64-pc-windows-msvc
```

macOS 包由 GitHub Actions 官方 macOS runner 构建（`.github/workflows/macos.yml`，双架构 dmg + app，
推 tag 或手动触发）；Linux 交叉编译 macOS 不可靠，故不走交叉。

## 目录结构

```
src/                  React 前端
  components/         TitleBar / Sidebar / TerminalArea / FilePanel / StatusBar /
                      ConnectDialog / SshConfigEditor / MonitorPanel / Settings
  store.ts            Zustand 状态（会话/传输/按主机监控）
  theme.ts            主题偏好（跟随系统/明亮/黑暗）
  api.ts              Tauri invoke 封装
src-tauri/
  src/main.rs         Tauri 命令层（主机 CRUD、连接、终端、SFTP、监控）
  src/ssh.rs          SSH 工作线程（PTY + SFTP + 分块传输 + 监控通道）
  src/monitor.rs      /proc 采集脚本与解析（CPU 差值、网速、内存、磁盘、进程）
  src/sshconfig.rs    ~/.ssh/config 解析（Host/Include/通配符）
  src/hosts.rs        主机持久化 + 凭据管理器 + TOFU
```

## 数据存储

- 主机列表：`%APPDATA%\LinuxSSH\hosts.json`（macOS：`~/Library/Application Support/LinuxSSH/hosts.json`）
- 主机密钥指纹：同目录 `known_hosts.json`
- 密码：Windows 凭据管理器 / macOS 钥匙串（服务名 `LinuxSSH`）
- 界面偏好（主题/侧栏宽度/更新包保存目录/安装目录）与 WebView 缓存：`%LOCALAPPDATA%\com.linuxssh.app\`（macOS：`~/Library/WebKit/com.linuxssh.app/`）

## 许可

[MIT](LICENSE)
