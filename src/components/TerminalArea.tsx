import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { useStore } from "../store";
import { getTermThemePreset } from "../theme";
import { terminals } from "../util";
import * as api from "../api";
import type { SessionInfo } from "../types";

function copySelection(term: Terminal) {
  const sel = term.getSelection();
  if (!sel) return;
  navigator.clipboard
    .writeText(sel)
    .catch(() => useStore.getState().showToast("复制失败：无法写入系统剪贴板"));
}

function pasteClipboard(term: Terminal) {
  navigator.clipboard
    .readText()
    .then((t) => {
      if (t) term.paste(t);
    })
    .catch(() => useStore.getState().showToast("粘贴失败：无法读取系统剪贴板"));
}

function matchDangerCommand(line: string, rulesRaw: string): string | null {
  const cmd = line.trim();
  if (!cmd) return null;
  const rules = rulesRaw
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter(Boolean);
  for (const rule of rules) {
    if (cmd === rule || cmd.startsWith(`${rule} `) || cmd.includes(rule)) {
      return rule;
    }
  }
  return null;
}

interface PendingDanger {
  sessionId: string;
  command: string;
  rule: string;
}

function TerminalView({
  session,
  active,
  onDangerPrompt,
}: {
  session: SessionInfo;
  active: boolean;
  onDangerPrompt: (p: PendingDanger) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const lineBufRef = useRef("");
  const { termSettings, hostThemes } = useStore();
  const resolvedThemeId = hostThemes[session.hostId] ?? termSettings.themeId;

  useEffect(() => {
    const el = ref.current!;
    const initSettings = useStore.getState().termSettings;
    const initThemeId = useStore.getState().hostThemes[session.hostId] ?? initSettings.themeId;
    const preset = getTermThemePreset(initThemeId);

    const term = new Terminal({
      fontFamily: "'Cascadia Code', 'JetBrains Mono', Consolas, 'Courier New', monospace",
      fontSize: initSettings.fontSize,
      lineHeight: 1.25,
      cursorBlink: initSettings.cursorBlink,
      cursorStyle: initSettings.cursorStyle,
      scrollback: 8000,
      theme: preset.xterm,
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    terminals.set(session.id, { term, fit });
    requestAnimationFrame(() => {
      try {
        fit.fit();
      } catch {
        /* 容器未就绪 */
      }
    });

    term.onSelectionChange(() => {
      if (useStore.getState().termSettings.copyOnSelect && term.hasSelection()) {
        copySelection(term);
      }
    });

    term.onData((d) => {
      // 跟踪当前行输入用于危险命令提示
      if (d === "\r" || d === "\n") {
        lineBufRef.current = "";
      } else if (d === "\u007f" || d === "\b") {
        lineBufRef.current = lineBufRef.current.slice(0, -1);
      } else if (d === "\u0003" || d === "\u0015" || d.startsWith("\x1b")) {
        lineBufRef.current = "";
      } else if (!/[\x00-\x1f]/.test(d)) {
        lineBufRef.current += d;
      }
      api.termWrite(session.id, d).catch(() => {});
    });

    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      const key = e.key.toLowerCase();
      const isMac = /Macintosh|Mac OS X/.test(navigator.userAgent);
      const ctrl = (e.ctrlKey || (isMac && e.metaKey)) && !e.altKey;
      const settings = useStore.getState().termSettings;

      const handle = (fn: () => void) => {
        e.preventDefault();
        fn();
        return false;
      };

      // 危险命令回车拦截确认
      if (e.key === "Enter" && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
        const matched = matchDangerCommand(lineBufRef.current, settings.dangerCommands);
        if (matched) {
          e.preventDefault();
          onDangerPrompt({
            sessionId: session.id,
            command: lineBufRef.current.trim(),
            rule: matched,
          });
          return false;
        }
      }

      if (ctrl && e.shiftKey && key === "c") return handle(() => copySelection(term));
      if (ctrl && e.shiftKey && key === "v") return handle(() => pasteClipboard(term));
      if (ctrl && !e.shiftKey && key === "c") {
        if (isMac && e.metaKey) return handle(() => copySelection(term));
        if (term.hasSelection()) return handle(() => copySelection(term));
        return true;
      }
      if (ctrl && !e.shiftKey && key === "v") return handle(() => pasteClipboard(term));
      if (e.shiftKey && e.key === "Insert") return handle(() => pasteClipboard(term));
      if (settings.optionInsertPaste && e.altKey && e.key === "Insert") {
        return handle(() => pasteClipboard(term));
      }
      if (ctrl && e.key === "Insert") return handle(() => copySelection(term));
      return true;
    });

    let resizeTimer: number | undefined;
    term.onResize(({ cols, rows }) => {
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        api.termResize(session.id, cols, rows).catch(() => {});
      }, 150);
    });

    const ro = new ResizeObserver(() => {
      if (el.offsetParent !== null) {
        try {
          fit.fit();
        } catch {
          /* ignore */
        }
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      if (resizeTimer) window.clearTimeout(resizeTimer);
      terminals.delete(session.id);
      term.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  // 响应字号、光标、主题等设置变更
  useEffect(() => {
    const r = terminals.get(session.id);
    if (!r) return;
    const preset = getTermThemePreset(resolvedThemeId);
    r.term.options.fontSize = termSettings.fontSize;
    r.term.options.cursorBlink = termSettings.cursorBlink;
    r.term.options.cursorStyle = termSettings.cursorStyle;
    r.term.options.theme = preset.xterm;
    requestAnimationFrame(() => {
      try {
        r.fit.fit();
      } catch {
        /* ignore */
      }
    });
  }, [
    session.id,
    resolvedThemeId,
    termSettings.fontSize,
    termSettings.cursorBlink,
    termSettings.cursorStyle,
  ]);

  useEffect(() => {
    if (active) {
      requestAnimationFrame(() => {
        const r = terminals.get(session.id);
        if (r) {
          try {
            r.fit.fit();
          } catch {
            /* ignore */
          }
          r.term.focus();
        }
      });
    }
  }, [active, session.id]);

  return (
    <div
      ref={ref}
      className="term-host"
      style={{ display: active ? "block" : "none" }}
      onWheel={(e) => {
        if (!useStore.getState().termSettings.mouseWheelSignal) return;
        const r = terminals.get(session.id);
        if (!r) return;
        // 仅在备用屏幕或需要滚轮信号时将滚轮转换为上下方向键信号
        if (r.term.buffer.active.type === "alternate") {
          e.preventDefault();
          const seq = e.deltaY < 0 ? "\x1b[A" : "\x1b[B";
          api.termWrite(session.id, seq).catch(() => {});
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (!useStore.getState().termSettings.rightClickPaste) return;
        const r = terminals.get(session.id);
        if (r) pasteClipboard(r.term);
      }}
    />
  );
}

export default function TerminalArea() {
  const { sessions, activeId, closeSession, connect } = useStore();
  const active = sessions.find((s) => s.id === activeId) ?? null;
  const [danger, setDanger] = useState<PendingDanger | null>(null);

  const confirmDanger = () => {
    if (!danger) return;
    api.termWrite(danger.sessionId, "\r").catch(() => {});
    setDanger(null);
    terminals.get(danger.sessionId)?.term.focus();
  };

  const cancelDanger = () => {
    if (!danger) return;
    setDanger(null);
    terminals.get(danger.sessionId)?.term.focus();
  };

  return (
    <div className="terminal-card">
      {active && !active.connected && (
        <div className="term-banner">
          <span>连接已断开</span>
          <button className="btn-mini" onClick={() => connect(active.hostId)}>
            重新连接
          </button>
          <button className="btn-mini" onClick={() => closeSession(active.id)}>
            关闭标签
          </button>
        </div>
      )}

      <div className="term-body">
        {sessions.map((s) => (
          <TerminalView
            key={s.id}
            session={s}
            active={s.id === activeId}
            onDangerPrompt={setDanger}
          />
        ))}
      </div>

      {danger && (
        <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && cancelDanger()}>
          <div className="modal danger-confirm-modal">
            <div className="modal-title">危险命令警告</div>
            <div className="danger-confirm-desc">
              检测到当前输入命中危险命令规则（<code>{danger.rule}</code>）：
            </div>
            <pre className="danger-confirm-cmd">{danger.command}</pre>
            <div className="modal-btns">
              <button className="btn-mini" onClick={cancelDanger}>
                取消执行
              </button>
              <button className="btn-mini danger" onClick={confirmDanger}>
                确定执行
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
