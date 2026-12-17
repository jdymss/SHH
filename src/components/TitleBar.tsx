import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useStore } from "../store";
import * as api from "../api";
import { fmtSize, sessionTitle } from "../util";
import logo from "../assets/logo.png";

const win = getCurrentWindow();
const TX_W = 320;
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

export default function TitleBar({
  onOpenConfig,
  onOpenSettings,
  onOpenCloud,
}: {
  onOpenConfig: () => void;
  onOpenSettings: () => void;
  onOpenCloud: () => void;
}) {
  const { sessions, activeId, setActive, closeSession, openDialog, hosts, connect, transfers, clearTransfers, cloud, setOverlay } = useStore();
  const [winFocused, setWinFocused] = useState(true);
  const [addOpen, setAddOpen] = useState(false);
  const [addPos, setAddPos] = useState({ top: 0, left: 0 });
  const [txOpen, setTxOpen] = useState(false);
  const [txPos, setTxPos] = useState({ top: 0, left: 0 });
  const addRef = useRef<HTMLDivElement>(null);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const txBtnRef = useRef<HTMLDivElement>(null);
  const txPanelRef = useRef<HTMLDivElement>(null);
  const active = sessions.find((s) => s.id === activeId) ?? null;
  const txActive = transfers.filter((t) => !t.done).length;
  const txDone = transfers.some((t) => t.done);

  const toggleAdd = () => {
    if (addOpen) {
      setAddOpen(false);
      return;
    }
    const r = addRef.current?.getBoundingClientRect();
    if (r) {
      setAddPos({
        top: r.bottom + 5,
        left: Math.max(8, Math.min(r.left, window.innerWidth - 280)),
      });
    }
    setTxOpen(false);
    setAddOpen(true);
  };

  const toggleTx = () => {
    if (txOpen) {
      setTxOpen(false);
      return;
    }
    const r = txBtnRef.current?.getBoundingClientRect();
    if (r) {
      setTxPos({
        top: r.bottom + 5,
        left: Math.max(8, r.right - TX_W),
      });
    }
    setAddOpen(false);
    setTxOpen(true);
  };

  useEffect(() => {
    const onFocus = () => setWinFocused(true);
    const onBlur = () => setWinFocused(false);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  useEffect(() => {
    setOverlay(addOpen || txOpen);
  }, [addOpen, txOpen, setOverlay]);

  useEffect(() => {
    if (!addOpen && !txOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (
        addRef.current?.contains(t) ||
        addMenuRef.current?.contains(t) ||
        txBtnRef.current?.contains(t) ||
        txPanelRef.current?.contains(t)
      )
        return;
      setAddOpen(false);
      setTxOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAddOpen(false);
        setTxOpen(false);
      }
    };
    const onResize = () => {
      setAddOpen(false);
      setTxOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [addOpen, txOpen]);

  return (
    <div className={`titlebar ${winFocused ? "" : "tb-blurred"}`} data-tauri-drag-region>
      {isMac ? (
        <div className="tb-traffic-spacer" data-tauri-drag-region />
      ) : (
        <div className="tb-traffic" aria-label="窗口控制">
          <button className="tl tl-close" title="关闭" onClick={() => win.close()}>
            <svg width="7" height="7" viewBox="0 0 8 8"><path d="M1.5 1.5L6.5 6.5M6.5 1.5L1.5 6.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
          </button>
          <button className="tl tl-min" title="最小化" onClick={() => win.minimize()}>
            <svg width="7" height="7" viewBox="0 0 8 8"><path d="M1.2 4H6.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
          </button>
          <button className="tl tl-max" title="最大化" onClick={() => win.toggleMaximize()}>
            <svg width="7" height="7" viewBox="0 0 8 8"><path d="M1.5 4H6.5M4 1.5V6.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" /></svg>
          </button>
        </div>
      )}
      <div className="tb-brand" data-tauri-drag-region>
        <img className="app-logo-img" src={logo} alt="" />
        <span className="app-name">Telnet</span>
      </div>

      <div className="tb-tabs">
        {sessions.length === 0 && <span className="tb-tabs-empty">未连接</span>}
        {sessions.map((s) => (
          <div
            key={s.id}
            className={`tb-tab ${s.id === activeId ? "active" : ""}`}
            title={sessionTitle(sessions, s)}
            onClick={() => setActive(s.id)}
          >
            <span className={`dot ${s.connected ? "on" : ""}`} />
            <span className="tb-tab-name">{sessionTitle(sessions, s)}</span>
            <button
              className="tb-tab-close"
              title="关闭终端"
              onClick={(e) => {
                e.stopPropagation();
                closeSession(s.id);
              }}
            >
              ×
            </button>
          </div>
        ))}
        <div className="tb-tab-add-wrap" ref={addRef}>
          <button className="tb-tab-add" title="新建终端" onClick={toggleAdd}>
            +
          </button>
        </div>
      </div>

      {addOpen &&
        createPortal(
          <div className="tb-menu" ref={addMenuRef} style={{ top: addPos.top, left: addPos.left, width: 270 }}>
            <div
              className="tb-menu-item tb-menu-add"
              onClick={() => {
                openDialog({ mode: "new", host: null });
                setAddOpen(false);
              }}
            >
              <span className="plus">+</span> 新建连接…
            </div>
            {hosts.length > 0 && <div className="tb-menu-sep" />}
            {hosts.map((h) => (
              <div
                key={h.id}
                className="tb-menu-item"
                title={`${h.username}@${h.host}${h.port > 0 ? `:${h.port}` : ""}`}
                onClick={() => {
                  connect(h.id);
                  setAddOpen(false);
                }}
              >
                <span className={`dot ${sessions.some((s) => s.hostId === h.id && s.connected) ? "on" : ""}`} />
                <span className="tb-menu-name">{h.name}</span>
                {h.protocol === "rdp" && <span className="proto-tag">RDP</span>}
                <span className="tb-menu-addr">{h.host}</span>
              </div>
            ))}
            {active && active.kind !== "rdp" && (
              <>
                <div className="tb-menu-sep" />
                <div
                  className="tb-menu-item tb-menu-add"
                  onClick={() => {
                    connect(active.hostId, undefined, false);
                    setAddOpen(false);
                  }}
                >
                  <span className="plus">+</span> 当前主机新终端（{active.title}）
                </div>
              </>
            )}
          </div>,
          document.body
        )}

      <div className="tb-fill" data-tauri-drag-region />

      <div className="tb-switch">
        <button
          className={`tb-switch-btn tb-cloud-btn ${cloud?.logged_in ? "on" : ""}`}
          title={cloud?.logged_in ? `云端已登录：${cloud.username}` : "云端账号与资料同步"}
          onClick={onOpenCloud}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
            <path d="M4.5 12.5h7.2a2.8 2.8 0 0 0 .4-5.57A4.2 4.2 0 0 0 4.1 6 2.9 2.9 0 0 0 4.5 12.5Z" />
          </svg>
          {cloud?.logged_in && <span className="tb-cloud-name">{cloud.username}</span>}
        </button>
      </div>

      <div className="tb-switch">
        <button className="tb-switch-btn" title="设置" onClick={onOpenSettings}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
            <path d="M2 4.5h6.4M12.6 4.5H14M2 11.5h2.4M8.6 11.5H14" />
            <circle cx="10.5" cy="4.5" r="1.7" />
            <circle cx="6.5" cy="11.5" r="1.7" />
          </svg>
        </button>
      </div>

      <div className="tb-switch">
        <button className="tb-switch-btn" title="编辑本机 SSH Config" onClick={onOpenConfig}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
            <path d="M4 1.5h5.5L12.5 4.5v10h-8.5z" />
            <path d="M9.5 1.5v3h3" />
            <path d="M6.2 8l-1.6 1.5L6.2 11M9.8 8l1.6 1.5L9.8 11" />
          </svg>
        </button>
      </div>

      <div className="tb-switch" ref={txBtnRef}>
        <button className="tb-switch-btn tb-tx-btn" title="传输记录" onClick={toggleTx}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
            <path d="M5 13V3M2 6l3-3 3 3" />
            <path d="M11 3v10M8 10l3 3 3-3" />
          </svg>
          {txActive > 0 && <span className="tb-badge">{txActive}</span>}
        </button>
      </div>

      {txOpen &&
        createPortal(
          <div className="tx-menu" ref={txPanelRef} style={{ top: txPos.top, left: txPos.left, width: TX_W }}>
            <div className="tx-head">
              <span>传输记录</span>
              {txDone && (
                <button className="btn-mini" onClick={clearTransfers}>清除已完成</button>
              )}
            </div>
            <div className="tx-list">
              {transfers.length === 0 && <div className="tx-empty">暂无传输任务</div>}
              {[...transfers].reverse().map((t) => {
                const pct = t.total ? Math.min(100, (t.transferred / t.total) * 100) : 0;
                return (
                  <div className="tx-item" key={t.taskId}>
                    <span className={`tx-kind ${t.kind}`}>
                      {t.kind === "upload" ? "↑" : "↓"}
                    </span>
                    <div className="tx-body">
                      <div className="tx-name" title={t.name}>{t.name}</div>
                      {!t.done && (
                        <div className="tx-bar">
                          <div className="tx-bar-fill" style={{ width: t.total ? `${pct}%` : "30%" }} />
                        </div>
                      )}
                      <div className="tx-meta">
                        <span>
                          {fmtSize(t.transferred)}{t.total ? ` / ${fmtSize(t.total)}` : ""}
                        </span>
                        {t.done ? (
                          t.error ? (
                            t.error.includes("取消") ? (
                              <span className="tx-cancelled">已取消</span>
                            ) : (
                              <span className="tx-err" title={t.error}>失败</span>
                            )
                          ) : (
                            <span className="tx-ok">已完成</span>
                          )
                        ) : (
                          <span className="tx-pct">
                            {t.speed > 0 && <span className="tx-speed">{fmtSize(t.speed)}/s · </span>}
                            {t.total ? `${pct.toFixed(0)}%` : "进行中"}
                          </span>
                        )}
                      </div>
                    </div>
                    {!t.done && (
                      <button
                        className="icon-btn tx-cancel"
                        title="取消传输"
                        onClick={() => api.transferCancel(t.taskId).catch(() => {})}
                      >
                        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M3 3l10 10M13 3L3 13" /></svg>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}