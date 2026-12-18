import { create } from "zustand";
import * as api from "./api";
import { getHostThemes, getTermSettings, saveHostThemes, saveTermSettings } from "./theme";
import type { CloudStatus, FileEntry, Host, MonitorStats, PageTab, SessionInfo, TermSettings, TermThemeId, Transfer, TransferInput } from "./types";

export interface FilesState {
  path: string;
  entries: FileEntry[];
  loading: boolean;
  error: string | null;
}

export interface DialogState {
  mode: "new" | "edit" | "auth";
  host: Host | null;
}

export interface MonitorState {
  stats: MonitorStats | null;
  cpuHist: number[];
  memHist: number[];
  rxHist: number[];
  txHist: number[];
  error: string | null;
  running: boolean;
}

const HIST_CAP = 60;
const push = (arr: number[], v: number) => [...arr.slice(-(HIST_CAP - 1)), v];

export const emptyMonitor = (): MonitorState => ({
  stats: null,
  cpuHist: [],
  memHist: [],
  rxHist: [],
  txHist: [],
  error: null,
  running: false,
});

interface Store {
  hosts: Host[];
  sessions: SessionInfo[];
  activeId: string | null;
  files: Record<string, FilesState>;
  transfers: Transfer[];
  dialog: DialogState | null;
  toast: string | null;
  split: number;
  sidebarWidth: number;
  monCollapsed: boolean;
  view: "terminal" | "monitor";
  // 监控数据按 hostId 键控：同主机多标签共享，切换标签不重置
  monitor: Record<string, MonitorState>;
  cloud: CloudStatus | null;
  overlay: boolean;
  pageTab: PageTab;
  settingOpen: boolean;
  alwaysOnTop: boolean;
  searchOpen: boolean;
  hostSearch: string;
  termSettings: TermSettings;
  hostThemes: Record<string, TermThemeId>;

  loadHosts(): Promise<void>;
  setOverlay(v: boolean): void;
  setPageTab(tab: PageTab): void;
  openSettingTab(): void;
  closeSettingTab(): void;
  setAlwaysOnTop(v: boolean): void;
  setSearchOpen(v: boolean): void;
  setHostSearch(q: string): void;
  updateTermSettings(patch: Partial<TermSettings>): void;
  setHostTheme(hostId: string, themeId: TermThemeId | null): void;
  loadCloudStatus(): Promise<void>;
  setCloudStatus(status: CloudStatus): void;
  saveHost(h: Host, password?: string): Promise<Host>;
  deleteHost(id: string): Promise<void>;
  connect(hostId: string, password?: string, reuse?: boolean): Promise<boolean>;
  closeSession(sid: string): Promise<void>;
  setActive(sid: string): void;
  markClosed(sid: string): void;
  listFiles(sid: string, path: string): Promise<void>;
  upsertTransfer(t: TransferInput): void;
  clearTransfers(): void;
  openDialog(d: DialogState): void;
  closeDialog(): void;
  showToast(msg: string): void;
  setSplit(v: number): void;
  setSidebarWidth(v: number): void;
  toggleMonCollapsed(): void;
  setView(v: "terminal" | "monitor"): void;
  ingestStats(sid: string, stats: MonitorStats): void;
  setMonitorError(sid: string, error: string): void;
  setMonitorRunning(sid: string, running: boolean): void;
}

let toastTimer: number | undefined;

const savedSideW = Number(localStorage.getItem("linuxssh.sidebarWidth"));

