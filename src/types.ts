export interface Host {
  id: string;
  name: string;
  group: string;
  protocol?: "ssh" | "rdp";
  rdp_mode?: "builtin" | "external";
  host: string;
  port: number;
  username: string;
  auth: "password" | "key";
  key_path?: string | null;
  save_password: boolean;
}

export interface SessionInfo {
  id: string;
  hostId: string;
  title: string;
  latency: number;
  connected: boolean;
  kind?: "ssh" | "rdp";
  nativeWin?: boolean;
  desktopW?: number;
  desktopH?: number;
}

export interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  mtime: number;
  perm: number;
  uid: number;
  gid: number;
}

export interface ListResult {
  path: string;
  entries: FileEntry[];
}

export interface Transfer {
  taskId: string;
  name: string;
  kind: "download" | "upload";
  transferred: number;
  total: number;
  done: boolean;
  error?: string | null;
  speed: number;
  updatedAt: number;
}

export type TransferInput = Omit<Transfer, "speed" | "updatedAt">;

export interface TermDataPayload {
  session_id: string;
  data: string;
}

export interface TermClosedPayload {
  session_id: string;
}

export interface ProgressPayload {
  task_id: string;
  name: string;
  kind: "download" | "upload";
  transferred: number;
  total: number;
  done: boolean;
  error: string | null;
}

export interface ConnectResult {
  session_id: string;
  title: string;
  host_id: string;
  latency_ms: number;
}

export interface SshConfigEntry {
  alias: string;
  host_name: string;
  port: number;
  user: string | null;
  identity_file: string | null;
  proxy_jump: string | null;
}

export interface ProcInfo {
  pid: number;
  name: string;
  cpu: number;
  mem: number;
}

export interface DirUsage {
  name: string;
  used: number;
  avail: number;
  total: number;
}

export interface MonitorStats {
  cpu: number;
  mem_used: number;
  mem_total: number;
  swap_used: number;
  swap_total: number;
  rx_rate: number;
  tx_rate: number;
  disk_used: number;
  disk_total: number;
  load1: number;
  load5: number;
  load15: number;
  uptime: number;
  os: string;
  kernel: string;
  hostname: string;
  ip: string;
  procs: ProcInfo[];
  dirs: DirUsage[];
}

export interface CloudStatus {
  server_url: string;
  username: string;
  logged_in: boolean;
  vault_version: number;
  last_sync_at: number;
}

export interface CloudPushResult {
  status: CloudStatus;
  host_count: number;
  secret_count: number;
}

export interface CloudPullResult {
  status: CloudStatus;
  total_hosts: number;
  added_hosts: number;
  secret_count: number;
}

export interface RdpConnectResult {
  session_id: string;
  host_id: string;
  title: string;
  desktop_w: number;
  desktop_h: number;
  native_win?: boolean;
}

export interface RdpFramePayload {
  session_id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  desktop_w: number;
  desktop_h: number;
  data: string;
}

export interface RdpClosedPayload {
  session_id: string;
  reason: string;
}

export type RdpInputEvent =
  | { kind: "mouse"; x: number; y: number; flags: number; wheel: number }
  | { kind: "key"; scancode: number; down: boolean; extended: boolean }
  | { kind: "unicode"; code: number; down: boolean };

export interface MonitorStatsPayload {
  session_id: string;
  stats: MonitorStats;
}

export interface MonitorErrorPayload {
  session_id: string;
  error: string;
}

export type TermThemeId =
  | "base"
  | "dark"
  | "solarized-light"
  | "solarized-dark"
  | "dracula"
  | "ocean";

export type CursorStyle = "block" | "underline" | "bar";

export interface TermSettings {
  fontSize: number;
  themeId: TermThemeId;
  rightClickPaste: boolean;
  mouseWheelSignal: boolean;
  copyOnSelect: boolean;
  cursorBlink: boolean;
  cursorStyle: CursorStyle;
  optionInsertPaste: boolean;
  dangerCommands: string;
}

export type PageTab = "hosts" | "setting" | "session";
