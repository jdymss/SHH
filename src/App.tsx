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
import HostsView from "./components/HostsView";
import CloudModal from "./components/CloudModal";
import RdpArea from "./components/RdpArea";
import { useStore } from "./store";
import * as api from "./api";
import { b64ToBytes, terminals } from "./util";
import type {
  MonitorErrorPayload,
  MonitorStatsPayload,
  ProgressPayload,
  TermClosedPayload,
  TermDataPayload,
} from "./types";

export default function App() {
  const { sessions, activeId, dialog, toast, split, setSplit, loadHosts, loadCloudStatus, view, sidebarWidth, setSidebarWidth, overlay, pageTab } = useStore();
  const activeSession = sessions.find((s) => s.id === activeId) ?? null;
  const mainRef = useRef<HTMLDivElement>(null);
  const [cfgOpen, setCfgOpen] = useState(false);
  const [cloudOpen, setCloudOpen] = useState(false);
  const [isMax, setIsMax] = useState(false);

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
        onOpenCloud={() => setCloudOpen(true)}
      />
      <div className="body">
        {pageTab === "session" && sessions.length > 0 && activeSession?.kind !== "rdp" && (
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
          {pageTab === "hosts" ? (
            <HostsView />
          ) : pageTab === "setting" ? (
            <Settings />
          ) : sessions.length > 0 ? (
            activeSession?.kind === "rdp" ? (
              <RdpArea
                session={activeSession}
                overlayOpen={Boolean(dialog || cfgOpen || cloudOpen || overlay || pageTab !== "session")}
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
            <HostsView />
          )}
        </div>
      </div>
      <StatusBar />
      {dialog && <ConnectDialog />}
      {cfgOpen && <SshConfigEditor onClose={() => setCfgOpen(false)} />}
      {cloudOpen && <CloudModal onClose={() => setCloudOpen(false)} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}