export const useStore = create<Store>((set, get) => ({
  hosts: [],
  sessions: [],
  activeId: null,
  files: {},
  transfers: [],
  dialog: null,
  toast: null,
  split: 52,
  sidebarWidth: savedSideW >= 200 && savedSideW <= 440 ? savedSideW : 256,
  monCollapsed: false,
  view: "terminal",
  monitor: {},
  cloud: null,
  overlay: false,
  pageTab: "hosts",
  settingOpen: false,
  alwaysOnTop: false,
  searchOpen: false,
  hostSearch: "",
  termSettings: getTermSettings(),
  hostThemes: getHostThemes(),

  setOverlay(overlay) {
    set({ overlay });
  },
  setPageTab(pageTab) {
    set({ pageTab });
  },
  openSettingTab() {
    set({ settingOpen: true, pageTab: "setting" });
  },
  closeSettingTab() {
    set((s) => ({
      settingOpen: false,
      pageTab: s.pageTab === "setting" ? (s.activeId ? "session" : "hosts") : s.pageTab,
    }));
  },
  setAlwaysOnTop(alwaysOnTop) {
    set({ alwaysOnTop });
  },
  setSearchOpen(searchOpen) {
    set((s) => ({ searchOpen, hostSearch: searchOpen ? s.hostSearch : "" }));
  },
  setHostSearch(hostSearch) {
    set({ hostSearch });
  },
  updateTermSettings(patch) {
    set((s) => {
      const next = { ...s.termSettings, ...patch };
      saveTermSettings(next);
      return { termSettings: next };
    });
  },
  setHostTheme(hostId, themeId) {
    set((s) => {
      const next = { ...s.hostThemes };
      if (themeId) next[hostId] = themeId;
      else delete next[hostId];
      saveHostThemes(next);
      return { hostThemes: next };
    });
  },
  async loadHosts() {
    try {
      set({ hosts: await api.listHosts() });
    } catch (e) {
      get().showToast(String(e));
    }
  },

  async loadCloudStatus() {
    try {
      set({ cloud: await api.cloudStatus() });
    } catch {
      // 忽略初始化失败
    }
  },

  setCloudStatus(cloud) {
    set({ cloud });
  },

  async saveHost(h, password) {
    const saved = await api.saveHost(h, password);
    set((s) => {
      const idx = s.hosts.findIndex((x) => x.id === saved.id);
      const hosts = [...s.hosts];
      if (idx >= 0) hosts[idx] = saved;
      else hosts.push(saved);
      // 改名后同步已开会话的标签标题
      const sessions = s.sessions.map((x) => (x.hostId === saved.id ? { ...x, title: saved.name } : x));
      return { hosts, sessions };
    });
    return saved;
  },

  async deleteHost(id) {
    // 先断开该主机的在线会话，避免后端 SSH 通道与监控残留
    const sess = get().sessions.filter((x) => x.hostId === id);
    await Promise.all(sess.map((x) => api.disconnect(x.id).catch(() => {})));
    await api.deleteHost(id);
    set((s) => {
      const sessions = s.sessions.filter((x) => x.hostId !== id);
      const files = { ...s.files };
      sess.forEach((x) => delete files[x.id]);
      const monitor = { ...s.monitor };
      delete monitor[id];
      return {
        hosts: s.hosts.filter((h) => h.id !== id),
        sessions,
        files,
        monitor,
        activeId: sess.some((x) => x.id === s.activeId)
          ? (sessions[sessions.length - 1]?.id ?? null)
          : s.activeId,
      };
    });
  },

  async connect(hostId, password, reuse = true) {
    const host = get().hosts.find((h) => h.id === hostId);
    if (host?.protocol === "rdp") {
      if (host.rdp_mode === "external") {
        try {
          const msg = await api.launchRdp(hostId, password);
          set({ dialog: null });
          get().showToast(msg);
          return true;
        } catch (e) {
          get().showToast(String(e));
          return false;
        }
      }
      const existingRdp = get().sessions.find((x) => x.hostId === hostId && x.connected && x.kind === "rdp");
      if (reuse && existingRdp && !password) {
        set({ activeId: existingRdp.id, pageTab: "session", dialog: null });
        return true;
      }
      try {
        const dpr = window.devicePixelRatio || 1;
        const x = 0;
        const y = Math.round(74 * dpr);
        const w = Math.max(800, Math.min(3840, Math.round(window.innerWidth * dpr)));
        const h = Math.max(600, Math.min(2160, Math.round((window.innerHeight - 98) * dpr)));
        const r = await api.connectRdpBuiltin(hostId, password, x, y, w, h);
        const session: SessionInfo = {
          id: r.session_id,
          hostId: r.host_id,
          title: r.title,
          latency: 0,
          connected: true,
          kind: "rdp",
          nativeWin: Boolean(r.native_win),
          desktopW: r.desktop_w,
          desktopH: r.desktop_h,
        };
        set((s) => ({
          sessions: [...s.sessions, session],
          activeId: session.id,
          pageTab: "session",
          dialog: null,
        }));
        return true;
      } catch (e) {
        const msg = String(e);
        get().showToast(msg);
        if (/logon|CredSSP|invalid.*password|密码不正确|请输入远程桌面密码/i.test(msg)) {
          set({ dialog: { mode: "auth", host } });
        }
        return false;
      }
    }
    const existing = get().sessions.find((x) => x.hostId === hostId && x.connected);
    if (reuse && existing && !password) {
      set({ activeId: existing.id, pageTab: "session", dialog: null });
      return true;
    }
    try {
      const r = await api.connectHost(hostId, password, 80, 24);
      const session: SessionInfo = {
        id: r.session_id,
        hostId: r.host_id,
        title: r.title,
        latency: r.latency_ms,
        connected: true,
      };
      set((s) => ({
        sessions: [...s.sessions, session],
        activeId: session.id,
        pageTab: "session",
        dialog: null,
        files: {
          ...s.files,
          [session.id]: { path: ".", entries: [], loading: true, error: null },
        },
      }));
      get().listFiles(session.id, ".");
      return true;
    } catch (e) {
      const msg = String(e);
      get().showToast(msg);
      if (/认证|密码|私钥|auth/i.test(msg) && host) {
        set({ dialog: { mode: "auth", host } });
      }
      return false;
    }
  },

  async closeSession(sid) {
    const target = get().sessions.find((x) => x.id === sid);
    if (target?.kind === "rdp") {
      await api.rdpDisconnect(sid).catch(() => {});
    } else {
      await api.disconnect(sid).catch(() => {});
    }
    set((s) => {
      const sess = s.sessions.find((x) => x.id === sid);
      const sessions = s.sessions.filter((x) => x.id !== sid);
      const files = { ...s.files };
      delete files[sid];
      const monitor = { ...s.monitor };
      if (sess && !sessions.some((x) => x.hostId === sess.hostId)) delete monitor[sess.hostId];
      const nextActive = s.activeId === sid ? (sessions[sessions.length - 1]?.id ?? null) : s.activeId;
      return {
        sessions,
        files,
        monitor,
        activeId: nextActive,
        pageTab: s.pageTab === "session" && !nextActive ? "hosts" : s.pageTab,
      };
    });
  },

  setActive(sid) {
    set({ activeId: sid, pageTab: "session" });
  },

  markClosed(sid) {
    const sess = get().sessions.find((x) => x.id === sid);
    set((s) => ({
      sessions: s.sessions.map((x) => (x.id === sid ? { ...x, connected: false } : x)),
    }));
    if (sess) get().showToast(`「${sess.title}」连接已断开`);
  },

  async listFiles(sid, path) {
    set((s) => ({
      files: {
        ...s.files,
        [sid]: { ...(s.files[sid] ?? { path: ".", entries: [] }), loading: true, error: null },
      },
    }));
    try {
      const r = await api.sftpList(sid, path);
      set((s) => ({
        files: { ...s.files, [sid]: { path: r.path, entries: r.entries, loading: false, error: null } },
      }));
    } catch (e) {
      set((s) => ({
        files: {
          ...s.files,
          [sid]: { ...(s.files[sid] ?? { path, entries: [] }), loading: false, error: String(e) },
        },
      }));
    }
  },

  upsertTransfer(t) {
    set((s) => {
      const idx = s.transfers.findIndex((x) => x.taskId === t.taskId);
      const transfers = [...s.transfers];
      const now = Date.now();
      if (idx >= 0) {
        const old = transfers[idx];
        // 指数平滑瞬时速度，避免进度事件抖动导致数字跳变
        let speed = old.speed;
        if (!t.done && now - old.updatedAt >= 50) {
          const inst = Math.max(0, (t.transferred - old.transferred) / ((now - old.updatedAt) / 1000));
          speed = old.speed > 0 ? old.speed * 0.65 + inst * 0.35 : inst;
        }
        transfers[idx] = {
          ...t,
          transferred: t.done && !t.error ? t.transferred : t.transferred || old.transferred,
          total: t.total || old.total,
          speed: t.done ? 0 : speed,
          updatedAt: now,
        };
      } else {
        transfers.push({ ...t, speed: 0, updatedAt: now });
      }
      return { transfers: transfers.slice(-50) };
    });
  },

  clearTransfers() {
    set((s) => ({ transfers: s.transfers.filter((t) => !t.done) }));
  },

  openDialog(d) {
    set({ dialog: d });
  },
  closeDialog() {
    set({ dialog: null });
  },

  showToast(msg) {
    if (toastTimer) window.clearTimeout(toastTimer);
    set({ toast: msg });
    toastTimer = window.setTimeout(() => set({ toast: null }), 4000);
  },

  setSplit(v) {
    set({ split: Math.min(80, Math.max(25, v)) });
  },

  setSidebarWidth(v) {
    const w = Math.min(440, Math.max(200, Math.round(v)));
    localStorage.setItem("linuxssh.sidebarWidth", String(w));
    set({ sidebarWidth: w });
  },

  toggleMonCollapsed() {
    set((s) => ({ monCollapsed: !s.monCollapsed }));
  },

  setView(v) {
    set({ view: v });
  },

  ingestStats(sid, stats) {
    const hostId = get().sessions.find((x) => x.id === sid)?.hostId;
    if (!hostId) return;
    set((s) => {
      const m = s.monitor[hostId] ?? emptyMonitor();
      return {
        monitor: {
          ...s.monitor,
          [hostId]: {
            ...m,
            stats,
            error: null,
            running: true,
            cpuHist: push(m.cpuHist, stats.cpu),
            memHist: push(m.memHist, stats.mem_total ? (stats.mem_used / stats.mem_total) * 100 : 0),
            rxHist: push(m.rxHist, stats.rx_rate),
            txHist: push(m.txHist, stats.tx_rate),
          },
        },
      };
    });
  },

  setMonitorError(sid, error) {
    const hostId = get().sessions.find((x) => x.id === sid)?.hostId;
    if (!hostId) return;
    set((s) => ({
      monitor: {
        ...s.monitor,
        [hostId]: { ...(s.monitor[hostId] ?? emptyMonitor()), error, running: false },
      },
    }));
  },

  setMonitorRunning(sid, running) {
    const hostId = get().sessions.find((x) => x.id === sid)?.hostId;
    if (!hostId) return;
    set((s) => ({
      monitor: {
        ...s.monitor,
        [hostId]: { ...(s.monitor[hostId] ?? emptyMonitor()), running },
      },
    }));
  },
}));