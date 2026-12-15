import { useEffect, useState } from "react";
import { useStore } from "../store";
import * as api from "../api";

export default function CloudModal({ onClose }: { onClose: () => void }) {
  const { cloud, setCloudStatus, loadCloudStatus, loadHosts, showToast } = useStore();
  const [tab, setTab] = useState<"login" | "register">("login");
  const [serverUrl, setServerUrl] = useState(() => cloud?.server_url || localStorage.getItem("linuxssh.cloudUrl") || "http://127.0.0.1:18720");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [includeSecrets, setIncludeSecrets] = useState(true);
  const [mergeLocal, setMergeLocal] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadCloudStatus();
  }, [loadCloudStatus]);

  useEffect(() => {
    if (cloud?.server_url) setServerUrl(cloud.server_url);
  }, [cloud?.server_url]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handleAuth = async () => {
    setError(null);
    if (!serverUrl.trim()) {
      setError("请填写云端同步服务器地址");
      return;
    }
    if (!username.trim() || !password) {
      setError("请填写账号和密码");
      return;
    }
    setBusy(true);
    try {
      localStorage.setItem("linuxssh.cloudUrl", serverUrl.trim());
      const st =
        tab === "register"
          ? await api.cloudRegister(serverUrl.trim(), username.trim(), password)
          : await api.cloudLogin(serverUrl.trim(), username.trim(), password);
      setCloudStatus(st);
      setPassword("");
      showToast(tab === "register" ? "注册并登录成功" : "云端账号登录成功");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handlePush = async () => {
    setError(null);
    if (passphrase.length < 6) {
      setError("请输入至少 6 位的端到端同步加密口令");
      return;
    }
    setBusy(true);
    try {
      const res = await api.cloudPushVault(passphrase, includeSecrets);
      setCloudStatus(res.status);
      showToast(`已加密上传 ${res.host_count} 台主机资料（含 ${res.secret_count} 条凭据）`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handlePull = async () => {
    setError(null);
    if (passphrase.length < 6) {
      setError("请输入至少 6 位的端到端同步加密口令");
      return;
    }
    setBusy(true);
    try {
      const res = await api.cloudPullVault(passphrase, mergeLocal);
      setCloudStatus(res.status);
      await loadHosts();
      showToast(`已从云端同步：共 ${res.total_hosts} 台主机（新增 ${res.added_hosts} 台，恢复 ${res.secret_count} 条凭据）`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async (allDevices = false) => {
    setBusy(true);
    setError(null);
    try {
      const st = await api.cloudLogout(allDevices);
      setCloudStatus(st);
      setPassphrase("");
      showToast(allDevices ? "已退出并注销所有设备" : "已退出云端账号");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const fmtTime = (ts: number) => {
    if (!ts) return "尚未同步";
    return new Date(ts * 1000).toLocaleString("zh-CN", { hour12: false });
  };

  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal cloud-modal">
        <div className="modal-title">云端账号与资料同步</div>
        <div className="modal-sub">
          采用客户端 AES-256-GCM 端到端加密，服务器仅保存密文，无法获知您的主机密码或私钥。
        </div>

        {!cloud?.logged_in ? (
          <>
            <div className="seg" style={{ marginBottom: 12 }}>
              <button className={tab === "login" ? "seg-on" : ""} onClick={() => setTab("login")}>
                登录账号
              </button>
              <button className={tab === "register" ? "seg-on" : ""} onClick={() => setTab("register")}>
                注册新账号
              </button>
            </div>

            <div className="form-grid">
              <label className="field span2">
                <span>云端服务器地址</span>
                <input
                  value={serverUrl}
                  placeholder="例如 https://sync.yourdomain.com 或 http://IP:18720"
                  onChange={(e) => setServerUrl(e.target.value)}
                />
              </label>
              <label className="field span2">
                <span>账号</span>
                <input
                  value={username}
                  placeholder="3-64 位字母、数字或 _ . - @"
                  onChange={(e) => setUsername(e.target.value)}
                />
              </label>
              <label className="field span2">
                <span>密码</span>
                <input
                  type="password"
                  value={password}
                  placeholder={tab === "register" ? "至少 8 位密码" : "请输入登录密码"}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAuth()}
                />
              </label>
            </div>

            {error && <div className="form-error">{error}</div>}

            <div className="modal-btns">
              <button className="btn-ghost" onClick={onClose} disabled={busy}>取消</button>
              <button className="btn-primary" onClick={handleAuth} disabled={busy}>
                {busy ? "处理中…" : tab === "register" ? "注册并登录" : "登录"}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="cloud-card">
              <div className="cloud-row">
                <span>当前账号</span>
                <b>{cloud.username}</b>
              </div>
              <div className="cloud-row">
                <span>服务器</span>
                <b title={cloud.server_url}>{cloud.server_url}</b>
              </div>
              <div className="cloud-row">
                <span>云端版本 / 上次同步</span>
                <b>v{cloud.vault_version} · {fmtTime(cloud.last_sync_at)}</b>
              </div>
            </div>

            <label className="field" style={{ marginTop: 10 }}>
              <span>同步加密口令（用于本地加解密连接资料）</span>
              <input
                type="password"
                value={passphrase}
                placeholder="至少 6 位口令（不会发送给服务器）"
                onChange={(e) => setPassphrase(e.target.value)}
              />
            </label>

            <label className="check-row" style={{ marginTop: 8 }}>
              <input
                type="checkbox"
                checked={includeSecrets}
                onChange={(e) => setIncludeSecrets(e.target.checked)}
              />
              <span>端到端加密同步已记住的主机密码 / 口令</span>
            </label>

            <label className="check-row">
              <input
                type="checkbox"
                checked={mergeLocal}
                onChange={(e) => setMergeLocal(e.target.checked)}
              />
              <span>拉取时与本机现有主机合并（不勾选则覆盖本机列表）</span>
            </label>

            {error && <div className="form-error">{error}</div>}

            <div className="cloud-actions">
              <button className="btn-primary" onClick={handlePush} disabled={busy}>
                {busy ? "同步中…" : "上传到云端"}
              </button>
              <button className="btn-ghost" onClick={handlePull} disabled={busy}>
                从云端拉取
              </button>
            </div>

            <div className="modal-btns" style={{ marginTop: 12 }}>
              <button className="btn-mini danger" onClick={() => handleLogout(true)} disabled={busy}>
                注销全部设备
              </button>
              <button className="btn-ghost" onClick={() => handleLogout(false)} disabled={busy}>
                退出登录
              </button>
              <button className="btn-ghost" onClick={onClose} disabled={busy}>
                关闭
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
