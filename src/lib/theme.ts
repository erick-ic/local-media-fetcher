export type AccentPresetId =
  | "ink"
  | "apple"
  | "indigo"
  | "violet"
  | "klein"
  | "emerald"
  | "cyan"
  | "orange"
  | "pink"
  | "rose"
  | "slate";

export type AccentId = AccentPresetId | "custom";
export type ColorMode = "light" | "dark" | "system";

export interface ThemePreset {
  id: AccentPresetId;
  label: string;
  inspiration: string;
  lightSwatch: string;
  darkSwatch: string;
  lightRgb: string;
  darkRgb: string;
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: "ink",
    label: "极简黑白",
    inspiration: "Vercel / Framer",
    lightSwatch: "#18181b",
    darkSwatch: "#f4f4f5",
    lightRgb: "24, 24, 27",
    darkRgb: "244, 244, 245",
  },
  {
    id: "apple",
    label: "经典系统蓝",
    inspiration: "Apple HIG",
    lightSwatch: "#007aff",
    darkSwatch: "#0a84ff",
    lightRgb: "0, 122, 255",
    darkRgb: "10, 132, 255",
  },
  {
    id: "indigo",
    label: "线性靛紫",
    inspiration: "Linear / Stripe",
    lightSwatch: "#5e6ad2",
    darkSwatch: "#747fe0",
    lightRgb: "94, 106, 210",
    darkRgb: "116, 127, 224",
  },
  {
    id: "violet",
    label: "矢量电光紫",
    inspiration: "Figma / Framer",
    lightSwatch: "#7c3aed",
    darkSwatch: "#8b5cf6",
    lightRgb: "124, 58, 237",
    darkRgb: "139, 92, 246",
  },
  {
    id: "klein",
    label: "克莱因深蓝",
    inspiration: "Arc / Raycast",
    lightSwatch: "#2563eb",
    darkSwatch: "#3b82f6",
    lightRgb: "37, 99, 235",
    darkRgb: "59, 130, 246",
  },
  {
    id: "emerald",
    label: "薄荷碧青",
    inspiration: "Supabase / Tailwind",
    lightSwatch: "#10b981",
    darkSwatch: "#34d399",
    lightRgb: "16, 185, 129",
    darkRgb: "52, 211, 153",
  },
  {
    id: "cyan",
    label: "赛博青蓝",
    inspiration: "Tailwind / Webflow",
    lightSwatch: "#06b6d4",
    darkSwatch: "#22d3ee",
    lightRgb: "6, 182, 212",
    darkRgb: "34, 211, 238",
  },
  {
    id: "orange",
    label: "爱马仕暖橙",
    inspiration: "Raycast / Blender",
    lightSwatch: "#f97316",
    darkSwatch: "#fb923c",
    lightRgb: "249, 115, 22",
    darkRgb: "251, 146, 60",
  },
  {
    id: "pink",
    label: "霓虹洋红",
    inspiration: "Figma / Dribbble",
    lightSwatch: "#ec4899",
    darkSwatch: "#f472b6",
    lightRgb: "236, 72, 153",
    darkRgb: "244, 114, 182",
  },
  {
    id: "rose",
    label: "珊瑚朱红",
    inspiration: "Figma Coral / Asana",
    lightSwatch: "#f43f5e",
    darkSwatch: "#fb7185",
    lightRgb: "244, 63, 94",
    darkRgb: "251, 113, 133",
  },
  {
    id: "slate",
    label: "冷调岩灰",
    inspiration: "macOS Pro / Notion",
    lightSwatch: "#475569",
    darkSwatch: "#94a3b8",
    lightRgb: "71, 85, 105",
    darkRgb: "148, 163, 184",
  },
];

export const DEFAULT_ACCENT: AccentId = "apple";
export const DEFAULT_CUSTOM_HEX = "#007aff";
export const DEFAULT_COLOR_MODE: ColorMode = "light";

