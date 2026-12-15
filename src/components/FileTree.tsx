import { useEffect, useRef, useState } from "react";
import * as api from "../api";
import { baseName } from "../util";
import type { FileEntry } from "../types";

type Node = { open: boolean; loading: boolean; error: string | null; kids: FileEntry[] | null };

const TreeFolder = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
    <path d="M1.5 4.2c0-.7.5-1.2 1.2-1.2h3.4l1.3 1.5h5.9c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H2.7c-.7 0-1.2-.5-1.2-1.2z" fill="#64a8ff" opacity="0.85" />
  </svg>
);

/** 文件面板左侧目录树：懒加载子目录，自动展开当前路径的祖先链（含上一级目录） */
export default function FileTree({
  sid,
  currentPath,
  onNavigate,
  width,
}: {
  sid: string;
  currentPath: string;
  onNavigate: (p: string) => void;
  width: number;
}) {
  const [nodes, setNodes] = useState<Record<string, Node>>({});
  const ref = useRef(nodes);
  useEffect(() => {
    ref.current = nodes;
  }, [nodes]);

  const patch = (p: string, n: Partial<Node>) =>
    setNodes((s) => ({
      ...s,
      [p]: { ...(s[p] ?? { open: false, loading: false, error: null, kids: null }), ...n },
    }));

  const load = async (p: string) => {
    patch(p, { loading: true, error: null });
    try {
      const r = await api.sftpList(sid, p);
      const kids = r.entries.filter((e) => e.is_dir).sort((a, b) => a.name.localeCompare(b.name));
      patch(p, { loading: false, kids });
    } catch (e) {
      patch(p, { loading: false, error: String(e) });
    }
  };

  const setOpen = (p: string, open: boolean) => {
    patch(p, { open });
    if (open) {
      const n = ref.current[p];
      if (!n || (!n.kids && !n.loading)) load(p);
    }
  };

  // 切换会话：重置树
  useEffect(() => {
    setNodes({});
    ref.current = {};
    load("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sid]);

  // 当前路径变化：展开祖先链，保证上一级目录可见
  useEffect(() => {
    const parts = currentPath.split("/").filter(Boolean);
    const chain = ["/", ...parts.map((_, i) => "/" + parts.slice(0, i + 1).join("/"))];
    (async () => {
      for (const p of chain) {
        const n = ref.current[p];
        if (!n) {
          patch(p, { open: true });
          await load(p);
        } else if (!n.open) {
          patch(p, { open: true });
          if (!n.kids && !n.loading) await load(p);
        } else if (!n.kids && !n.loading) {
          await load(p);
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPath, sid]);

  const renderNode = (p: string, depth: number) => {
    const n = nodes[p];
    const pad = 6 + depth * 12;
    return (
      <div key={p}>
        <div
          className={`ft-row ${p === currentPath ? "current" : ""}`}
          style={{ paddingLeft: pad }}
          title={p}
          onClick={() => onNavigate(p)}
        >
          <button
            className={`ft-chev ${n?.open ? "open" : ""} ${n?.loading ? "loading" : ""}`}
            title={n?.open ? "收起" : "展开"}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(p, !n?.open);
            }}
          >
            <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M6 3.5l5 4.5-5 4.5" />
            </svg>
          </button>
          <span className="ft-ico"><TreeFolder /></span>
          <span className="ft-name">{p === "/" ? "/" : baseName(p)}</span>
        </div>
        {n?.open && (
          <div>
            {n.loading && !n.kids && (
              <div className="ft-empty" style={{ paddingLeft: pad + 24 }}>加载中…</div>
            )}
            {n.error && (
              <div className="ft-empty" style={{ paddingLeft: pad + 24 }}>
                <button className="btn-mini" onClick={() => load(p)}>重试</button>
              </div>
            )}
            {n.kids && n.kids.length === 0 && (
              <div className="ft-empty" style={{ paddingLeft: pad + 24 }}>无子目录</div>
            )}
            {n.kids?.map((k) => renderNode(k.path, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="file-tree" style={{ width }}>
      {renderNode("/", 0)}
    </div>
  );
}