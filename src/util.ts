import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import type { SessionInfo } from "./types";

/** 同主机多会话时加序号后缀，避免看起来像重复设备 */
export function sessionTitle(list: SessionInfo[], s: SessionInfo): string {
  const same = list.filter((x) => x.hostId === s.hostId);
  return same.length > 1 ? `${s.title} · ${same.indexOf(s) + 1}` : s.title;
}

/** 会话 id → xterm 实例；终端字节流不经过 React 状态，直接写入 */
export const terminals = new Map<string, { term: Terminal; fit: FitAddon }>();

export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

export function fmtSize(n: number): string {
  if (n <= 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n < 1024 * 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  return `${(n / 1024 / 1024 / 1024 / 1024).toFixed(2)} TB`;
}

/** 紧凑尺寸：去空格、去尾零、单位缩写（53.80 GB → 53.8G），用于窄侧栏单行排版 */
export function fmtSizeShort(n: number): string {
  return fmtSize(n)
    .replace(" ", "")
    .replace(/(\.\d*?)0+([KMGT]?B)$/, "$1$2")
    .replace(/\.([KMGT]?B)$/, "$1")
    .replace(/([KMGT])B$/, "$1");
}

export function fmtTime(ts: number): string {
  if (!ts) return "—";
  const d = new Date(ts * 1000);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function baseName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

export function joinRemote(base: string, name: string): string {
  return base.endsWith("/") ? `${base}${name}` : `${base}/${name}`;
}

export function parentDir(p: string): string {
  const idx = p.replace(/\/+$/, "").lastIndexOf("/");
  return idx <= 0 ? "/" : p.slice(0, idx);
}

export function fmtPerm(perm: number, isDir: boolean): string {
  if (!perm) return "—";
  const bits = "rwxrwxrwx";
  let s = isDir ? "d" : "-";
  for (let i = 0; i < 9; i++) {
    s += perm & (1 << (8 - i)) ? bits[i] : "-";
  }
  return s;
}

/** 语义化版本比较：a>b 返回正数，相等 0，a<b 负数 */
export function cmpVer(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}