import { invoke } from "@tauri-apps/api/core";
import type { CloudPullResult, CloudPushResult, CloudStatus, ConnectResult, Host, ListResult, RdpConnectResult, RdpInputEvent, SshConfigEntry } from "./types";

export const listHosts = () => invoke<Host[]>("list_hosts");

export const readSshConfig = () => invoke<SshConfigEntry[]>("read_ssh_config");

export const readSshConfigRaw = () => invoke<{ path: string; content: string }>("read_ssh_config_raw");

export const writeSshConfigRaw = (content: string) => invoke<void>("write_ssh_config_raw", { content });

export const transferCancel = (taskId: string) => invoke<void>("transfer_cancel", { taskId });

export const saveHost = (host: Host, password?: string) =>
  invoke<Host>("save_host", { host, password: password ?? null });

export const deleteHost = (id: string) => invoke<void>("delete_host", { id });

export const connectHost = (hostId: string, password: string | undefined, cols: number, rows: number) =>
  invoke<ConnectResult>("connect_host", { hostId, password: password ?? null, cols, rows });

export const termWrite = (sessionId: string, data: string) =>
  invoke<void>("term_write", { sessionId, data });

export const termResize = (sessionId: string, cols: number, rows: number) =>
  invoke<void>("term_resize", { sessionId, cols, rows });

export const disconnect = (sessionId: string) => invoke<void>("disconnect", { sessionId });

export const sftpList = (sessionId: string, path: string) =>
  invoke<ListResult>("sftp_list", { sessionId, path });

export const checkUpdate = () =>
  invoke<{ tag_name: string; html_url: string; setup?: string }>("check_update");

export const getHostPassword = (hostId: string) =>
  invoke<string | null>("get_host_password", { hostId });

export const downloadUpdate = (url: string, name: string, dir?: string) =>
  invoke<string>("download_update", { url, name, dir: dir || null });

export const installUpdate = (path: string, dir?: string) =>
  invoke<void>("install_update", { path, dir: dir || null });

export const sftpMkdir = (sessionId: string, path: string) =>
  invoke<void>("sftp_mkdir", { sessionId, path });

export const sftpRemove = (sessionId: string, path: string, isDir: boolean) =>
  invoke<void>("sftp_remove", { sessionId, path, isDir });

export const sftpDownload = (sessionId: string, remote: string, local: string) =>
  invoke<string>("sftp_download", { sessionId, remote, local });

export const sftpUpload = (sessionId: string, local: string, remote: string) =>
  invoke<string>("sftp_upload", { sessionId, local, remote });

export const monitorStart = (sessionId: string) => invoke<void>("monitor_start", { sessionId });

export const monitorStop = (sessionId: string) => invoke<void>("monitor_stop", { sessionId });

export const launchRdp = (hostId: string, password?: string) =>
  invoke<string>("launch_rdp", { hostId, password: password ?? null });

export const connectRdpBuiltin = (
  hostId: string,
  password: string | undefined,
  x: number,
  y: number,
  width: number,
  height: number
) => invoke<RdpConnectResult>("connect_rdp_builtin", { hostId, password: password ?? null, x, y, width, height });

export const rdpNativeBounds = (
  sessionId: string,
  x: number,
  y: number,
  width: number,
  height: number,
  visible: boolean
) => invoke<void>("rdp_native_bounds", { sessionId, x, y, width, height, visible });

export const rdpNativeResize = (sessionId: string, width: number, height: number) =>
  invoke<void>("rdp_native_resize", { sessionId, width, height });

export const rdpInput = (sessionId: string, events: RdpInputEvent[]) =>
  invoke<void>("rdp_input", { sessionId, events });

export const rdpDisconnect = (sessionId: string) =>
  invoke<void>("rdp_disconnect", { sessionId });

export const cloudStatus = () => invoke<CloudStatus>("cloud_status");

export const cloudLogin = (serverUrl: string, username: string, password: string) =>
  invoke<CloudStatus>("cloud_login", { serverUrl, username, password });

export const cloudRegister = (serverUrl: string, username: string, password: string) =>
  invoke<CloudStatus>("cloud_register", { serverUrl, username, password });

export const cloudLogout = (allDevices = false) =>
  invoke<CloudStatus>("cloud_logout", { allDevices });

export const cloudPushVault = (passphrase: string, includeSecrets: boolean) =>
  invoke<CloudPushResult>("cloud_push_vault", { passphrase, includeSecrets });

export const cloudPullVault = (passphrase: string, mergeLocal = true) =>
  invoke<CloudPullResult>("cloud_pull_vault", { passphrase, mergeLocal });