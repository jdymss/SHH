import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useStore } from "../store";
import * as api from "../api";
import { fmtSize, sessionTitle } from "../util";

const win = getCurrentWindow();
const TX_W = 320;
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

export default function TitleBar({
  onOpenConfig,
  onOpenCloud,
}: {
  onOpenConfig: () => void;
  onOpenCloud: () => void;
}) {
  const {
    sessions,
    activeId,
    setActive,
    closeSession,
    openDialog,
    hosts,
    connect,
    transfers,
    clearTransfers,
    cloud,
    setOverlay,
    pageTab,
    setPageTab,
    settingOpen,
    openSettingTab,
    closeSettingTab,
    alwaysOnTop,
    setAlwaysOnTop,
    searchOpen,
    setSearchOpen,
    hostSearch,
    setHostSearch,
    showToast,
  } = useStore();

  const [winFocused, setWinFocused] = useState(true);
  const [addOpen, setAddOpen] = useState(false);
  const [addPos, setAddPos] = useState({ top: 0, left: 0 });
  const [txOpen, setTxOpen] = useState(false);
  const [txPos, setTxPos] = useState({ top: 0, left: 0 });
  const [moreOpen, setMoreOpen] = useState(false);
  const [morePos, setMorePos] = useState({ top: 0, left: 0 });

  const addRef = useRef<HTMLDivElement>(null);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const txPanelRef = useRef<HTMLDivElement>(null);
  const moreBtnRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);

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
    setMoreOpen(false);
    setAddOpen(true);
  };

  const toggleMore = () => {
    if (moreOpen) {
      setMoreOpen(false);
      return;
    }
    const r = moreBtnRef.current?.getBoundingClientRect();
    if (r) {
      setMorePos({
        top: r.bottom + 5,
        left: Math.max(8, r.right - 200),
      });
    }
    setAddOpen(false);
    setTxOpen(false);
    setMoreOpen(true);
  };

  const openTxPanel = () => {
    const r = moreBtnRef.current?.getBoundingClientRect();
    if (r) {
      setTxPos({
        top: r.bottom + 5,
        left: Math.max(8, r.right - TX_W),
      });
    }
    setMoreOpen(false);
    setAddOpen(false);
    setTxOpen(true);
  };

  const togglePin = async () => {
    const next = !alwaysOnTop;
    try {
      await win.setAlwaysOnTop(next);
      setAlwaysOnTop(next);
      showToast(next ? "已开启窗口置顶" : "已取消窗口置顶");
    } catch (e) {
      showToast(String(e));
    }
  };

  const toggleSearch = () => {
    if (!searchOpen) {
      setPageTab("hosts");
      setSearchOpen(true);
    } else {
      setSearchOpen(false);
    }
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
    setOverlay(addOpen || txOpen || moreOpen);
  }, [addOpen, txOpen, moreOpen, setOverlay]);

  useEffect(() => {
    if (!addOpen && !txOpen && !moreOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (
        addRef.current?.contains(t) ||
        addMenuRef.current?.contains(t) ||
        txPanelRef.current?.contains(t) ||
        moreBtnRef.current?.contains(t) ||
        moreMenuRef.current?.contains(t)
      )
        return;
      setAddOpen(false);
      setTxOpen(false);
      setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAddOpen(false);
        setTxOpen(false);
        setMoreOpen(false);
      }
    };
    const onResize = () => {
      setAddOpen(false);
      setTxOpen(false);
      setMoreOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [addOpen, txOpen, moreOpen]);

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

      <div className="tb-tabs">
        <div
          className={`tb-tab ${pageTab === "hosts" ? "active" : ""}`}
          title="服务器列表"
          onClick={() => setPageTab("hosts")}
        >
          <span className="dot on" />
          <span className="tb-tab-name">hosts</span>
        </div>

        {sessions.map((s) => (
          <div
            key={s.id}
            className={`tb-tab ${pageTab === "session" && s.id === activeId ? "active" : ""}`}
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

        {settingOpen && (
          <div
            className={`tb-tab ${pageTab === "setting" ? "active" : ""}`}
            title="设置"
            onClick={() => setPageTab("setting")}
          >
            <span className="dot" />
            <span className="tb-tab-name">Setting</span>
            <button
              className="tb-tab-close"
              title="关闭设置"
              onClick={(e) => {
                e.stopPropagation();
                closeSettingTab();
              }}
            >
              ×
            </button>
          </div>
        )}

        <div className="tb-tab-add-wrap" ref={addRef}>
          <button className="tb-tab-add" title="新建连接 / 快速打开" onClick={toggleAdd}>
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

      {searchOpen && (
        <div className="tb-search-box">
          <input
            autoFocus
            value={hostSearch}
            placeholder="搜索主机名 / IP / 账号…"
            onChange={(e) => {
              setHostSearch(e.target.value);
              if (pageTab !== "hosts") setPageTab("hosts");
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setSearchOpen(false);
            }}
          />
          <button className="tb-search-clear" title="关闭搜索" onClick={() => setSearchOpen(false)}>
            ×
          </button>
        </div>
      )}

      <div className="tb-switch">
        <button
          className={`tb-switch-btn ${alwaysOnTop ? "on" : ""}`}
          title={alwaysOnTop ? "取消窗口置顶" : "窗口置顶"}
          onClick={togglePin}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
            <path d="M9.5 2.5l4 4-1.5 1.5-1-.3-2.3 2.3.5 2.2-1.2 1.2-2.2-2.2L3 14l2.8-2.8-2.2-2.2 1.2-1.2 2.2.5L9.3 6 9 5l.5-2.5Z" strokeLinejoin="round" />
          </svg>
        </button>
      </div>

      <div className="tb-switch">
        <button
          className={`tb-switch-btn ${searchOpen ? "on" : ""}`}
          title="搜索服务器"
          onClick={toggleSearch}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5L14 14" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      <div className="tb-switch" ref={moreBtnRef}>
        <button className="tb-switch-btn" title="更多功能" onClick={toggleMore}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
            <circle cx="8" cy="3.2" r="1.2" />
            <circle cx="8" cy="8" r="1.2" />
            <circle cx="8" cy="12.8" r="1.2" />
          </svg>
          {txActive > 0 && <span className="tb-badge">{txActive}</span>}
        </button>
      </div>

      {moreOpen &&
        createPortal(
          <div className="tb-menu tb-more-menu" ref={moreMenuRef} style={{ top: morePos.top, left: morePos.left, width: 200 }}>
            <div
              className="tb-menu-item"
              onClick={() => {
                openSettingTab();
                setMoreOpen(false);
              }}
            >
              <span>设置 (Setting)</span>
            </div>
            <div
              className="tb-menu-item"
              onClick={() => {
                onOpenCloud();
                setMoreOpen(false);
              }}
            >
              <span>云端同步</span>
              <span className="tb-menu-addr">{cloud?.logged_in ? cloud.username : "未登录"}</span>
            </div>
            <div
              className="tb-menu-item"
              onClick={() => {
                onOpenConfig();
                setMoreOpen(false);
              }}
            >
              <span>本机 SSH Config</span>
            </div>
            <div className="tb-menu-item" onClick={openTxPanel}>
              <span>传输记录</span>
              {txActive > 0 && <span className="tb-menu-addr">{txActive} 进行中</span>}
            </div>
          </div>,
          document.body
        )}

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
