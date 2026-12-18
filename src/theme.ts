import type { ITheme } from "@xterm/xterm";
import type { TermSettings, TermThemeId } from "./types";

export type ThemePref = "system" | "light" | "dark";

const KEY = "linuxssh.theme";
const TERM_SETTINGS_KEY = "linuxssh.termSettings";
const HOST_THEMES_KEY = "linuxssh.hostThemes";
const mq = window.matchMedia("(prefers-color-scheme: dark)");

export function getThemePref(): ThemePref {
  const v = localStorage.getItem(KEY);
  return v === "light" || v === "dark" ? v : "dark";
}

export function applyTheme(pref: ThemePref = getThemePref()) {
  const dark = pref === "dark" || (pref === "system" && mq.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

export function setThemePref(pref: ThemePref) {
  localStorage.setItem(KEY, pref);
  applyTheme(pref);
}

export function initTheme() {
  applyTheme();
  mq.addEventListener("change", () => {
    if (getThemePref() === "system") applyTheme();
  });
}

export interface TermThemePreset {
  id: TermThemeId;
  name: string;
  cardBg: string;
  cardFg: string;
  cardCursor: string;
  xterm: ITheme;
}

export const TERM_THEMES: TermThemePreset[] = [
  {
    id: "base",
    name: "Base",
    cardBg: "#ffffff",
    cardFg: "#333333",
    cardCursor: "#555555",
    xterm: {
      background: "#ffffff",
      foreground: "#27272a",
      cursor: "#0a84ff",
      cursorAccent: "#ffffff",
      selectionBackground: "rgba(10, 132, 255, 0.22)",
      black: "#27272a",
      red: "#dc2626",
      green: "#16a34a",
      yellow: "#ca8a04",
      blue: "#2563eb",
      magenta: "#9333ea",
      cyan: "#0891b2",
      white: "#e4e4e7",
      brightBlack: "#71717a",
      brightRed: "#ef4444",
      brightGreen: "#22c55e",
      brightYellow: "#eab308",
      brightBlue: "#3b82f6",
      brightMagenta: "#a855f7",
      brightCyan: "#06b6d4",
      brightWhite: "#fafafa",
    },
  },
  {
    id: "dark",
    name: "Dark",
    cardBg: "#000000",
    cardFg: "#e4e4e7",
    cardCursor: "#e4e4e7",
    xterm: {
      background: "#121316",
      foreground: "#e4e4e7",
      cursor: "#0a84ff",
      cursorAccent: "#121316",
      selectionBackground: "rgba(10, 132, 255, 0.35)",
      black: "#3a3a3c",
      red: "#ff6b6b",
      green: "#32d74b",
      yellow: "#ffd60a",
      blue: "#64a8ff",
      magenta: "#bf5af2",
      cyan: "#64d2ff",
      white: "#e4e4e7",
      brightBlack: "#636366",
      brightRed: "#ff8a8a",
      brightGreen: "#5de374",
      brightYellow: "#ffe34d",
      brightBlue: "#8abcff",
      brightMagenta: "#d18cf5",
      brightCyan: "#8ee0ff",
      brightWhite: "#ffffff",
    },
  },
  {
    id: "solarized-light",
    name: "Solarized Light",
    cardBg: "#fdf6e3",
    cardFg: "#657b83",
    cardCursor: "#657b83",
    xterm: {
      background: "#fdf6e3",
      foreground: "#657b83",
      cursor: "#586e75",
      cursorAccent: "#fdf6e3",
      selectionBackground: "rgba(38, 139, 210, 0.24)",
      black: "#073642",
      red: "#dc322f",
      green: "#859900",
      yellow: "#b58900",
      blue: "#268bd2",
      magenta: "#d33682",
      cyan: "#2aa198",
      white: "#eee8d5",
      brightBlack: "#002b36",
      brightRed: "#cb4b16",
      brightGreen: "#586e75",
      brightYellow: "#657b83",
      brightBlue: "#839496",
      brightMagenta: "#6c71c4",
      brightCyan: "#93a1a1",
      brightWhite: "#fdf6e3",
    },
  },
  {
    id: "solarized-dark",
    name: "Solarized Dark",
    cardBg: "#00212b",
    cardFg: "#839496",
    cardCursor: "#839496",
    xterm: {
      background: "#002b36",
      foreground: "#839496",
      cursor: "#93a1a1",
      cursorAccent: "#002b36",
      selectionBackground: "rgba(38, 139, 210, 0.35)",
      black: "#073642",
      red: "#dc322f",
      green: "#859900",
      yellow: "#b58900",
      blue: "#268bd2",
      magenta: "#d33682",
      cyan: "#2aa198",
      white: "#eee8d5",
      brightBlack: "#586e75",
      brightRed: "#cb4b16",
      brightGreen: "#586e75",
      brightYellow: "#657b83",
      brightBlue: "#839496",
      brightMagenta: "#6c71c4",
      brightCyan: "#93a1a1",
      brightWhite: "#fdf6e3",
    },
  },
  {
    id: "dracula",
    name: "Dracula",
    cardBg: "#282a36",
    cardFg: "#f8f8f2",
    cardCursor: "#bd93f9",
    xterm: {
      background: "#282a36",
      foreground: "#f8f8f2",
      cursor: "#f8f8f2",
      cursorAccent: "#282a36",
      selectionBackground: "rgba(68, 71, 90, 0.75)",
      black: "#21222c",
      red: "#ff5555",
      green: "#50fa7b",
      yellow: "#f1fa8c",
      blue: "#bd93f9",
      magenta: "#ff79c6",
      cyan: "#8be9fd",
      white: "#f8f8f2",
      brightBlack: "#6272a4",
      brightRed: "#ff6e6e",
      brightGreen: "#69ff94",
      brightYellow: "#ffffa5",
      brightBlue: "#d6acff",
      brightMagenta: "#ff92df",
      brightCyan: "#a4ffff",
      brightWhite: "#ffffff",
    },
  },
  {
    id: "ocean",
    name: "Ocean",
    cardBg: "#2255c4",
    cardFg: "#ffffff",
    cardCursor: "#ffffff",
    xterm: {
      background: "#1c2b48",
      foreground: "#f1f5f9",
      cursor: "#60a5fa",
      cursorAccent: "#1c2b48",
      selectionBackground: "rgba(96, 165, 250, 0.35)",
      black: "#1e293b",
      red: "#f87171",
      green: "#4ade80",
      yellow: "#facc15",
      blue: "#60a5fa",
      magenta: "#c084fc",
      cyan: "#38bdf8",
      white: "#e2e8f0",
      brightBlack: "#475569",
      brightRed: "#fca5a5",
      brightGreen: "#86efac",
      brightYellow: "#fde047",
      brightBlue: "#93c5fd",
      brightMagenta: "#d8b4fe",
      brightCyan: "#7dd3fc",
      brightWhite: "#ffffff",
    },
  },
];

export const DEFAULT_TERM_SETTINGS: TermSettings = {
  fontSize: 12,
  themeId: "dark",
  rightClickPaste: false,
  mouseWheelSignal: false,
  copyOnSelect: false,
  cursorBlink: false,
  cursorStyle: "block",
  optionInsertPaste: false,
  dangerCommands: "",
};

export function getTermSettings(): TermSettings {
  try {
    const raw = localStorage.getItem(TERM_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_TERM_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<TermSettings>;
    return {
      ...DEFAULT_TERM_SETTINGS,
      ...parsed,
      fontSize:
        typeof parsed.fontSize === "number" && parsed.fontSize >= 10 && parsed.fontSize <= 28
          ? parsed.fontSize
          : DEFAULT_TERM_SETTINGS.fontSize,
    };
  } catch {
    return { ...DEFAULT_TERM_SETTINGS };
  }
}

export function saveTermSettings(next: TermSettings) {
  localStorage.setItem(TERM_SETTINGS_KEY, JSON.stringify(next));
}

export function getHostThemes(): Record<string, TermThemeId> {
  try {
    const raw = localStorage.getItem(HOST_THEMES_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, TermThemeId>;
  } catch {
    return {};
  }
}

export function saveHostThemes(map: Record<string, TermThemeId>) {
  localStorage.setItem(HOST_THEMES_KEY, JSON.stringify(map));
}

export function getTermThemePreset(id?: TermThemeId): TermThemePreset {
  return TERM_THEMES.find((t) => t.id === id) ?? TERM_THEMES[1];
}
