import { useEffect, useRef, useState } from "react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useStore } from "../store";
import * as api from "../api";
import { baseName, fmtPerm, fmtSize, fmtTime, joinRemote, parentDir } from "../util";
import FileTree from "./FileTree";
import type { FileEntry } from "../types";

const FolderIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
    <path d="M1.5 4.2c0-.7.5-1.2 1.2-1.2h3.4l1.3 1.5h5.9c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H2.7c-.7 0-1.2-.5-1.2-1.2z" fill="#64a8ff" opacity="0.85" />
  </svg>
);

const EXT_COLORS: Record<string, string> = {
  py: "#bf5af2",
  md: "#64d2ff",
  sh: "#30d158",
  bash: "#30d158",
  json: "#ff9f0a",
  yml: "#ff9f0a",
  yaml: "#ff9f0a",
  js: "#ffd60a",
  ts: "#0a84ff",
  log: "#8e8e93",
  txt: "#8e8e93",
};

const FileIcon = ({ name }: { name: string }) => {
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const color = EXT_COLORS[ext] ?? "#8e8e93";
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke={color} strokeWidth="1.2">
      <path d="M4 1.5h5.5L12.5 4.5v10h-8.5z" />
      <path d="M9.5 1.5v3h3" />
    </svg>
  );
};

