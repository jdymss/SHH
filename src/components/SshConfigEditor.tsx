import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import * as api from "../api";
import { useStore } from "../store";

export default function SshConfigEditor({ onClose }: { onClose: () => void }) {
  const [path, setPath] = useState("");
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const showToast = useStore((s) => s.showToast);

  useEffect(() => {
    api
      .readSshConfigRaw()
      .then((r) => {
        setPath(r.path);
        setText(r.content);
        setLoading(false);
      })
      .catch((e) => {
        showToast(String(e));
        onClose();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const save = async () => {
    setSaving(true);
    try {
      await api.writeSshConfigRaw(text);
      showToast("已保存 SSH Config，旧文件备份为 config.bak");
      onClose();
    } catch (e) {
      showToast(String(e));
    }
    setSaving(false);
  };

  return createPortal(
    <div
      className="modal-mask"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal cfg-modal">
        <div className="modal-title">编辑 SSH Config</div>
        <div className="cfg-path mono">{loading ? "读取中…" : path}</div>
        <textarea
          className="cfg-text mono"
          spellCheck={false}
          value={text}
          disabled={loading}
          onChange={(e) => setText(e.target.value)}
          placeholder={"Host myserver\n  HostName 1.2.3.4\n  User root\n  Port 22"}
        />
        <div className="cfg-foot">
          <span className="cfg-tip">保存即覆盖原文件（自动备份 config.bak）；新建连接时读取最新内容</span>
          <button className="btn-mini" onClick={onClose}>取消</button>
          <button className="btn-mini primary" disabled={loading || saving} onClick={save}>
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}