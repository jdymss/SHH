import { useState } from "react";
import { useStore } from "../store";
import { TERM_THEMES } from "../theme";
import type { Host, TermThemeId } from "../types";

const CUSTOM_GROUPS_KEY = "linuxssh.customGroups";

function loadCustomGroups(): string[] {
  try {
    const raw = localStorage.getItem(CUSTOM_GROUPS_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

export default function HostsView() {
  const {
    hosts,
    sessions,
    hostSearch,
    hostThemes,
    connect,
    openDialog,
    saveHost,
    deleteHost,
    setHostTheme,
    openSettingTab,
    showToast,
  } = useStore();

  const [themeMenuHostId, setThemeMenuHostId] = useState<string | null>(null);
  const [confirmDelId, setConfirmDelId] = useState<string | null>(null);
  const [activeGroup, setActiveGroup] = useState<string>("__all__");
  const [customGroups, setCustomGroups] = useState<string[]>(loadCustomGroups);
  const [addingGroup, setAddingGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");

  const hostGroupOf = (h: Host) => (h.group && h.group.trim() ? h.group.trim() : "未分组");
  const groupSet = new Set<string>(["未分组", ...customGroups, ...hosts.map(hostGroupOf)]);
  const groups = [...groupSet];

  const addGroup = () => {
    const name = newGroupName.trim();
    setAddingGroup(false);
    setNewGroupName("");
    if (!name || name === "全部" || groupSet.has(name)) {
      if (name && groupSet.has(name)) setActiveGroup(name);
      return;
    }
    const next = [...customGroups, name];
    setCustomGroups(next);
    localStorage.setItem(CUSTOM_GROUPS_KEY, JSON.stringify(next));
    setActiveGroup(name);
  };

  const q = hostSearch.trim().toLowerCase();
  const byGroup =
    activeGroup === "__all__" ? hosts : hosts.filter((h) => hostGroupOf(h) === activeGroup);
  const filtered = q
    ? byGroup.filter(
        (h) =>
          h.name.toLowerCase().includes(q) ||
          h.host.toLowerCase().includes(q) ||
          h.username.toLowerCase().includes(q) ||
          h.group.toLowerCase().includes(q)
      )
    : byGroup;

  const cloneHost = async (h: Host) => {
    try {
      const copy: Host = {
        ...h,
        id: "",
        name: `${h.name} 副本`,
        save_password: false,
      };
      await saveHost(copy);
      showToast(`已复制「${h.name}」`);
    } catch (e) {
      showToast(String(e));
    }
  };

  const applyHostTheme = (hostId: string, themeId: TermThemeId | null) => {
    setHostTheme(hostId, themeId);
    setThemeMenuHostId(null);
    const label = themeId ? TERM_THEMES.find((t) => t.id === themeId)?.name ?? themeId : "跟随默认";
    showToast(`已将终端主题设为「${label}」`);
  };

  const handleDelete = async (h: Host) => {
    try {
      await deleteHost(h.id);
      setConfirmDelId(null);
      showToast(`已删除「${h.name}」`);
    } catch (e) {
      showToast(String(e));
    }
  };

  return (
    <div className="hosts-view" onClick={() => setThemeMenuHostId(null)}>
      <div className="hv-groups">
        <button
          className={`hv-group-pill ${activeGroup === "__all__" ? "active" : ""}`}
          onClick={() => setActiveGroup("__all__")}
        >
          全部
        </button>
        {groups.map((g) => (
          <button
            key={g}
            className={`hv-group-pill ${activeGroup === g ? "active" : ""}`}
            onClick={() => setActiveGroup(g)}
          >
            {g}
          </button>
        ))}
        {addingGroup ? (
          <input
            className="hv-group-input"
            autoFocus
            placeholder="分组名称"
            value={newGroupName}
            onChange={(e) => setNewGroupName(e.target.value)}
            onBlur={addGroup}
            onKeyDown={(e) => {
              if (e.key === "Enter") addGroup();
              if (e.key === "Escape") {
                setAddingGroup(false);
                setNewGroupName("");
              }
            }}
          />
        ) : (
          <button
            className="hv-group-add"
            title="新建分组"
            onClick={() => setAddingGroup(true)}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M8 3v10M3 8h10" strokeLinecap="round" />
            </svg>
          </button>
        )}
      </div>

      <div className="hv-header">
        <div className="hv-title">
          <span>服务器列表</span>
          {q && <span className="hv-filter-tag">筛选: {hostSearch}</span>}
        </div>
        <div className="hv-head-actions">
          <button
            className="hv-head-btn hv-tt-btn"
            title="默认主题与字号设置"
            onClick={openSettingTab}
          >
            Tt
          </button>
          <button
            className="hv-head-btn hv-add-btn"
            title="新建连接"
            onClick={() => openDialog({ mode: "new", host: null })}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7">
              <path d="M8 3v10M3 8h10" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>

      <div className="hv-list">
        {filtered.length === 0 ? (
          <div className="hv-empty">
            <div className="hv-empty-text">
              {hosts.length === 0 ? "还没有保存的服务器，点击右上角 + 新建连接" : "没有匹配搜索条件的服务器"}
            </div>
            {hosts.length === 0 && (
              <button className="btn-primary" onClick={() => openDialog({ mode: "new", host: null })}>
                新建连接
              </button>
            )}
          </div>
        ) : (
          filtered.map((h) => {
            const firstChar = (h.name.trim()[0] || h.host.trim()[0] || "S").toUpperCase();
            const isOnline = sessions.some((s) => s.hostId === h.id && s.connected);
            const customTheme = hostThemes[h.id];
            return (
              <div
                key={h.id}
                className={`hv-row ${isOnline ? "online" : ""}`}
                onDoubleClick={() => connect(h.id)}
              >
                <div className="hv-avatar" onClick={() => connect(h.id)} title="双击或点击连接">
                  {firstChar}
                </div>
                <div className="hv-info" onClick={() => connect(h.id)}>
                  <div className="hv-name-line">
                    <span className="hv-name">{h.name}</span>
                    {h.protocol === "rdp" && <span className="proto-tag">RDP</span>}
                    {customTheme && (
                      <span className="hv-theme-badge">
                        {TERM_THEMES.find((t) => t.id === customTheme)?.name ?? customTheme}
                      </span>
                    )}
                    {isOnline && <span className="hv-online-dot" title="已连接" />}
                  </div>
                  <div className="hv-sub">
                    {h.username}@{h.host}
                    {h.port > 0 && h.port !== 22 ? `:${h.port}` : ""}
                  </div>
                </div>

                <div className="hv-actions" onClick={(e) => e.stopPropagation()}>
                  {confirmDelId === h.id ? (
                    <div className="hv-del-confirm">
                      <span>确认删除？</span>
                      <button className="btn-mini danger" onClick={() => handleDelete(h)}>
                        删除
                      </button>
                      <button className="btn-mini" onClick={() => setConfirmDelId(null)}>
                        取消
                      </button>
                    </div>
                  ) : (
                    <>
                      <button className="hv-act-btn" title="复制主机" onClick={() => cloneHost(h)}>
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
                          <rect x="2.5" y="4.5" width="8.5" height="8.5" rx="1.5" />
                          <path d="M5.5 4.5V3a1.5 1.5 0 0 1 1.5-1.5h6A1.5 1.5 0 0 1 14.5 3v6a1.5 1.5 0 0 1-1.5 1.5h-1.5" />
                          <path d="M6.8 7.2v3.2M5.2 8.8h3.2" strokeLinecap="round" />
                        </svg>
                      </button>

                      <button
                        className="hv-act-btn"
                        title="新建独立终端"
                        onClick={() => connect(h.id, undefined, false)}
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
                          <circle cx="4" cy="4" r="1.5" />
                          <circle cx="12" cy="4" r="1.5" />
                          <circle cx="12" cy="12" r="1.5" />
                          <path d="M5.5 4h5M12 5.5v5" />
                        </svg>
                      </button>

                      <button className="hv-act-btn" title="打开终端 / 远程桌面" onClick={() => connect(h.id)}>
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
                          <rect x="2" y="3" width="12" height="10" rx="1.5" />
                          <path d="M4.5 6.5L6.5 8l-2 1.5M7.5 10h3" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </button>

                      <button
                        className="hv-act-btn"
                        title="编辑连接配置"
                        onClick={() => openDialog({ mode: "edit", host: h })}
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
                          <path d="M11.3 2.3l2.4 2.4L5.4 13H3v-2.4z" />
                          <path d="M9.8 3.8l2.4 2.4" />
                        </svg>
                      </button>

                      <div className="hv-palette-wrap">
                        <button
                          className={`hv-act-btn ${customTheme ? "active" : ""}`}
                          title="设置该主机终端主题"
                          onClick={() => setThemeMenuHostId(themeMenuHostId === h.id ? null : h.id)}
                        >
                          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
                            <path d="M8 2a6 6 0 1 0 0 12c.8 0 1.2-.5 1.2-1.1 0-.4-.2-.8-.2-1.1 0-.6.4-1 1-1h1.5A2.5 2.5 0 0 0 14 8.3C14 4.8 11.3 2 8 2Z" />
                            <circle cx="5.2" cy="7.2" r=".7" fill="currentColor" />
                            <circle cx="7.4" cy="5.2" r=".7" fill="currentColor" />
                            <circle cx="10.2" cy="6.2" r=".7" fill="currentColor" />
                          </svg>
                        </button>
                        {themeMenuHostId === h.id && (
                          <div className="hv-theme-pop" onClick={(e) => e.stopPropagation()}>
                            <div
                              className={`hv-theme-opt ${!customTheme ? "on" : ""}`}
                              onClick={() => applyHostTheme(h.id, null)}
                            >
                              跟随默认主题
                            </div>
                            {TERM_THEMES.map((t) => (
                              <div
                                key={t.id}
                                className={`hv-theme-opt ${customTheme === t.id ? "on" : ""}`}
                                onClick={() => applyHostTheme(h.id, t.id)}
                              >
                                <span className="hv-theme-dot" style={{ background: t.cardBg }} />
                                <span>{t.name}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <button
                        className="hv-act-btn danger"
                        title="删除服务器"
                        onClick={() => setConfirmDelId(h.id)}
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                          <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" strokeLinecap="round" />
                        </svg>
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