export default function FilePanel() {
  const { sessions, activeId, files, listFiles, showToast, upsertTransfer } = useStore();
  const active = sessions.find((s) => s.id === activeId) ?? null;
  const fs = activeId ? files[activeId] : undefined;

  const [selected, setSelected] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [treeOpen, setTreeOpen] = useState(() => localStorage.getItem("linuxssh.filetree") !== "0");
  const [treeW, setTreeW] = useState(() => {
    const w = Number(localStorage.getItem("linuxssh.filetreeW"));
    return w >= 150 && w <= 420 ? w : 216;
  });
  const mkdirRef = useRef<HTMLInputElement>(null);

  const startTreeDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = treeW;
    const move = (ev: MouseEvent) => {
      const w = Math.min(420, Math.max(150, startW + ev.clientX - startX));
      setTreeW(w);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing-h");
      localStorage.setItem("linuxssh.filetreeW", String(treeWRef.current));
    };
    document.body.classList.add("resizing-h");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const treeWRef = useRef(treeW);
  treeWRef.current = treeW;

  // 拖拽上传：webview 级事件，拿真实本地路径
  useEffect(() => {
    let un: (() => void) | undefined;
    let disposed = false;
    getCurrentWebview()
      .onDragDropEvent((e) => {
        const st = useStore.getState();
        const sid = st.activeId;
        const cur = sid ? st.files[sid] : undefined;
        if (!sid || !cur) return;
        if (e.payload.type === "enter" || e.payload.type === "over") {
          setDragOver(true);
        } else if (e.payload.type === "leave") {
          setDragOver(false);
        } else if (e.payload.type === "drop") {
          setDragOver(false);
          for (const p of e.payload.paths) {
            api
              .sftpUpload(sid, p, joinRemote(cur.path, baseName(p)))
              .catch((err) => st.showToast(String(err)));
          }
        }
      })
      .then((f) => {
        if (disposed) f();
        else un = f;
      });
    return () => {
      disposed = true;
      un?.();
    };
  }, []);

  useEffect(() => {
    if (mkdirOpen) mkdirRef.current?.focus();
  }, [mkdirOpen]);

  if (!active || !fs) {
    return (
      <div className="files-card files-empty">
        <span>连接主机后，在这里浏览和管理远程文件</span>
      </div>
    );
  }

  const sid = active.id;
  const crumbs = fs.path.split("/").filter(Boolean);

  const goto = (p: string) => {
    setSelected(null);
    setConfirmDel(null);
    listFiles(sid, p);
  };

  const onUpload = async () => {
    const picked = await openDialog({ multiple: true, title: "选择要上传的文件" });
    if (!picked) return;
    const paths = Array.isArray(picked) ? picked : [picked];
    for (const p of paths) {
      api.sftpUpload(sid, p, joinRemote(fs.path, baseName(p))).catch((e) => showToast(String(e)));
    }
  };

  const onDownload = async (f: FileEntry) => {
    if (f.is_dir) {
      const dir = await openDialog({ directory: true, title: `选择「${f.name}」文件夹的保存位置` });
      if (!dir) return;
      const base = String(dir).replace(/[\\/]+$/, "");
      try {
        await api.sftpDownload(sid, f.path, `${base}\\${f.name}`);
      } catch (e) {
        showToast(String(e));
      }
      return;
    }
    const dest = await saveDialog({ defaultPath: f.name, title: "保存到" });
    if (!dest) return;
    try {
      await api.sftpDownload(sid, f.path, dest);
    } catch (e) {
      showToast(String(e));
    }
  };

  const onDelete = async (f: FileEntry) => {
    if (confirmDel !== f.path) {
      setConfirmDel(f.path);
      return;
    }
    setConfirmDel(null);
    try {
      await api.sftpRemove(sid, f.path, f.is_dir);
      showToast(`已删除 ${f.name}`);
      goto(fs.path);
    } catch (e) {
      showToast(String(e));
    }
  };

  const submitMkdir = async () => {
    const name = mkdirName.trim();
    setMkdirOpen(false);
    setMkdirName("");
    if (!name) return;
    try {
      await api.sftpMkdir(sid, joinRemote(fs.path, name));
      goto(fs.path);
    } catch (e) {
      showToast(String(e));
    }
  };

  return (
    <div className={`files-card ${dragOver ? "drag-over" : ""}`}>
      <div className="files-toolbar">
        <button
          className={`icon-btn ${treeOpen ? "on" : ""}`}
          title={treeOpen ? "隐藏目录树" : "显示目录树"}
          onClick={() =>
            setTreeOpen((v) => {
              localStorage.setItem("linuxssh.filetree", v ? "0" : "1");
              return !v;
            })
          }
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M6 2.5v11" /></svg>
        </button>
        <div className="path-wrap">
        <div className="crumbs">
          <span className="crumb" onClick={() => goto("/")}>/</span>
          {crumbs.map((c, i) => (
            <span key={i} className="crumb-wrap">
              <span
                className={`crumb ${i === crumbs.length - 1 ? "current" : ""}`}
                onClick={() => goto("/" + crumbs.slice(0, i + 1).join("/"))}
              >
                {c}
              </span>
              {i < crumbs.length - 1 && <span className="crumb-sep">›</span>}
            </span>
          ))}
        </div>
        <button className="icon-btn" title="上一级" onClick={() => goto(parentDir(fs.path))}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M13 8H3M7.5 3.5L3 8l4.5 4.5" /></svg>
        </button>
        </div>
        <div className="files-actions">
          <button className="icon-btn" title="刷新" onClick={() => goto(fs.path)}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 1.5v3h-3" /></svg>
          </button>
          <button className="icon-btn" title="新建文件夹" onClick={() => setMkdirOpen(true)}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3"><path d="M1.5 4.5c0-.6.4-1 1-1h3.2l1.3 1.5h6c.6 0 1 .4 1 1v6c0 .6-.4 1-1 1h-10.5c-.6 0-1-.4-1-1zM8 7v4M6 9h4" /></svg>
          </button>
          <button className="btn-mini primary" title="上传文件" onClick={onUpload}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M8 12V3M4 6.5L8 2.5l4 4M2.5 13.5h11" /></svg>
            上传
          </button>
        </div>
      </div>

      {mkdirOpen && (
        <div className="mkdir-row">
          <FolderIcon />
          <input
            ref={mkdirRef}
            value={mkdirName}
            placeholder="新文件夹名称，回车创建"
            onChange={(e) => setMkdirName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submitMkdir();
              if (e.key === "Escape") { setMkdirOpen(false); setMkdirName(""); }
            }}
            onBlur={submitMkdir}
          />
        </div>
      )}

      <div className="files-body">
        {treeOpen && (
          <>
            <FileTree sid={sid} currentPath={fs.path} onNavigate={goto} width={treeW} />
            <div className="ft-grip" title="拖拽调整目录树宽度" onMouseDown={startTreeDrag}>
              <div className="ft-grip-line" />
            </div>
          </>
        )}
        <div className="files-scroll">
        {fs.loading && <div className="files-hint">加载中…</div>}
        {fs.error && (
          <div className="files-hint error">
            {fs.error}
            <button className="btn-mini" onClick={() => goto(fs.path)}>重试</button>
          </div>
        )}
        {!fs.loading && !fs.error && (
          <table className="files-table">
            <thead>
              <tr>
                <th className="col-name">名称</th>
                <th className="col-size">大小</th>
                <th className="col-type">类型</th>
                <th className="col-time">修改时间</th>
                <th className="col-perm">权限</th>
                <th className="col-owner">用户(组)</th>
                <th className="col-act" />
              </tr>
            </thead>
            <tbody>
              {fs.entries.length === 0 && (
                <tr><td colSpan={7} className="files-hint">空目录</td></tr>
              )}
              {fs.entries.map((f) => (
                <tr
                  key={f.path}
                  className={selected === f.path ? "selected" : ""}
                  onClick={() => { setSelected(f.path); setConfirmDel(null); }}
                  onDoubleClick={() => (f.is_dir ? goto(f.path) : onDownload(f))}
                >
                  <td className="col-name">
                    <span className="file-icon">{f.is_dir ? <FolderIcon /> : <FileIcon name={f.name} />}</span>
                    <span className="file-name">{f.name}</span>
                  </td>
                  <td className="col-size">{f.is_dir ? "—" : fmtSize(f.size)}</td>
                  <td className="col-type">{f.is_dir ? "文件夹" : "文件"}</td>
                  <td className="col-time">{fmtTime(f.mtime)}</td>
                  <td className="col-perm mono">{fmtPerm(f.perm, f.is_dir)}</td>
                  <td className="col-owner">{f.uid}({f.gid})</td>
                  <td className="col-act" onClick={(e) => e.stopPropagation()}>
                    {confirmDel !== f.path && (
                      <button className="icon-btn" title={f.is_dir ? "下载文件夹" : "下载"} onClick={() => onDownload(f)}>
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M8 2.5v9M4 8l4 4 4-4M2.5 13.5h11" /></svg>
                      </button>
                    )}
                    <button
                      className={`icon-btn ${confirmDel === f.path ? "danger" : ""}`}
                      title={confirmDel === f.path ? "再次点击确认删除" : "删除"}
                      onClick={() => onDelete(f)}
                    >
                      {confirmDel === f.path ? (
                        <span className="confirm-text">确认?</span>
                      ) : (
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3"><path d="M2.5 4h11M6.5 4V2.5h3V4M4 4l.7 9.5h6.6L12 4" /></svg>
                      )}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        </div>
      </div>

      {dragOver && <div className="drop-mask">松开鼠标，上传到 {fs.path}</div>}
    </div>
  );
}