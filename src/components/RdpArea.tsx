import { useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import * as api from "../api";
import { useStore } from "../store";
import { b64ToBytes } from "../util";
import type { RdpClosedPayload, RdpFramePayload, RdpInputEvent, SessionInfo } from "../types";

// 常用功能键与修饰键 Scancode 映射（用于 Ctrl/Alt/Shift/Enter/方向键等）
const SCANCODES: Record<string, [number, boolean]> = {
  Escape: [0x01, false],
  Backspace: [0x0e, false],
  Tab: [0x0f, false],
  Enter: [0x1c, false],
  ControlLeft: [0x1d, false],
  ControlRight: [0x1d, true],
  ShiftLeft: [0x2a, false],
  ShiftRight: [0x36, false],
  AltLeft: [0x38, false],
  AltRight: [0x38, true],
  Space: [0x39, false],
  CapsLock: [0x3a, false],
  F1: [0x3b, false],
  F2: [0x3c, false],
  F3: [0x3d, false],
  F4: [0x3e, false],
  F5: [0x3f, false],
  F6: [0x40, false],
  F7: [0x41, false],
  F8: [0x42, false],
  F9: [0x43, false],
  F10: [0x44, false],
  F11: [0x57, false],
  F12: [0x58, false],
  Home: [0x47, true],
  ArrowUp: [0x48, true],
  PageUp: [0x49, true],
  ArrowLeft: [0x4b, true],
  ArrowRight: [0x4d, true],
  End: [0x4f, true],
  ArrowDown: [0x50, true],
  PageDown: [0x51, true],
  Insert: [0x52, true],
  Delete: [0x53, true],
  MetaLeft: [0x5b, true],
  MetaRight: [0x5c, true],
};

// RDP PointerFlags 位掩码
const PTR_MOVE = 0x0800;
const PTR_DOWN = 0x8000;
const PTR_BUTTON1 = 0x1000;
const PTR_BUTTON2 = 0x2000;
const PTR_BUTTON3 = 0x4000;

function buttonFlag(btn: number): number {
  if (btn === 0) return PTR_BUTTON1;
  if (btn === 2) return PTR_BUTTON2;
  if (btn === 1) return PTR_BUTTON3;
  return 0;
}

export default function RdpArea({ session, overlayOpen }: { session: SessionInfo; overlayOpen: boolean }) {
  const { closeSession, markClosed, showToast } = useStore();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: session.desktopW || 1440, h: session.desktopH || 900 });
  const [fitMode, setFitMode] = useState<"fit" | "native">("fit");
  const [closedMsg, setClosedMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!session.nativeWin) return;
    const el = stageRef.current;
    if (!el) return;

    let resizeTimer: number | undefined;
    let lastW = 0;
    let lastH = 0;

    const syncBounds = () => {
      const r = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const x = Math.round(r.left * dpr);
      const y = Math.round(r.top * dpr);
      const w = Math.max(100, Math.round(r.width * dpr));
      const h = Math.max(100, Math.round(r.height * dpr));
      api.rdpNativeBounds(session.id, x, y, w, h, !overlayOpen).catch(() => {});

      if (!overlayOpen && (w !== lastW || h !== lastH)) {
        lastW = w;
        lastH = h;
        setSize({ w, h });
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
          api.rdpNativeResize(session.id, w, h).catch(() => {});
        }, 300);
      }
    };

    syncBounds();
    const ro = new ResizeObserver(syncBounds);
    ro.observe(el);
    window.addEventListener("resize", syncBounds);

    const win = getCurrentWindow();
    let disposed = false;
    const unWin: UnlistenFn[] = [];
    win.onMoved(syncBounds).then((f) => (disposed ? f() : unWin.push(f)));
    win.onResized(syncBounds).then((f) => (disposed ? f() : unWin.push(f)));

    return () => {
      disposed = true;
      window.clearTimeout(resizeTimer);
      ro.disconnect();
      window.removeEventListener("resize", syncBounds);
      unWin.forEach((f) => f());
      api.rdpNativeBounds(session.id, 0, 0, 100, 100, false).catch(() => {});
    };
  }, [session.id, session.nativeWin, overlayOpen]);

  useEffect(() => {
    if (session.nativeWin) return;
    const un: UnlistenFn[] = [];
    let disposed = false;

    listen<RdpFramePayload>("rdp:frame", (e) => {
      const p = e.payload;
      if (p.session_id !== session.id) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (canvas.width !== p.desktop_w || canvas.height !== p.desktop_h) {
        canvas.width = p.desktop_w;
        canvas.height = p.desktop_h;
        setSize({ w: p.desktop_w, h: p.desktop_h });
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const bytes = b64ToBytes(p.data);
      if (bytes.length !== p.w * p.h * 4) return;
      const img = new ImageData(new Uint8ClampedArray(bytes), p.w, p.h);
      ctx.putImageData(img, p.x, p.y);
    }).then((f) => {
      if (disposed) f();
      else un.push(f);
    });

    listen<RdpClosedPayload>("rdp:closed", (e) => {
      if (e.payload.session_id !== session.id) return;
      setClosedMsg(e.payload.reason || "远程桌面已断开");
      markClosed(session.id);
    }).then((f) => {
      if (disposed) f();
      else un.push(f);
    });

    return () => {
      disposed = true;
      un.forEach((f) => f());
    };
  }, [session.id, session.nativeWin, markClosed]);

  const sendInput = (events: RdpInputEvent[]) => {
    if (!session.connected) return;
    api.rdpInput(session.id, events).catch(() => {});
  };

  const toRemoteCoords = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const rx = rect.width > 0 ? ((e.clientX - rect.left) / rect.width) * canvas.width : 0;
    const ry = rect.height > 0 ? ((e.clientY - rect.top) / rect.height) * canvas.height : 0;
    return {
      x: Math.max(0, Math.min(canvas.width - 1, Math.round(rx))),
      y: Math.max(0, Math.min(canvas.height - 1, Math.round(ry))),
    };
  };

  const handleKey = (e: React.KeyboardEvent<HTMLCanvasElement>, down: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    const mapped = SCANCODES[e.code];
    if (mapped) {
      sendInput([{ kind: "key", scancode: mapped[0], down, extended: mapped[1] }]);
      return;
    }
    if (e.key.length === 1) {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        // 组合键回退为字母 scancode（如 Ctrl+C / Ctrl+V）
        const code = e.code.startsWith("Key") ? e.code.charCodeAt(3) : 0;
        const asciiMap: Record<number, number> = {
          65: 0x1e, 66: 0x30, 67: 0x2e, 68: 0x20, 69: 0x12, 70: 0x21, 71: 0x22,
          72: 0x23, 73: 0x17, 74: 0x24, 75: 0x25, 76: 0x26, 77: 0x32, 78: 0x31,
          79: 0x18, 80: 0x19, 81: 0x10, 82: 0x13, 83: 0x1f, 84: 0x14, 85: 0x16,
          86: 0x2f, 87: 0x11, 88: 0x2d, 89: 0x15, 90: 0x2c,
        };
        const sc = asciiMap[code];
        if (sc) sendInput([{ kind: "key", scancode: sc, down, extended: false }]);
      } else {
        sendInput([{ kind: "unicode", code: e.key.charCodeAt(0), down }]);
      }
    }
  };

  const sendCtrlAltDel = () => {
    sendInput([
      { kind: "key", scancode: 0x1d, down: true, extended: false },
      { kind: "key", scancode: 0x38, down: true, extended: false },
      { kind: "key", scancode: 0x53, down: true, extended: true },
      { kind: "key", scancode: 0x53, down: false, extended: true },
      { kind: "key", scancode: 0x38, down: false, extended: false },
      { kind: "key", scancode: 0x1d, down: false, extended: false },
    ]);
  };

  const openExternal = async () => {
    try {
      const msg = await api.launchRdp(session.hostId);
      showToast(msg);
    } catch (e) {
      showToast(String(e));
    }
  };

  return (
    <div className="rdp-wrap">
      <div className="rdp-bar">
        <span className="rdp-title">
          <span className={`dot ${session.connected ? "on" : ""}`} />
          {session.title} · {size.w}×{size.h}
        </span>
        <div className="rdp-actions">
          {!session.nativeWin && (
            <>
              <button
                className="btn-mini"
                onClick={() => setFitMode((m) => (m === "fit" ? "native" : "fit"))}
                title="切换自适应窗口或 1:1 原画尺寸"
              >
                {fitMode === "fit" ? "当前：自适应" : "当前：1:1 原画"}
              </button>
              <button className="btn-mini" onClick={sendCtrlAltDel} disabled={!session.connected}>
                Ctrl+Alt+Del
              </button>
            </>
          )}
          <button className="btn-mini" onClick={openExternal} title="改用独立系统窗口打开">
            独立窗口打开
          </button>
          <button className="btn-mini danger" onClick={() => closeSession(session.id)}>
            断开
          </button>
        </div>
      </div>

      <div ref={stageRef} className={`rdp-stage ${fitMode}`}>
        {session.nativeWin ? (
          <div className="rdp-native-hint">
            {overlayOpen ? "弹窗操作中，已暂时隐藏远程桌面画面" : "原生远程桌面运行中…"}
          </div>
        ) : (
          <canvas
          ref={canvasRef}
          width={size.w}
          height={size.h}
          tabIndex={0}
          className="rdp-canvas"
          onMouseMove={(e) => {
            const { x, y } = toRemoteCoords(e);
            sendInput([{ kind: "mouse", x, y, flags: PTR_MOVE, wheel: 0 }]);
          }}
          onMouseDown={(e) => {
            e.currentTarget.focus();
            const f = buttonFlag(e.button);
            if (!f) return;
            const { x, y } = toRemoteCoords(e);
            sendInput([{ kind: "mouse", x, y, flags: PTR_DOWN | f, wheel: 0 }]);
          }}
          onMouseUp={(e) => {
            const f = buttonFlag(e.button);
            if (!f) return;
            const { x, y } = toRemoteCoords(e);
            sendInput([{ kind: "mouse", x, y, flags: f, wheel: 0 }]);
          }}
          onWheel={(e) => {
            const { x, y } = toRemoteCoords(e);
            const delta = e.deltaY < 0 ? 120 : -120;
            sendInput([{ kind: "mouse", x, y, flags: 0, wheel: delta }]);
          }}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e) => handleKey(e, true)}
          onKeyUp={(e) => handleKey(e, false)}
        />
        )}
        {closedMsg && <div className="rdp-closed-mask">{closedMsg}</div>}
      </div>
    </div>
  );
}