export const ACCENT_STORAGE_KEY = "lmf-accent";
export const CUSTOM_ACCENT_STORAGE_KEY = "lmf-accent-custom";
export const COLOR_MODE_STORAGE_KEY = "lmf-color-mode";

const CUSTOM_CSS_VARS = [
  "--accent",
  "--accent-light",
  "--accent-dark",
  "--accent-rgb",
  "--accent-secondary-rgb",
  "--accent-on",
];

export function isAccentPresetId(value: string | null): value is AccentPresetId {
  return THEME_PRESETS.some((preset) => preset.id === value);
}

export function isAccentId(value: string | null): value is AccentId {
  return value === "custom" || isAccentPresetId(value);
}

export function isColorMode(value: string | null): value is ColorMode {
  return value === "light" || value === "dark" || value === "system";
}

export function normalizeHexColor(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  const match = trimmed.match(/^#?([0-9a-fA-F]{6})$/);
  return match ? `#${match[1].toLowerCase()}` : null;
}

/** 根据 HEX 计算三阶光学色阶与自适应反色 */
export function computeCustomAccentTokens(hex: string) {
  const normalized = normalizeHexColor(hex) ?? DEFAULT_CUSTOM_HEX;
  const clean = normalized.slice(1);
  const r = parseInt(clean.substring(0, 2), 16);
  const g = parseInt(clean.substring(2, 4), 16);
  const b = parseInt(clean.substring(4, 6), 16);

  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const toHex = (nr: number, ng: number, nb: number) =>
    `#${[nr, ng, nb].map((x) => clamp(x).toString(16).padStart(2, "0")).join("")}`;

  const light = toHex(
    r + (255 - r) * 0.16,
    g + (255 - g) * 0.16,
    b + (255 - b) * 0.16
  );
  const dark = toHex(r * 0.84, g * 0.84, b * 0.84);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

  return {
    hex: normalized,
    light,
    dark,
    rgb: `${r}, ${g}, ${b}`,
    secondaryRgb: `${clamp(r + 25)}, ${clamp(g - 15)}, ${clamp(b + 35)}`,
    on: luminance > 0.78 ? "#09090b" : "#ffffff",
  };
}

/** 自定义取色器动态注入 CSS 变量（自动计算三阶色阶与文字反色） */
export function applyCustomAccent(hex: string) {
  if (typeof document === "undefined") return;
  const tokens = computeCustomAccentTokens(hex);
  const root = document.documentElement;
  root.setAttribute("data-accent", "custom");
  root.style.setProperty("--accent", tokens.hex);
  root.style.setProperty("--accent-light", tokens.light);
  root.style.setProperty("--accent-dark", tokens.dark);
  root.style.setProperty("--accent-rgb", tokens.rgb);
  root.style.setProperty("--accent-secondary-rgb", tokens.secondaryRgb);
  root.style.setProperty("--accent-on", tokens.on);
}

/** 切换预设主题色或自定义主题色 */
export function applyAccent(accent: AccentId, customHex?: string) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (accent === "custom") {
    applyCustomAccent(customHex || DEFAULT_CUSTOM_HEX);
    return;
  }
  for (const prop of CUSTOM_CSS_VARS) {
    root.style.removeProperty(prop);
  }
  root.setAttribute("data-accent", accent);
}

/** 解析当前生效的明暗模式并写入 html[data-theme]（切换瞬间禁用过渡，防止控件异步闪烁） */
export function applyColorMode(mode: ColorMode): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  const resolved: "light" | "dark" =
    mode === "system"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : mode;
  const root = document.documentElement;
  const prev = root.getAttribute("data-theme");
  if (prev !== resolved) {
    root.classList.add("theme-switching");
    root.setAttribute("data-theme", resolved);
    void root.offsetHeight;
    window.requestAnimationFrame(() => {
      root.classList.remove("theme-switching");
    });
  } else {
    root.setAttribute("data-theme", resolved);
  }
  return resolved;
}
