import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useStore } from "../store";
import * as api from "../api";
import { getThemePref, setThemePref, type ThemePref } from "../theme";
import { cmpVer } from "../util";
import type { Host } from "../types";

const OPTS: { v: ThemePref; label: string }[] = [
  { v: "system", label: "跟随系统" },
  { v: "light", label: "明亮" },
  { v: "dark", label: "黑暗" },
];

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

export default function Settings({ onClose }: { onClose: () => void }) {
  const { hosts, saveHost, deleteHost, openDialog: openConnectDialog, showToast } = useStore();
  const [pref, setPref] = useState<ThemePref>(getThemePref());
  const [ver, setVer] = useState("");
  const [upd, setUpd] = useState<UpdState>({ kind: "idle" });
  const [editId, setEditId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [delId, setDelId] = useState<string | null>(null);
  const [updDir, setUpdDir] = useState(() => localStorage.getItem("linuxssh.updDir") || "");
  const [instDir, setInstDir] = useState(() => localStorage.getItem("linuxssh.instDir") || "");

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

  useEffect(() => {
    getVersion().then(setVer).catch(() => setVer(""));
  }, []);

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
      const name = setup.split("/").pop() || "LinuxSSH-setup.exe";
      const path = await api.downloadUpdate(setup, name, updDir || undefined);
      un();
      setUpd({ kind: "ready", tag, path });
    } catch (e) {
      un();
      setUpd({ kind: "error", msg: String(e) });
    }
  };

  const commitRename = async (h: Host) => {
    const name = editName.trim();
    setEditId(null);
    if (!name || name === h.name) return;
    try {
      await saveHost({ ...h, name });
      showToast(`已改名为「${name}」`);
    } catch (e) {
      showToast(String(e));
    }
  };

  const commitDelete = async (h: Host) => {
    setDelId(null);
    try {
      await deleteHost(h.id);
      showToast(`已删除「${h.name}」`);
    } catch (e) {
      showToast(String(e));
    }
  };

  return (
    <div
      className="modal-mask"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal settings-modal">
        <div className="modal-title">设置</div>

        <div className="set-section">外观</div>
        <div className="seg">
          {OPTS.map((o) => (
            <button
              key={o.v}
              className={pref === o.v ? "seg-on" : ""}
              onClick={() => {
                setPref(o.v);
                setThemePref(o.v);
              }}
            >
              {o.label}
            </button>
          ))}
        </div>
        <div className="set-hint">“跟随系统”会随 Windows 的深浅色模式自动切换；选择立即生效并保存在本机。</div>

        <div className="set-section">连接管理</div>
        <div className="set-hosts">
          {hosts.length === 0 && <div className="set-empty">还没有连接，可在首页“新建连接”添加</div>}
          {hosts.map((h) => (
            <div className="set-host-row" key={h.id}>
              {delId === h.id ? (
                <>
                  <span className="set-del-tip">删除「{h.name}」？凭据一并清除</span>
                  <button className="btn-mini danger" onClick={() => commitDelete(h)}>删除</button>
                  <button className="btn-mini" onClick={() => setDelId(null)}>取消</button>
                </>
              ) : editId === h.id ? (
                <>
                  <input
                    className="set-rename-input"
                    autoFocus
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitRename(h);
                      if (e.key === "Escape") setEditId(null);
                    }}
                  />
                  <button className="btn-mini primary" onClick={() => commitRename(h)}>保存</button>
                  <button className="btn-mini" onClick={() => setEditId(null)}>取消</button>
                </>
              ) : (
                <>
                  <div className="set-host-info">
                    <span className="set-host-name">
                      {h.name}
                      {h.protocol === "rdp" && <span className="proto-tag" style={{ marginLeft: 6 }}>RDP</span>}
                    </span>
                    <span className="set-host-addr">
                      {h.username}@{h.host}{h.port > 0 ? `:${h.port}` : ""}
                    </span>
                  </div>
                  <button
                    className="btn-mini"
                    title="修改连接配置"
                    onClick={() => {
                      onClose();
                      openConnectDialog({ mode: "edit", host: h });
                    }}
                  >
                    修改
                  </button>
                  <button
                    className="icon-btn"
                    title="改名"
                    onClick={() => {
                      setEditId(h.id);
                      setEditName(h.name);
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                      <path d="M11.3 2.3l2.4 2.4L5.4 13H3v-2.4z" />
                      <path d="M9.8 3.8l2.4 2.4" />
                    </svg>
                  </button>
                  <button className="icon-btn danger" title="删除连接" onClick={() => setDelId(h.id)}>
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                      <path d="M2.8 4.2h10.4" />
                      <path d="M6.2 4.2V2.6h3.6v1.6" />
                      <path d="M4.4 4.2l.5 9.2h6.2l.5-9.2" />
                      <path d="M6.6 6.6v4.4M9.4 6.6v4.4" />
                    </svg>
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
        <div className="set-hint">改名只影响显示名称与标签标题；删除会清除该连接与已存凭据，并断开它的在线会话。</div>

        <div className="set-section">更新</div>
        <div className="set-upd">
          <span className="set-ver">当前版本 v{ver || "…"}</span>
          <button className="btn-mini" disabled={upd.kind === "checking"} onClick={check}>
            {upd.kind === "checking" ? "检查中…" : "检查更新"}
          </button>
        </div>
        {upd.kind === "latest" && <div className="set-upd-msg ok">已是最新版本（v{upd.tag}）</div>}
        {upd.kind === "newer" && (
          <div className="set-upd-msg newer">当前 v{ver} 比线上公开版 v{upd.tag} 更新，属未发布的测试版，无需升级</div>
        )}
        {upd.kind === "found" && (
          <div className="set-upd-msg found">
            <span>发现新版本 v{upd.tag}</span>
            <div className="set-upd-btns">
              {upd.setup && (
                <button className="btn-mini primary" onClick={startDownload}>应用内下载更新</button>
              )}
            </div>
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
            <div className="set-upd-btns">
              <button
                className="btn-mini primary"
                onClick={() => api.installUpdate(upd.path!, instDir || undefined).catch((e) => showToast(String(e)))}
              >
                安装更新并重启
              </button>
            </div>
            <span className="set-upd-note">将静默移除旧版并安装到所选目录（默认跟随当前安装位置），完成后自动启动；连接、凭据与界面偏好全部保留。</span>
          </div>
        )}
        {upd.kind === "error" && <div className="set-upd-msg err">检查失败：{upd.msg}</div>}
        <div className="set-upd-paths">
          <div className="set-path-row">
            <span className="set-path-label">更新包保存目录</span>
            <span className="set-path-val" title={updDir || "系统临时目录\\LinuxSSH-update"}>{updDir || "默认：系统临时目录\\LinuxSSH-update"}</span>
            <button className="btn-mini" onClick={() => pickDir("linuxssh.updDir", setUpdDir)}>选择目录</button>
            {updDir && <button className="btn-mini" onClick={() => resetDir("linuxssh.updDir", setUpdDir)}>重置</button>}
          </div>
          <div className="set-path-row">
            <span className="set-path-label">安装目录</span>
            <span className="set-path-val" title={instDir || "跟随当前安装位置"}>{instDir || "默认：跟随当前安装位置"}</span>
            <button className="btn-mini" onClick={() => pickDir("linuxssh.instDir", setInstDir)}>选择目录</button>
            {instDir && <button className="btn-mini" onClick={() => resetDir("linuxssh.instDir", setInstDir)}>重置</button>}
          </div>
        </div>
        <div className="set-hint">更新源为 GitHub Releases；应用内直接下载并静默换装，不跳浏览器，连接与凭据不受影响。安装包下载后保留在所选目录，不会自动删除。</div>

        <div className="modal-btns">
          <button className="btn-primary" onClick={onClose}>完成</button>
        </div>
      </div>
    </div>
  );
}