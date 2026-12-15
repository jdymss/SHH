import { useState } from "react";
import { useStore } from "../store";
import { fmtSize, fmtSizeShort } from "../util";
import { Ring, Sparkline } from "./MonitorPanel";

function BarRow({ label, pct, sub, tone, detail }: { label: string; pct: number; sub: string; tone: "mem" | "swap" | "disk"; detail?: boolean }) {
  return (
    <div className="sp-bar-group" title={sub}>
      <div className="sp-bar-row">
        <span className="sp-label">{label}</span>
        <div className="side-bar">
          <div className={`side-bar-fill ${tone}`} style={{ width: `${Math.min(100, pct)}%` }} />
        </div>
        <span className={`side-mon-pct ${tone}`}>{pct.toFixed(0)}%</span>
      </div>
      {detail && <div className="sp-bar-sub">{sub}</div>}
    </div>
  );
}

function fmtUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}天 ${h}小时`;
  if (h > 0) return `${h}小时 ${m}分`;
  return `${m}分钟`;
}

function SideMonitorPanel() {
  const { sessions, activeId, hosts, monitor, monCollapsed, toggleMonCollapsed, setView } = useStore();
  const [tab, setTab] = useState<"mon" | "sys">("mon");
  const active = sessions.find((s) => s.id === activeId);
  const host = hosts.find((h) => h.id === active?.hostId);
  const m = active ? monitor[active.hostId] : undefined;
  if (!active?.connected) return null;
  const st = m?.stats;
  const memPct = st && st.mem_total ? (st.mem_used / st.mem_total) * 100 : 0;
  const swapPct = st && st.swap_total ? (st.swap_used / st.swap_total) * 100 : 0;
  const diskPct = st && st.disk_total ? (st.disk_used / st.disk_total) * 100 : 0;

  return (
    <div className="side-panel">
      <div className="side-panel-head">
        <button className={tab === "mon" ? "on" : ""} onClick={() => { setTab("mon"); if (monCollapsed) toggleMonCollapsed(); }}>
          监控
        </button>
        <button className={tab === "sys" ? "on" : ""} onClick={() => { setTab("sys"); if (monCollapsed) toggleMonCollapsed(); }}>
          系统信息
        </button>
        <div className="sp-head-icons">
          <button className="icon-btn sp-fold" title="打开完整监控页" onClick={() => setView("monitor")}>
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M9.5 2.5h4v4M13 3l-4.5 4.5M6.5 13.5h-4v-4M3 13l4.5-4.5" />
            </svg>
          </button>
          <button className="icon-btn sp-fold" title={monCollapsed ? "展开" : "收起"} onClick={toggleMonCollapsed}>
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
              {monCollapsed ? <path d="M3 10l5-5 5 5" /> : <path d="M3 6l5 5 5-5" />}
            </svg>
          </button>
        </div>
      </div>

      {!monCollapsed && (
        <div className="side-panel-body">
          {!st && <div className="side-panel-empty">采集中…</div>}

          {st && tab === "mon" && (
            <>
              <div className="sp-conn-ip" title={`当前连接地址${host ? ` · ${host.username}@${host.host}:${host.port}` : ""}`}>
                <span className="sp-ip-dot" />
                <span className="sp-ip-addr">{host?.host || st.ip || "—"}</span>
                {host && host.port !== 22 && <span className="sp-ip-port">:{host.port}</span>}
              </div>
              <div className="sp-cpu-ring">
                <Ring percent={st.cpu} />
                <div className="sp-cpu-trend">
                  <span className="sp-label">CPU</span>
                  <Sparkline data={m!.cpuHist} max={100} color="#0a84ff" id="sp-cpu" />
                </div>
              </div>
              <BarRow label="内存" pct={memPct} sub={`${fmtSize(st.mem_used)} / ${fmtSize(st.mem_total)}`} tone="mem" detail />
              {st.swap_total > 0 && (
                <BarRow label="交换" pct={swapPct} sub={`${fmtSize(st.swap_used)} / ${fmtSize(st.swap_total)}`} tone="swap" detail />
              )}
              <div className="sp-net">
                <div className="sp-net-vals">
                  <span className="net-tx">↑ {fmtSize(st.tx_rate)}/s</span>
                  <span className="net-rx">↓ {fmtSize(st.rx_rate)}/s</span>
                </div>
                <div className="spark-stack">
                  <Sparkline data={m!.txHist} color="#38b6d8" id="sp-tx" />
                  <Sparkline data={m!.rxHist} color="#0a84ff" id="sp-rx" />
                </div>
              </div>
              <BarRow label="磁盘" pct={diskPct} sub={`${fmtSize(st.disk_used)} / ${fmtSize(st.disk_total)}`} tone="disk" />
              <div className="sp-load">负载 {st.load1.toFixed(2)} / {st.load5.toFixed(2)} / {st.load15.toFixed(2)}</div>

              <div className="sp-procs">
                <div className="sp-proc-head"><span>进程（按 CPU · 前 5）</span><span>CPU</span><span>内存</span></div>
                {st.procs.length === 0 && <div className="side-panel-empty">服务器未提供进程数据</div>}
                {st.procs.slice(0, 5).map((p) => (
                  <div className="sp-proc-row" key={p.pid} title={`PID ${p.pid} · CPU ${p.cpu.toFixed(1)}% · 内存 ${p.mem.toFixed(1)}%`}>
                    <span className="sp-proc-name">{p.name}</span>
                    <span className={`sp-proc-num ${p.cpu >= 100 ? "hot" : p.cpu >= 30 ? "warm" : ""}`}>{p.cpu.toFixed(1)}%</span>
                    <span className="sp-proc-num">{p.mem.toFixed(1)}%</span>
                  </div>
                ))}
              </div>

              <div className="sp-dirs" title="根目录下顶层目录：文件夹自身大小与所在文件系统可用空间，每 30 秒扫描一次">
                <div className="sp-proc-head sp-dir-head"><span>目录空间</span><span>占用 / 可用</span></div>
                {st.dirs.length === 0 && <div className="side-panel-empty">目录扫描中…</div>}
                {st.dirs.map((d) => {
                  const pct = d.total ? (d.used / d.total) * 100 : 0;
                  return (
                    <div
                      className="sp-dir-row"
                      key={d.name}
                      title={`${d.name} 内容占用 ${fmtSize(d.used)}（du，不跨子挂载）· 所在文件系统可用 ${fmtSize(d.avail)} / 总量 ${fmtSize(d.total)}（df）`}
                    >
                      <div className="sp-dir-top">
                        <span className="sp-dir-name">{d.name}</span>
                        <span className="sp-dir-nums">
                          <span className="sp-dir-used">{fmtSizeShort(d.used)}</span>
                          <span className="sp-dir-avail">可用 {fmtSizeShort(d.avail)}</span>
                        </span>
                      </div>
                      <div className="side-bar">
                        <div className="side-bar-fill dir" style={{ width: `${Math.min(100, pct)}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {st && tab === "sys" && (
            <div className="sp-sys">
              <div className="sp-sys-row"><span>系统</span><b title={st.os}>{st.os || "—"}</b></div>
              <div className="sp-sys-row"><span>内核</span><b title={st.kernel}>{st.kernel || "—"}</b></div>
              <div className="sp-sys-row"><span>主机名</span><b title={st.hostname}>{st.hostname || "—"}</b></div>
              <div className="sp-sys-row"><span>IP</span><b>{st.ip || "—"}</b></div>
              <div className="sp-sys-row"><span>运行</span><b>{fmtUptime(st.uptime)}</b></div>
              <div className="sp-sys-row"><span>负载</span><b>{st.load1.toFixed(2)} / {st.load5.toFixed(2)} / {st.load15.toFixed(2)}</b></div>
              <div className="sp-sys-row"><span>内存</span><b>{fmtSize(st.mem_used)} / {fmtSize(st.mem_total)}</b></div>
              <div className="sp-sys-row"><span>交换</span><b>{st.swap_total ? `${fmtSize(st.swap_used)} / ${fmtSize(st.swap_total)}` : "未启用"}</b></div>
              <div className="sp-sys-row"><span>磁盘</span><b>{fmtSize(st.disk_used)} / {fmtSize(st.disk_total)}</b></div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function Sidebar() {
  const { sessions, activeId } = useStore();
  const active = sessions.find((s) => s.id === activeId);
  return (
    <aside className="sidebar">
      <SideMonitorPanel />
      {active && !active.connected && (
        <div className="side-disconnected">连接已断开<br />重连后恢复监控</div>
      )}
    </aside>
  );
}