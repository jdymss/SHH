import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useStore } from "../store";
import * as api from "../api";
import type { Host, SshConfigEntry } from "../types";

const EMPTY: Host = {
  id: "",
  name: "",
  group: "",
  protocol: "ssh",
  rdp_mode: "builtin",
  host: "",
  port: 0,
  username: "",
  auth: "password",
  key_path: null,
  save_password: true,
};

export default function ConnectDialog() {
  const { dialog, closeDialog, saveHost, connect, hosts, showToast } = useStore();
  const [form, setForm] = useState<Host>(EMPTY);
  const [password, setPassword] = useState("");
  const [showPwd, setShowPwd] = useState(false);
  const [loadingPwd, setLoadingPwd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cfgEntries, setCfgEntries] = useState<SshConfigEntry[]>([]);
  const [cfgOpen, setCfgOpen] = useState(true);

  useEffect(() => {
    if (dialog?.mode === "new") {
      api.readSshConfig().then(setCfgEntries).catch(() => setCfgEntries([]));
      setCfgOpen(true);
    } else {
      setCfgEntries([]);
    }
  }, [dialog]);

  useEffect(() => {
    if (dialog?.mode === "edit" && dialog.host) {
      setForm(dialog.host);
      setPassword("");
    } else if (dialog?.mode === "auth" && dialog.host) {
      setForm(dialog.host);
      setPassword("");
    } else {
      setForm(EMPTY);
      setPassword("");
    }
    setError(null);
    setBusy(false);
    setShowPwd(false);
    setLoadingPwd(false);
  }, [dialog]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeDialog();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeDialog]);

  const toggleShowPwd = async () => {
    if (!showPwd && dialog?.mode === "edit" && form.id && !password && form.save_password) {
      setLoadingPwd(true);
      try {
        const saved = await api.getHostPassword(form.id);
        if (saved) setPassword(saved);
        else showToast("系统钥匙串中暂无已存密码");
      } catch (e) {
        showToast(String(e));
      } finally {
        setLoadingPwd(false);
      }
    }
    setShowPwd((v) => !v);
  };

  if (!dialog) return null;
  const authMode = dialog.mode === "auth";

  const set = <K extends keyof Host>(k: K, v: Host[K]) => setForm((f) => ({ ...f, [k]: v }));

  const switchProtocol = (protocol: "ssh" | "rdp") => {
    setForm((f) => ({
      ...f,
      protocol,
      auth: protocol === "rdp" ? "password" : f.auth,
    }));
  };

  const isImported = (e: SshConfigEntry) =>
    hosts.some(
      (h) => h.host === e.host_name && h.port === e.port && h.username === (e.user ?? "root")
    );

  const pickConfig = (e: SshConfigEntry) => {
    setForm((f) => ({
      ...f,
      name: e.alias,
      host: e.host_name,
      port: e.port,
      username: e.user ?? f.username,
      auth: e.identity_file ? "key" : "password",
      key_path: e.identity_file,
    }));
    if (e.proxy_jump) {
      showToast(`「${e.alias}」配置了跳板机 ${e.proxy_jump}，当前版本暂不支持 ProxyJump，将尝试直连`);
    }
  };

  const importAll = async () => {
    const fresh = cfgEntries.filter((e) => !isImported(e));
    if (fresh.length === 0) {
      showToast("config 中的主机都已导入过了");
      return;
    }
    setBusy(true);
    try {
      for (const e of fresh) {
        await saveHost({
          id: "",
          name: e.alias,
          group: "SSH Config",
          host: e.host_name,
          port: e.port,
          username: e.user ?? "root",
          auth: e.identity_file ? "key" : "password",
          key_path: e.identity_file,
          save_password: true,
        });
      }
      showToast(`已导入 ${fresh.length} 台主机，可在侧栏点击连接`);
      closeDialog();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (andConnect = true) => {
    setError(null);
    if (authMode) {
      if (!password) { setError("请输入密码"); return; }
      setBusy(true);
      const ok = await connect(form.id, password);
      setBusy(false);
      if (!ok) setError("认证失败，请重试");
      return;
    }
    if (!form.host.trim()) { setError("请填写主机地址"); return; }
    if (!form.username.trim()) { setError("请填写用户名"); return; }
    if (form.auth === "key" && !form.key_path) { setError("请选择私钥文件"); return; }
    setBusy(true);
    try {
      const groups = [...new Set(hosts.map((h) => h.group))];
      const finalPort = form.port > 0 ? form.port : form.protocol === "rdp" ? 0 : 22;
      const saved = await saveHost(
        { ...form, port: finalPort, group: form.group.trim() || groups[0] || "默认分组" },
        password || undefined
      );
      if (!andConnect) {
        showToast(`已保存「${saved.name}」配置`);
        closeDialog();
        return;
      }
      const ok = await connect(saved.id, password || undefined);
      if (!ok) setError("连接失败，可稍后在侧栏点击主机重试");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const pickKey = async () => {
    const p = await openDialog({ multiple: false, title: "选择私钥文件" });
    if (p && typeof p === "string") set("key_path", p);
  };

  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && closeDialog()}>
      <div className="modal">
        <div className="modal-title">
          {authMode ? `连接「${form.name}」` : dialog.mode === "edit" ? "编辑连接" : "新建连接"}
        </div>
        {authMode && <div className="modal-sub">{form.username}@{form.host}:{form.port} 需要验证</div>}

        {dialog.mode === "new" && (form.protocol ?? "ssh") === "ssh" && cfgEntries.length > 0 && (
          <div className="cfg-import">
            <div className="cfg-head">
              <button className="cfg-toggle" onClick={() => setCfgOpen((v) => !v)}>
                <span className={`cfg-arrow ${cfgOpen ? "open" : ""}`}>›</span>
                从 ~/.ssh/config 导入（{cfgEntries.length}）
              </button>
              <button className="btn-mini" onClick={importAll} disabled={busy}>全部导入</button>
            </div>
            {cfgOpen && (
              <div className="cfg-list">
                {cfgEntries.map((e) => (
                  <button
                    key={e.alias}
                    className={`cfg-item ${isImported(e) ? "imported" : ""}`}
                    onClick={() => pickConfig(e)}
                    title={`${e.user ? e.user + "@" : ""}${e.host_name}:${e.port}${e.identity_file ? `\n私钥：${e.identity_file}` : ""}${e.proxy_jump ? `\n跳板机：${e.proxy_jump}（暂不支持）` : ""}`}
                  >
                    <span className="cfg-alias">{e.alias}</span>
                    <span className="cfg-addr">
                      {e.user ? `${e.user}@` : ""}{e.host_name}{e.port !== 22 ? `:${e.port}` : ""}
                    </span>
                    {e.identity_file && <span className="cfg-badge">私钥</span>}
                    {e.proxy_jump && <span className="cfg-badge warn">跳板</span>}
                    {isImported(e) && <span className="cfg-badge done">已导入</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {!authMode && (
          <div className="form-grid">
            <label className="field span2">
              <span>连接类型</span>
              <div className="seg">
                <button
                  type="button"
                  className={(form.protocol ?? "ssh") === "ssh" ? "seg-on" : ""}
                  onClick={() => switchProtocol("ssh")}
                >
                  Linux SSH 终端
                </button>
                <button
                  type="button"
                  className={form.protocol === "rdp" ? "seg-on" : ""}
                  onClick={() => switchProtocol("rdp")}
                >
                  Windows 远程桌面 (RDP)
                </button>
              </div>
            </label>
            <label className="field span2">
              <span>名称</span>
              <input value={form.name} placeholder="例如 prod-web-01（留空用地址）" onChange={(e) => set("name", e.target.value)} />
            </label>
            <label className="field">
              <span>主机地址</span>
              <input value={form.host} placeholder="IP 或域名" onChange={(e) => set("host", e.target.value)} autoFocus />
            </label>
            <label className="field field-port">
              <span>{form.protocol === "rdp" ? "端口（可留空）" : "端口"}</span>
              <input
                type="number"
                value={form.port === 0 ? "" : form.port}
                placeholder={form.protocol === "rdp" ? "默认 3389" : "默认 22"}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (!raw) {
                    set("port", 0);
                    return;
                  }
                  const n = Number(raw);
                  if (!Number.isNaN(n)) set("port", Math.max(1, Math.min(65535, n)));
                }}
              />
            </label>
            <label className="field">
              <span>用户名</span>
              <input
                value={form.username}
                placeholder={form.protocol === "rdp" ? "例如 Administrator" : "例如 root"}
                onChange={(e) => set("username", e.target.value)}
              />
            </label>
            <label className="field">
              <span>分组</span>
              <input
                value={form.group}
                placeholder="默认分组"
                list="group-list"
                onChange={(e) => set("group", e.target.value)}
              />
              <datalist id="group-list">
                {[...new Set(hosts.map((h) => h.group))].map((g) => <option key={g} value={g} />)}
              </datalist>
            </label>
            {(form.protocol ?? "ssh") === "rdp" && (
              <label className="field span2">
                <span>打开方式</span>
                <div className="seg">
                  <button
                    type="button"
                    className={(form.rdp_mode ?? "builtin") === "builtin" ? "seg-on" : ""}
                    onClick={() => set("rdp_mode", "builtin")}
                  >
                    软件内置（原画标签页）
                  </button>
                  <button
                    type="button"
                    className={form.rdp_mode === "external" ? "seg-on" : ""}
                    onClick={() => set("rdp_mode", "external")}
                  >
                    系统原生（mstsc / Windows App）
                  </button>
                </div>
              </label>
            )}
            {(form.protocol ?? "ssh") === "ssh" && (
              <label className="field span2">
                <span>认证方式</span>
                <div className="seg">
                  <button className={form.auth === "password" ? "seg-on" : ""} onClick={() => set("auth", "password")}>密码</button>
                  <button className={form.auth === "key" ? "seg-on" : ""} onClick={() => set("auth", "key")}>私钥</button>
                </div>
              </label>
            )}
            {(form.protocol ?? "ssh") === "ssh" && form.auth === "key" && (
              <label className="field span2">
                <span>私钥文件</span>
                <div className="key-row">
                  <input value={form.key_path ?? ""} placeholder="例如 C:\Users\you\.ssh\id_rsa" onChange={(e) => set("key_path", e.target.value)} />
                  <button className="btn-mini" onClick={pickKey}>浏览…</button>
                </div>
              </label>
            )}
          </div>
        )}

        <label className="field">
          <span>{form.auth === "key" ? "私钥口令（无则留空）" : "密码"}</span>
          <div className="pwd-wrap">
            <input
              type={showPwd ? "text" : "password"}
              value={password}
              autoFocus={authMode}
              placeholder={authMode ? "请输入密码" : "连接时验证"}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && submit()}
            />
            <button
              type="button"
              className="pwd-eye"
              title={showPwd ? "隐藏密码" : "查看密码"}
              disabled={loadingPwd}
              onClick={toggleShowPwd}
            >
              {showPwd ? (
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                  <path d="M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4Z" />
                  <circle cx="8" cy="8" r="1.8" />
                </svg>
              ) : (
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                  <path d="M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4Z" />
                  <circle cx="8" cy="8" r="1.8" />
                  <path d="M3 13L13 3" strokeLinecap="round" />
                </svg>
              )}
            </button>
          </div>
        </label>

        {!authMode && (form.protocol === "rdp" || form.auth === "password") && (
          <label className="check-row">
            <input type="checkbox" checked={form.save_password} onChange={(e) => set("save_password", e.target.checked)} />
            <span>记住密码（存入系统凭据管理器，支持云端加密同步）</span>
          </label>
        )}

        {error && <div className="form-error">{error}</div>}

        <div className="modal-btns">
          <button className="btn-ghost" onClick={closeDialog} disabled={busy}>取消</button>
          {!authMode && (
            <button className="btn-ghost" onClick={() => submit(false)} disabled={busy}>
              仅保存
            </button>
          )}
          <button className="btn-primary" onClick={() => submit(true)} disabled={busy}>
            {busy ? "连接中…" : authMode ? "连接" : form.protocol === "rdp" ? "保存并打开远程桌面" : "保存并连接"}
          </button>
        </div>
      </div>
    </div>
  );
}