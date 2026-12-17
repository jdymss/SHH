import { useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import TitleBar from "./components/TitleBar";
import Sidebar from "./components/Sidebar";
import TerminalArea from "./components/TerminalArea";
import FilePanel from "./components/FilePanel";
import MonitorPanel from "./components/MonitorPanel";
import StatusBar from "./components/StatusBar";
import ConnectDialog from "./components/ConnectDialog";
import SshConfigEditor from "./components/SshConfigEditor";
import Settings from "./components/Settings";
import CloudModal from "./components/CloudModal";
import RdpArea from "./components/RdpArea";
import { useStore } from "./store";
import * as api from "./api";
import { b64ToBytes, terminals } from "./util";
import logo from "./assets/logo.png";
import type {
  MonitorErrorPayload,
  MonitorStatsPayload,
  ProgressPayload,
  TermClosedPayload,
  TermDataPayload,
} from "./types";

export default function App() {
  const { sessions, activeId, dialog, toast, split, setSplit, loadHosts, loadCloudStatus, openDialog, view, sidebarWidth, setSidebarWidth, hosts, connect, overlay } = useStore();
  const activeSession = sessions.find((s) => s.id === activeId) ?? null;
  const mainRef = useRef<HTMLDivElement>(null);
  const [cfgOpen, setCfgOpen] = useState(false);
  const [setOpen, setSetOpen] = useState(false);
  const [cloudOpen, setCloudOpen] = useState(false);
  const [isMax, setIsMax] = useState(false);
  const defaultHosts = hosts.filter((h) => h.group === "默认分组");
  const welcomeHosts = defaultHosts.length > 0 ? defaultHosts : hosts;

  useEffect(() => {
    const win = getCurrentWindow();
    const syncMax = () => win.isMaximized().then(setIsMax).catch(() => {});
    syncMax();
    const unResize = win.onResized(syncMax);
    loadHosts();
    loadCloudStatus();
    const un: UnlistenFn[] = [];
    let disposed = false;
    const reg = (p: Promise<UnlistenFn>) => {
      p.then((f) => {
        if (disposed) f();
        else un.push(f);
      });
    };
    reg(unResize);

    reg(
      listen<TermDataPayload>("term:data", (e) => {
        terminals.get(e.payload.session_id)?.term.write(b64ToBytes(e.payload.data));
      })
    );
    reg(
      listen<TermClosedPayload>("term:closed", (e) => {
        useStore.getState().markClosed(e.payload.session_id);
      })
    );
    reg(
      listen<ProgressPayload>("transfer:progress", (e) => {
        const p = e.payload;
        useStore.getState().upsertTransfer({
          taskId: p.task_id,
          name: p.name,
          kind: p.kind,
          transferred: p.transferred,
          total: p.total,
          done: p.done,
          error: p.error,
        });
      })
    );

    reg(
      listen<MonitorStatsPayload>("monitor:stats", (e) => {
        useStore.getState().ingestStats(e.payload.session_id, e.payload.stats);
      })
    );
    reg(
      listen<MonitorErrorPayload>("monitor:error", (e) => {
        useStore.getState().setMonitorError(e.payload.session_id, e.payload.error);
      })
    );

    return () => {
      disposed = true;
      un.forEach((f) => f());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sessionsKey = sessions.map((s) => `${s.id}${s.connected ? "+" : "-"}`).join("|");
  const monitoredRef = useRef<Set<string>>(new Set());

  // 监控按主机常驻采集：连接建立即后台持续收集，切换标签只换显示、不重启采集；
  // 同主机多标签只跑一条采集流，断开/关闭才停止
  useEffect(() => {
    const desired = new Map<string, string>();
    for (const s of useStore.getState().sessions) {
      if (s.connected && s.kind !== "rdp" && !desired.has(s.hostId)) desired.set(s.hostId, s.id);
    }
    const wanted = new Set(desired.values());
    const cur = monitoredRef.current;
    for (const sid of [...cur]) {
      if (!wanted.has(sid)) {
        cur.delete(sid);
        api.monitorStop(sid).catch(() => {});
        useStore.getState().setMonitorRunning(sid, false);
      }
    }
    for (const sid of wanted) {
      if (!cur.has(sid)) {
        cur.add(sid);
        useStore.getState().setMonitorRunning(sid, true);
        api.monitorStart(sid).catch((e) => useStore.getState().setMonitorError(sid, String(e)));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionsKey]);

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const el = mainRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const startY = e.clientY;
    const startSplit = useStore.getState().split;
    const move = (ev: MouseEvent) => {
      setSplit(startSplit + ((ev.clientY - startY) / rect.height) * 100);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const startSideDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = useStore.getState().sidebarWidth;
    const move = (ev: MouseEvent) => setSidebarWidth(startW + ev.clientX - startX);
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing-h");
    };
    document.body.classList.add("resizing-h");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  return (
    <div className={`app ${isMax ? "app-max" : ""}`} style={{ "--sidebar-w": `${sidebarWidth}px` } as React.CSSProperties}>
      <TitleBar
        onOpenConfig={() => setCfgOpen(true)}
        onOpenSettings={() => setSetOpen(true)}
        onOpenCloud={() => setCloudOpen(true)}
      />
      <div className="body">
        {sessions.length > 0 && activeSession?.kind !== "rdp" && (
          <>
            <Sidebar />
            <div
              className="side-resizer"
              title="拖拽调整侧栏宽度，双击恢复默认"
              onMouseDown={startSideDrag}
              onDoubleClick={() => setSidebarWidth(256)}
            />
          </>
        )}
        <div className="main" ref={mainRef}>
          {sessions.length > 0 ? (
            activeSession?.kind === "rdp" ? (
              <RdpArea
                session={activeSession}
                overlayOpen={Boolean(dialog || cfgOpen || setOpen || cloudOpen || overlay)}
              />
            ) : (
              <>
                <div
                  className="split-view"
                  style={{ display: view === "terminal" ? "flex" : "none" }}
                >
                  <div className="term-region" style={{ height: `${split}%` }}>
                    <TerminalArea />
                  </div>
                  <div className="divider" onMouseDown={startDrag}>
                    <div className="divider-grip" />
                  </div>
                  <div className="files-region">
                    <FilePanel />
                  </div>
                </div>
                {view === "monitor" && <MonitorPanel />}
              </>
            )
          ) : (
            <div className="welcome">
              <img className="welcome-logo-img" src={logo} alt="Telnet" />
              <div className="welcome-title">Telnet</div>
              <div className="welcome-sub">简洁优雅的 SSH 终端、远程文件与 Windows 远程桌面管理</div>
              <div className="welcome-group">
                <div className="welcome-group-title">默认分组</div>
                {welcomeHosts.map((h) => (
                  <button key={h.id} className="welcome-host" onClick={() => connect(h.id)} title={`${h.username}@${h.host}:${h.port}`}>
                    <span className="dot" />
                    <span className="welcome-host-name">{h.name}</span>
                    {h.protocol === "rdp" && <span className="proto-tag">RDP</span>}
                    <span className="welcome-host-addr">{h.username}@{h.host}</span>
                    <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M6 3l5 5-5 5" /></svg>
                  </button>
                ))}
                {welcomeHosts.length === 0 && (
                  <div className="welcome-empty">还没有主机，点击下方按钮新建连接</div>
                )}
              </div>
              <button className="btn-primary" onClick={() => openDialog({ mode: "new", host: null })}>
                新建连接
              </button>
              <div className="welcome-tip">支持 SSH / Windows RDP · 凭据存入系统钥匙串并支持云端端到端加密同步</div>
            </div>
          )}
        </div>
      </div>
      <StatusBar />
      {dialog && <ConnectDialog />}
      {cfgOpen && <SshConfigEditor onClose={() => setCfgOpen(false)} />}
      {setOpen && <Settings onClose={() => setSetOpen(false)} />}
      {cloudOpen && <CloudModal onClose={() => setCloudOpen(false)} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}