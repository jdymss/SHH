import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useStore } from "../store";
import * as api from "../api";
import { getThemePref, setThemePref, TERM_THEMES, type ThemePref } from "../theme";
import { cmpVer } from "../util";
import logo from "../assets/logo.png";
import type { CursorStyle } from "../types";

type NavKey = "theme" | "other" | "danger" | "about";

interface UpdState {
  kind: "idle" | "checking" | "latest" | "newer" | "found" | "downloading" | "ready" | "error";
  tag?: string;
  url?: string;
  setup?: string;
  msg?: string;
  got?: number;
  total?: number;
  path?: string;
}

const FONT_SIZES = [10, 11, 12, 13, 14, 15, 16, 18, 20, 22];

export default function Settings() {
  const { termSettings, updateTermSettings, showToast } = useStore();
  const [nav, setNav] = useState<NavKey>("theme");
  const [pref, setPref] = useState<ThemePref>(getThemePref());
  const [ver, setVer] = useState("");
  const [upd, setUpd] = useState<UpdState>({ kind: "idle" });
  const [updDir, setUpdDir] = useState(() => localStorage.getItem("linuxssh.updDir") || "");
  const [instDir, setInstDir] = useState(() => localStorage.getItem("linuxssh.instDir") || "");

  useEffect(() => {
    getVersion().then(setVer).catch(() => setVer(""));
  }, []);

  const pickDir = async (key: "linuxssh.updDir" | "linuxssh.instDir", set: (v: string) => void) => {
    const p = await openDialog({ directory: true, multiple: false, title: "选择目录" });
    if (typeof p === "string" && p) {
      localStorage.setItem(key, p);
      set(p);
    }
  };

  const resetDir = (key: "linuxssh.updDir" | "linuxssh.instDir", set: (v: string) => void) => {
    localStorage.removeItem(key);
    set("");
  };

  const check = async () => {
    setUpd({ kind: "checking" });
    try {
      const j = await api.checkUpdate();
      const tag = String(j.tag_name || "").replace(/^v/, "");
      const setup = j.setup;
      if (!ver) setUpd({ kind: "latest", tag });
      else if (cmpVer(tag, ver) > 0) setUpd({ kind: "found", tag, url: j.html_url, setup });
      else if (cmpVer(tag, ver) < 0) setUpd({ kind: "newer", tag });
      else setUpd({ kind: "latest", tag });
    } catch (e) {
      setUpd({ kind: "error", msg: String(e) });
    }
  };

  const startDownload = async () => {
    if (!upd.setup) return;
    const setup = upd.setup;
    const tag = upd.tag;
    setUpd({ kind: "downloading", tag, setup, got: 0, total: 0 });
    const un = await listen<{ transferred: number; total: number }>("update:progress", (e) => {
      setUpd((s) => ({ ...s, got: e.payload.transferred, total: e.payload.total }));
    });
    try {
      const name = setup.split("/").pop() || "Telnet-setup.exe";
      const path = await api.downloadUpdate(setup, name, updDir || undefined);
      un();
      setUpd({ kind: "ready", tag, path });
    } catch (e) {
      un();
      setUpd({ kind: "error", msg: String(e) });
    }
  };

  return (
    <div className="setting-page">
      <div className="set-nav">
        <button className={`set-nav-item ${nav === "theme" ? "active" : ""}`} onClick={() => setNav("theme")}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
            <path d="M8 2a6 6 0 1 0 0 12c.8 0 1.2-.5 1.2-1.1 0-.4-.2-.8-.2-1.1 0-.6.4-1 1-1h1.5A2.5 2.5 0 0 0 14 8.3C14 4.8 11.3 2 8 2Z" />
            <circle cx="5.2" cy="7.2" r=".7" fill="currentColor" />
            <circle cx="7.4" cy="5.2" r=".7" fill="currentColor" />
            <circle cx="10.2" cy="6.2" r=".7" fill="currentColor" />
          </svg>
          <span>默认主题</span>
        </button>

        <button className={`set-nav-item ${nav === "other" ? "active" : ""}`} onClick={() => setNav("other")}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
            <circle cx="8" cy="8" r="2.3" />
            <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" strokeLinecap="round" />
          </svg>
          <span>其他设置</span>
        </button>

        <button className={`set-nav-item ${nav === "danger" ? "active" : ""}`} onClick={() => setNav("danger")}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
            <path d="M8 2.2 1.8 13.2h12.4L8 2.2Z" strokeLinejoin="round" />
            <path d="M8 6.4v3.4" strokeLinecap="round" />
            <circle cx="8" cy="11.5" r=".6" fill="currentColor" />
          </svg>
          <span>危险命令</span>
        </button>

        <button className={`set-nav-item ${nav === "about" ? "active" : ""}`} onClick={() => setNav("about")}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
            <circle cx="8" cy="8" r="6" />
            <path d="M8 7.2v4" strokeLinecap="round" />
            <circle cx="8" cy="4.9" r=".6" fill="currentColor" />
          </svg>
          <span>关于</span>
        </button>
      </div>

      <div className="set-content">
        {nav === "theme" && (
          <div className="set-panel">
            <div className="set-field-line">
              <label className="set-field-label">选择字号</label>
              <select
                className="set-underline-select"
                value={termSettings.fontSize}
                onChange={(e) => updateTermSettings({ fontSize: Number(e.target.value) })}
              >
                {FONT_SIZES.map((sz) => (
                  <option key={sz} value={sz}>
                    {sz}
                  </option>
                ))}
              </select>
            </div>

            <div className="set-block-label">选择主题颜色</div>
            <div className="theme-grid">
              {TERM_THEMES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`theme-card ${termSettings.themeId === t.id ? "active" : ""}`}
                  style={{ background: t.cardBg, color: t.cardFg }}
                  onClick={() => updateTermSettings({ themeId: t.id })}
                >
                  <span className="theme-card-prefix">$</span>
                  <span className="theme-card-name">{t.name}</span>
                  <span className="theme-card-cursor" style={{ background: t.cardCursor }} />
                </button>
              ))}
            </div>

            <div className="set-red-note">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                <circle cx="8" cy="8" r="6.2" />
                <path d="M8 7.2v4" strokeLinecap="round" />
                <circle cx="8" cy="4.9" r=".6" fill="currentColor" />
              </svg>
              <span>默认主题只对新增服务器有效</span>
            </div>
          </div>
        )}

        {nav === "other" && (
          <div className="set-panel set-other-list">
            <div className="set-field-line">
              <label className="set-field-label">开启右键粘贴功能</label>
              <select
                className="set-underline-select"
                value={termSettings.rightClickPaste ? "on" : "off"}
                onChange={(e) => updateTermSettings({ rightClickPaste: e.target.value === "on" })}
              >
                <option value="off">关闭</option>
                <option value="on">开启</option>
              </select>
            </div>

            <div className="set-field-line">
              <label className="set-field-label">在终端中开启鼠标滚轮信号</label>
              <select
                className="set-underline-select"
                value={termSettings.mouseWheelSignal ? "on" : "off"}
                onChange={(e) => updateTermSettings({ mouseWheelSignal: e.target.value === "on" })}
              >
                <option value="off">关闭</option>
                <option value="on">开启</option>
              </select>
            </div>

            <div className="set-field-line">
              <label className="set-field-label">开启选中即复制到剪切板</label>
              <select
                className="set-underline-select"
                value={termSettings.copyOnSelect ? "on" : "off"}
                onChange={(e) => updateTermSettings({ copyOnSelect: e.target.value === "on" })}
              >
                <option value="off">关闭</option>
                <option value="on">开启</option>
              </select>
            </div>

            <div className="set-field-line">
              <label className="set-field-label">开启光标闪烁</label>
              <select
                className="set-underline-select"
                value={termSettings.cursorBlink ? "on" : "off"}
                onChange={(e) => updateTermSettings({ cursorBlink: e.target.value === "on" })}
              >
                <option value="off">关闭</option>
                <option value="on">开启</option>
              </select>
            </div>

            <div className="set-field-line">
              <label className="set-field-label">光标样式</label>
              <select
                className="set-underline-select"
                value={termSettings.cursorStyle}
                onChange={(e) => updateTermSettings({ cursorStyle: e.target.value as CursorStyle })}
              >
                <option value="block">block</option>
                <option value="underline">underline</option>
                <option value="bar">bar</option>
              </select>
            </div>

            <div className="set-field-line">
              <label className="set-field-label">开启Option+Insert键粘贴选中内容</label>
              <select
                className="set-underline-select"
                value={termSettings.optionInsertPaste ? "on" : "off"}
                onChange={(e) => updateTermSettings({ optionInsertPaste: e.target.value === "on" })}
              >
                <option value="off">关闭</option>
                <option value="on">开启</option>
              </select>
            </div>

            <div className="set-field-line">
              <label className="set-field-label">界面外观模式</label>
              <select
                className="set-underline-select"
                value={pref}
                onChange={(e) => {
                  const v = e.target.value as ThemePref;
                  setPref(v);
                  setThemePref(v);
                }}
              >
                <option value="dark">黑暗</option>
                <option value="light">明亮</option>
                <option value="system">跟随系统</option>
              </select>
            </div>
          </div>
        )}

        {nav === "danger" && (
          <div className="set-panel">
            <textarea
              className="set-danger-textarea"
              placeholder="自定义危险命令"
              value={termSettings.dangerCommands}
              onChange={(e) => updateTermSettings({ dangerCommands: e.target.value })}
            />

            <div className="set-red-note set-danger-note">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                <circle cx="8" cy="8" r="6.2" />
                <path d="M8 7.2v4" strokeLinecap="round" />
                <circle cx="8" cy="4.9" r=".6" fill="currentColor" />
              </svg>
              <span>
                回车可以拆分多个命令。当您在终端输入这些命令时，它会提示您是否确定要执行这些命令。但是，它并不能匹配所有的内容，例如，按上、下键输入历史命令，或按TAB键完成路径。
              </span>
            </div>
          </div>
        )}

        {nav === "about" && (
          <div className="set-panel set-about-panel">
            <div className="set-about-center">
              <img className="set-about-logo" src={logo} alt="Telnet" />
              <div className="set-about-name">Telnet</div>
              <div className="set-about-ver">Version {ver || "0.4.34"}</div>
              <div className="set-about-url">https://github.com/jdymss/SHH</div>

              <div className="set-about-upd">
                <button className="btn-mini primary" disabled={upd.kind === "checking"} onClick={check}>
                  {upd.kind === "checking" ? "检查中…" : "检查更新"}
                </button>
              </div>

              {upd.kind === "latest" && <div className="set-upd-msg ok">已是最新版本（v{upd.tag}）</div>}
              {upd.kind === "newer" && (
                <div className="set-upd-msg newer">当前 v{ver} 比线上公开版 v{upd.tag} 更新</div>
              )}
              {upd.kind === "found" && (
                <div className="set-upd-msg found">
                  <span>发现新版本 v{upd.tag}</span>
                  {upd.setup && (
                    <button className="btn-mini primary" onClick={startDownload}>
                      应用内下载更新
                    </button>
                  )}
                </div>
              )}
              {upd.kind === "downloading" && (
                <div className="set-upd-msg found">
                  <span>
                    正在下载 v{upd.tag} … {upd.total ? Math.min(99, Math.round(((upd.got ?? 0) / upd.total) * 100)) : 0}%
                  </span>
                  <div className="set-upd-bar">
                    <div style={{ width: `${upd.total ? Math.min(100, ((upd.got ?? 0) / upd.total) * 100) : 0}%` }} />
                  </div>
                </div>
              )}
              {upd.kind === "ready" && (
                <div className="set-upd-msg found">
                  <span>v{upd.tag} 下载完成</span>
                  <button
                    className="btn-mini primary"
                    onClick={() => api.installUpdate(upd.path!, instDir || undefined).catch((e) => showToast(String(e)))}
                  >
                    安装更新并重启
                  </button>
                </div>
              )}
              {upd.kind === "error" && <div className="set-upd-msg err">检查失败：{upd.msg}</div>}

              <div className="set-upd-paths set-about-paths">
                <div className="set-path-row">
                  <span className="set-path-label">更新包保存目录</span>
                  <span className="set-path-val">{updDir || "默认：系统临时目录"}</span>
                  <button className="btn-mini" onClick={() => pickDir("linuxssh.updDir", setUpdDir)}>选择</button>
                  {updDir && <button className="btn-mini" onClick={() => resetDir("linuxssh.updDir", setUpdDir)}>重置</button>}
                </div>
                <div className="set-path-row">
                  <span className="set-path-label">安装目录</span>
                  <span className="set-path-val">{instDir || "跟随当前安装位置"}</span>
                  <button className="btn-mini" onClick={() => pickDir("linuxssh.instDir", setInstDir)}>选择</button>
                  {instDir && <button className="btn-mini" onClick={() => resetDir("linuxssh.instDir", setInstDir)}>重置</button>}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
