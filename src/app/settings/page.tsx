"use client";

import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Check,
  FolderOpen,
  Gauge,
  Globe,
  Monitor,
  Moon,
  Palette,
  Pipette,
  RefreshCw,
  Settings2,
  Sun,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ACCENT_STORAGE_KEY,
  applyAccent,
  applyColorMode,
  COLOR_MODE_STORAGE_KEY,
  computeCustomAccentTokens,
  CUSTOM_ACCENT_STORAGE_KEY,
  DEFAULT_ACCENT,
  DEFAULT_COLOR_MODE,
  DEFAULT_CUSTOM_HEX,
  isAccentId,
  isColorMode,
  normalizeHexColor,
  THEME_PRESETS,
  type AccentId,
  type ColorMode,
} from "@/lib/theme";
import {
  DEFAULT_NETWORK_SETTINGS,
  NETWORK_STORAGE_KEY,
  type NetworkSettings,
} from "@/lib/platforms";
import {
  clampDownloadSettings,
  DEFAULT_DOWNLOAD_SETTINGS,
  DOWNLOAD_SETTINGS_STORAGE_KEY,
  type DownloadSettings,
  type OrganizeBy,
  type TranscodeMode,
} from "@/lib/settings";

interface HealthInfo {
  ok: boolean;
  ytdlp: boolean;
  ffmpeg: boolean;
  ytdlpVersion?: string | null;
  ffmpegVersion?: string | null;
  videotoolbox?: boolean;
  downloadsDir?: string;
  homeDir?: string;
  platform?: string;
}

function isValidProxyInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "socks5:" ||
      parsed.protocol === "socks5h:"
    );
  } catch {
    return false;
  }
}

function isValidCustomDirInput(raw: string, homeDir?: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (trimmed === "~" || trimmed.includes("..")) return false;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return trimmed.length > 2;
  }
  if (homeDir) {
    const normInput = trimmed.replace(/\\/g, "/").toLowerCase();
    const normHome = homeDir.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    return normInput.startsWith(`${normHome}/`) && normInput.length > normHome.length + 1;
  }
  return true;
}

const TRANSCODE_OPTIONS: {
  value: TranscodeMode;
  label: string;
  desc: string;
}[] = [
  {
    value: "mac-compat",
    label: "QuickTime 兼容",
    desc: "macOS 下优先无损重封装，必要时硬件转码 H.264；其他系统自动跳过重编码",
  },
  {
    value: "remux-only",
    label: "仅无损重封装",
    desc: "仅将 HEVC hev1 秒级无损改为 hvc1，绝不触发有损重编码",
  },
  {
    value: "original",
    label: "保留原始流",
    desc: "零转码直出，适合 IINA / VLC / PotPlayer，速度最快且零 CPU 占用",
  },
];

const ORGANIZE_OPTIONS: { value: OrganizeBy; label: string }[] = [
  { value: "flat", label: "不分类（平铺）" },
  { value: "type", label: "按音视频 (Video / Audio)" },
  { value: "platform", label: "按平台分目录" },
];

const RATE_LIMIT_OPTIONS = [
  { value: "", label: "不限速" },
  { value: "2M", label: "2 MB/s" },
  { value: "5M", label: "5 MB/s" },
  { value: "10M", label: "10 MB/s" },
  { value: "20M", label: "20 MB/s" },
  { value: "50M", label: "50 MB/s" },
];

const COLOR_MODE_OPTIONS: {
  value: ColorMode;
  label: string;
  icon: typeof Sun;
}[] = [
  { value: "light", label: "浅色", icon: Sun },
  { value: "dark", label: "深色", icon: Moon },
  { value: "system", label: "跟随系统", icon: Monitor },
];

export default function SettingsPage() {
  const [accent, setAccent] = useState<AccentId>(DEFAULT_ACCENT);
  const [customHex, setCustomHex] = useState<string>(DEFAULT_CUSTOM_HEX);
  const [colorMode, setColorMode] = useState<ColorMode>(DEFAULT_COLOR_MODE);
  const [resolvedDark, setResolvedDark] = useState<boolean>(false);

  const [network, setNetwork] = useState<NetworkSettings>(
    DEFAULT_NETWORK_SETTINGS
  );
  const [download, setDownload] = useState<DownloadSettings>(
    DEFAULT_DOWNLOAD_SETTINGS
  );
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const colorInputRef = useRef<HTMLInputElement | null>(null);

  const loadHealth = useCallback(async () => {
    setHealthLoading(true);
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      setHealth((await res.json()) as HealthInfo);
    } catch {
      setHealth({ ok: false, ytdlp: false, ffmpeg: false });
    } finally {
      setHealthLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  useEffect(() => {
    try {
      const savedMode = localStorage.getItem(COLOR_MODE_STORAGE_KEY);
      const initialMode = isColorMode(savedMode) ? savedMode : DEFAULT_COLOR_MODE;
      setColorMode(initialMode);
      setResolvedDark(applyColorMode(initialMode) === "dark");

      const savedCustom =
        normalizeHexColor(localStorage.getItem(CUSTOM_ACCENT_STORAGE_KEY)) ??
        DEFAULT_CUSTOM_HEX;
      setCustomHex(savedCustom);

      const savedAccent = localStorage.getItem(ACCENT_STORAGE_KEY);
      const initialAccent = isAccentId(savedAccent) ? savedAccent : DEFAULT_ACCENT;
      setAccent(initialAccent);
      applyAccent(initialAccent, savedCustom);

      const savedNetworkRaw = localStorage.getItem(NETWORK_STORAGE_KEY);
      if (savedNetworkRaw) {
        const parsed = JSON.parse(savedNetworkRaw) as Partial<NetworkSettings>;
        setNetwork({
          cnDirect:
            typeof parsed.cnDirect === "boolean"
              ? parsed.cnDirect
              : DEFAULT_NETWORK_SETTINGS.cnDirect,
          proxyUrl:
            typeof parsed.proxyUrl === "string" ? parsed.proxyUrl : "",
        });
      }

      const savedDownloadRaw = localStorage.getItem(
        DOWNLOAD_SETTINGS_STORAGE_KEY
      );
      if (savedDownloadRaw) {
        setDownload(clampDownloadSettings(JSON.parse(savedDownloadRaw)));
      }
    } catch {
      // 隐私模式下忽略
    }
  }, []);

  // 跟随系统明暗变化
  useEffect(() => {
    if (colorMode !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      setResolvedDark(applyColorMode("system") === "dark");
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [colorMode]);

  const persistNetwork = (next: NetworkSettings) => {
    setNetwork(next);
    try {
      localStorage.setItem(NETWORK_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // 忽略
    }
  };

  const persistDownload = (patch: Partial<DownloadSettings>) => {
    setDownload((prev) => {
      const next = clampDownloadSettings({ ...prev, ...patch });
      try {
        localStorage.setItem(
          DOWNLOAD_SETTINGS_STORAGE_KEY,
          JSON.stringify(next)
        );
      } catch {
        // 忽略
      }
      return next;
    });
  };

  const selectColorMode = (next: ColorMode) => {
    setColorMode(next);
    setResolvedDark(applyColorMode(next) === "dark");
    try {
      localStorage.setItem(COLOR_MODE_STORAGE_KEY, next);
    } catch {
      // 忽略
    }
  };

  const selectAccent = (id: AccentId, hexOverride?: string) => {
    const hex = hexOverride ?? customHex;
    setAccent(id);
    applyAccent(id, hex);
    try {
      localStorage.setItem(ACCENT_STORAGE_KEY, id);
      if (id === "custom") {
        localStorage.setItem(CUSTOM_ACCENT_STORAGE_KEY, hex);
      }
    } catch {
      // 忽略
    }
  };

  const handleCustomHexChange = (nextHex: string) => {
    const normalized = normalizeHexColor(nextHex);
    if (!normalized) return;
    setCustomHex(normalized);
    selectAccent("custom", normalized);
  };

  const customTokens = computeCustomAccentTokens(customHex);
  const proxyValid = isValidProxyInput(network.proxyUrl ?? "");
  const customDirValid = isValidCustomDirInput(
    download.downloadDir,
    health?.homeDir
  );

  return (
    <main className="mx-auto w-full max-w-3xl px-5 pb-16 pt-6 sm:px-8">
      <header className="flex items-center justify-between">
        <Link
          href="/"
          className="glass-card inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11.5px] font-medium text-zinc-600 transition-colors hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          返回控制台
        </Link>
        <div className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          <Settings2 className="h-4 w-4 text-accent" />
          偏好设置
        </div>
      </header>

      {/* 外观与主题色（Liquid Glass） */}
      <section className="glass-card mt-6 rounded-[22px] p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-1.5 text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
              <Palette className="h-4 w-4 text-accent" />
              外观与主题色
            </h2>
            <p className="mt-1 text-[12px] leading-5 text-zinc-500 dark:text-zinc-400">
              Liquid Glass 光学材质与三阶动态色阶，明暗双模独立调校并实时联动环境光晕。
            </p>
          </div>
          <div
            role="group"
            aria-label="明暗模式"
            className="flex items-center rounded-full bg-zinc-200/70 p-0.5 dark:bg-white/[0.08]"
          >
            {COLOR_MODE_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const active = colorMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => selectColorMode(opt.value)}
                  className={`inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-all ${
                    active
                      ? "bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100"
                      : "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Halo Dot Swatch 11 款预设 + 第 12 项自定义取色 */}
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {THEME_PRESETS.map((preset) => {
            const active = accent === preset.id;
            const swatch = resolvedDark ? preset.darkSwatch : preset.lightSwatch;
            const rgb = resolvedDark ? preset.darkRgb : preset.lightRgb;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => selectAccent(preset.id)}
                className={`relative flex items-center gap-2.5 rounded-[11px] border px-3 py-2.5 text-left transition-all ${
                  active
                    ? "sidebar-item-active"
                    : "border-zinc-200/80 bg-white/75 hover:border-zinc-300 dark:border-white/10 dark:bg-white/[0.03] dark:hover:border-white/20"
                }`}
              >
                <span
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
                  style={{ backgroundColor: `rgba(${rgb}, 0.16)` }}
                >
                  <span
                    className="h-3 w-3 rounded-full shadow-sm"
                    style={{ backgroundColor: swatch }}
                  />
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={`block truncate text-[12px] font-medium ${
                      active
                        ? "text-accent"
                        : "text-zinc-800 dark:text-zinc-100"
                    }`}
                  >
                    {preset.label}
                  </span>
                  <span className="block truncate font-mono text-[9.5px] text-zinc-400 dark:text-zinc-500">
                    {preset.inspiration}
                  </span>
                </span>
                {active && (
                  <Check
                    className="h-3.5 w-3.5 shrink-0 text-accent"
                    strokeWidth={2.75}
                  />
                )}
              </button>
            );
          })}

          {/* 第 12 项：自定义自由取色（透明原生取色器锚定在色点位置，确保弹窗不偏移） */}
          <button
            type="button"
            onClick={() => {
              selectAccent("custom", customHex);
              colorInputRef.current?.click();
            }}
            className={`relative flex items-center gap-2.5 rounded-[11px] border px-3 py-2.5 text-left transition-all ${
              accent === "custom"
                ? "sidebar-item-active"
                : "border-zinc-200/80 bg-white/75 hover:border-zinc-300 dark:border-white/10 dark:bg-white/[0.03] dark:hover:border-white/20"
            }`}
          >
            <span
              className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
              style={{ backgroundColor: `rgba(${customTokens.rgb}, 0.16)` }}
            >
              <input
                ref={colorInputRef}
                type="color"
                value={customHex}
                onChange={(e) => handleCustomHexChange(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                aria-label="自定义主题色"
                className="pointer-events-none absolute inset-0 h-full w-full opacity-0"
              />
              <span
                className="flex h-3.5 w-3.5 items-center justify-center rounded-full shadow-sm"
                style={{ backgroundColor: customTokens.hex }}
              >
                <Pipette
                  className="h-2 w-2"
                  style={{ color: customTokens.on }}
                />
              </span>
            </span>
            <span className="min-w-0 flex-1">
              <span
                className={`block truncate text-[12px] font-medium ${
                  accent === "custom"
                    ? "text-accent"
                    : "text-zinc-800 dark:text-zinc-100"
                }`}
              >
                自定义取色
              </span>
              <span className="block truncate font-mono text-[9.5px] uppercase text-zinc-400 dark:text-zinc-500">
                {customTokens.hex}
              </span>
            </span>
            {accent === "custom" && (
              <Check
                className="h-3.5 w-3.5 shrink-0 text-accent"
                strokeWidth={2.75}
              />
            )}
          </button>
        </div>
      </section>

      {/* 光学材质实时预览 */}
      <section className="glass-card mt-4 rounded-[22px] p-5 sm:p-6">
        <div className="flex items-baseline justify-between">
          <h2 className="text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            实时预览
          </h2>
          <span className="font-mono text-[9.5px] tracking-[0.08em] text-zinc-400 dark:text-zinc-500">
            LIQUID GLASS PREVIEW
          </span>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <span className="btn-primary inline-flex h-9 items-center justify-center rounded-full px-4 text-[12px] font-semibold">
            立即下载
          </span>
          <span className="sidebar-item-active rounded-[11px] border px-3 py-2 text-[11px] font-medium">
            1080p MP4
          </span>
          <div className="min-w-[150px] flex-1">
            <div className="flex items-center justify-between font-mono text-[9.5px] text-zinc-400 dark:text-zinc-500">
              <span>下载中</span>
              <span>64%</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-zinc-200/70 dark:bg-white/10">
              <div className="accent-progress-fill h-full w-[64%] rounded-full" />
            </div>
          </div>
        </div>
      </section>

      {/* 下载与性能 */}
      <section className="glass-card mt-4 rounded-[22px] p-5 sm:p-6">
        <div className="flex items-baseline justify-between">
          <h2 className="flex items-center gap-1.5 text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            <Gauge className="h-4 w-4 text-accent" />
            下载与性能
          </h2>
          <span className="font-mono text-[9.5px] tracking-[0.08em] text-zinc-400 dark:text-zinc-500">
            QUEUE &amp; ENGINE
          </span>
        </div>
        <p className="mt-1 text-[12px] leading-5 text-zinc-500 dark:text-zinc-400">
          控制并发数、分片加速与视频兼容策略，在下载速度与设备稳定性之间取得平衡。
        </p>

        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="glass-subcard rounded-[11px] p-3.5">
            <p className="text-[12px] font-medium text-zinc-800 dark:text-zinc-100">
              最大同时下载数
            </p>
            <p className="mt-0.5 text-[10.5px] text-zinc-400 dark:text-zinc-500">
              超出自动进入排队，避免触发限流
            </p>
            <div className="mt-2.5 flex gap-1.5">
              {[1, 2, 3, 4].map((num) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => persistDownload({ maxConcurrency: num })}
                  className={`h-7 flex-1 rounded-[6px] border font-mono text-[11px] font-medium transition-all ${
                    download.maxConcurrency === num
                      ? "sidebar-item-active"
                      : "border-zinc-200/80 bg-white/80 text-zinc-600 hover:border-zinc-300 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:border-white/20"
                  }`}
                >
                  {num}
                </button>
              ))}
            </div>
          </div>

          <div className="glass-subcard rounded-[11px] p-3.5">
            <p className="text-[12px] font-medium text-zinc-800 dark:text-zinc-100">
              分片并发数
            </p>
            <p className="mt-0.5 text-[10.5px] text-zinc-400 dark:text-zinc-500">
              加速 B 站 / YouTube 分片流下载
            </p>
            <div className="mt-2.5 flex gap-1.5">
              {[1, 2, 4, 8].map((num) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => persistDownload({ concurrentFragments: num })}
                  className={`h-7 flex-1 rounded-[6px] border font-mono text-[11px] font-medium transition-all ${
                    download.concurrentFragments === num
                      ? "sidebar-item-active"
                      : "border-zinc-200/80 bg-white/80 text-zinc-600 hover:border-zinc-300 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:border-white/20"
                  }`}
                >
                  {num}
                </button>
              ))}
            </div>
          </div>

          <div className="glass-subcard rounded-[11px] p-3.5">
            <p className="text-[12px] font-medium text-zinc-800 dark:text-zinc-100">
              单任务限速
            </p>
            <p className="mt-0.5 text-[10.5px] text-zinc-400 dark:text-zinc-500">
              防止占满带宽影响其他应用
            </p>
            <select
              value={download.rateLimit}
              onChange={(e) => persistDownload({ rateLimit: e.target.value })}
              className="mt-2.5 h-7 w-full rounded-[6px] border border-zinc-200/80 bg-white/80 px-2 text-[11.5px] text-zinc-700 outline-none focus:border-accent dark:border-white/10 dark:bg-zinc-900/80 dark:text-zinc-200"
            >
              {RATE_LIMIT_OPTIONS.map((opt) => (
                <option key={opt.value || "none"} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* 转码策略 */}
        <div className="glass-subcard mt-3 rounded-[11px] p-3.5">
          <p className="text-[12px] font-medium text-zinc-800 dark:text-zinc-100">
            视频兼容转码策略
          </p>
          <div className="mt-2.5 grid gap-2 sm:grid-cols-3">
            {TRANSCODE_OPTIONS.map((opt) => {
              const active = download.transcodeMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => persistDownload({ transcodeMode: opt.value })}
                  className={`rounded-[6.5px] border p-2.5 text-left transition-all ${
                    active
                      ? "sidebar-item-active"
                      : "border-zinc-200/80 bg-white/80 hover:border-zinc-300 dark:border-white/10 dark:bg-white/[0.04] dark:hover:border-white/20"
                  }`}
                >
                  <p
                    className={`text-[11.5px] font-medium ${
                      active
                        ? "text-accent"
                        : "text-zinc-800 dark:text-zinc-100"
                    }`}
                  >
                    {opt.label}
                  </p>
                  <p className="mt-1 text-[10px] leading-4 text-zinc-500 dark:text-zinc-400">
                    {opt.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* 音频元数据嵌入 */}
        <div className="glass-subcard mt-3 flex items-center justify-between gap-4 rounded-[11px] px-4 py-3">
          <div className="min-w-0">
            <p className="text-[12.5px] font-medium text-zinc-800 dark:text-zinc-100">
              音频自动写入元数据与封面
            </p>
            <p className="mt-0.5 text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">
              下载音乐或纯音频时自动写入歌名、歌手、封面标签（汽水音乐同步导出 .lrc 歌词）。
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-label="音频自动写入元数据与封面"
            aria-checked={download.embedMetadata}
            onClick={() =>
              persistDownload({ embedMetadata: !download.embedMetadata })
            }
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-all ${
              download.embedMetadata
                ? "accent-switch-on"
                : "bg-zinc-300 dark:bg-zinc-700"
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                download.embedMetadata ? "translate-x-[22px]" : "translate-x-0.5"
              }`}
            />
          </button>
        </div>
      </section>

      {/* 存储与归档 */}
      <section className="glass-card mt-4 rounded-[22px] p-5 sm:p-6">
        <div className="flex items-baseline justify-between">
          <h2 className="flex items-center gap-1.5 text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            <FolderOpen className="h-4 w-4 text-accent" />
            存储与归档
          </h2>
          <span className="font-mono text-[9.5px] tracking-[0.08em] text-zinc-400 dark:text-zinc-500">
            STORAGE
          </span>
        </div>

        <div className="mt-4 space-y-3">
          <div className="glass-subcard rounded-[11px] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[12px] font-medium text-zinc-800 dark:text-zinc-100">
                自定义下载根目录
              </p>
              {download.downloadDir && (
                <button
                  type="button"
                  onClick={() => persistDownload({ downloadDir: "" })}
                  className="text-[10.5px] font-medium text-accent hover:underline"
                >
                  恢复默认 ~/Downloads
                </button>
              )}
            </div>
            <input
              value={download.downloadDir}
              onChange={(e) => persistDownload({ downloadDir: e.target.value })}
              placeholder={health?.downloadsDir || "~/Downloads"}
              spellCheck={false}
              className={`mt-2 h-9 w-full rounded-xl border bg-white/80 px-3 font-mono text-[11.5px] text-zinc-800 outline-none placeholder:text-zinc-400 dark:bg-zinc-900/60 dark:text-zinc-100 dark:placeholder:text-zinc-500 ${
                customDirValid
                  ? "border-zinc-200/80 focus:border-accent dark:border-white/10"
                  : "border-amber-400 focus:border-amber-500 dark:border-amber-500/60"
              }`}
            />
            {!customDirValid ? (
              <p className="mt-1.5 flex items-center gap-1 text-[10.5px] text-amber-600 dark:text-amber-400">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                路径需位于用户主目录内（如 ~/Movies/Media）且不能含 ..，否则将自动回退至 ~/Downloads
              </p>
            ) : (
              <p className="mt-1.5 text-[10.5px] text-zinc-400 dark:text-zinc-500">
                留空则默认存入 ~/Downloads。为保障系统安全，仅允许配置用户主目录（~）内的子目录。
              </p>
            )}
          </div>

          <div className="glass-subcard rounded-[11px] p-3.5">
            <p className="text-[12px] font-medium text-zinc-800 dark:text-zinc-100">
              子目录自动归档
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              {ORGANIZE_OPTIONS.map((opt) => {
                const active = download.organizeBy === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => persistDownload({ organizeBy: opt.value })}
                    className={`rounded-full border px-3 py-1.5 text-[11px] font-medium transition-all ${
                      active
                        ? "sidebar-item-active"
                        : "border-zinc-200/80 bg-white/80 text-zinc-600 hover:border-zinc-300 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:border-white/20"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* 网络分流 */}
      <section className="glass-card mt-4 rounded-[22px] p-5 sm:p-6">
        <div className="flex items-baseline justify-between">
          <h2 className="flex items-center gap-1.5 text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            <Globe className="h-4 w-4 text-accent" />
            网络分流
          </h2>
          <span className="font-mono text-[9.5px] tracking-[0.08em] text-zinc-400 dark:text-zinc-500">
            NETWORK ROUTING
          </span>
        </div>
        <p className="mt-1 text-[12px] leading-5 text-zinc-500 dark:text-zinc-400">
          解析与下载时根据链接域名自动分流，无需手动切换国内 / 国际模式。
        </p>

        <div className="glass-subcard mt-4 flex items-center justify-between gap-4 rounded-[11px] px-4 py-3.5">
          <div className="min-w-0">
            <p className="text-[12.5px] font-medium text-zinc-800 dark:text-zinc-100">
              国内平台强制直连
            </p>
            <p className="mt-0.5 text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">
              Bilibili、小红书等国内站点自动绕过代理，避免风控、地区限制或绕路限速。
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-label="国内平台强制直连"
            aria-checked={network.cnDirect}
            onClick={() =>
              persistNetwork({ ...network, cnDirect: !network.cnDirect })
            }
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-all ${
              network.cnDirect
                ? "accent-switch-on"
                : "bg-zinc-300 dark:bg-zinc-700"
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                network.cnDirect ? "translate-x-[22px]" : "translate-x-0.5"
              }`}
            />
          </button>
        </div>

        <div className="glass-subcard mt-3 rounded-[11px] p-3.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12px] font-medium text-zinc-800 dark:text-zinc-100">
              国际平台自定义代理（可选）
            </p>
            {network.proxyUrl && (
              <button
                type="button"
                onClick={() => persistNetwork({ ...network, proxyUrl: "" })}
                className="text-[10.5px] font-medium text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200"
              >
                清除
              </button>
            )}
          </div>
          <input
            value={network.proxyUrl ?? ""}
            onChange={(e) =>
              persistNetwork({ ...network, proxyUrl: e.target.value })
            }
            placeholder="例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7890（留空则跟随系统代理）"
            spellCheck={false}
            className={`mt-2 h-9 w-full rounded-[6.5px] border bg-white/80 px-3 font-mono text-[11.5px] text-zinc-800 outline-none placeholder:text-zinc-400 dark:bg-zinc-900/60 dark:text-zinc-100 dark:placeholder:text-zinc-500 ${
              proxyValid
                ? "border-zinc-200/80 focus:border-accent dark:border-white/10"
                : "border-amber-400 focus:border-amber-500 dark:border-amber-500/60"
            }`}
          />
          {!proxyValid && (
            <p className="mt-1.5 flex items-center gap-1 text-[10.5px] text-amber-600 dark:text-amber-400">
              <AlertTriangle className="h-3 w-3 shrink-0" />
              需包含协议头，如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7890（当前格式无效，暂不生效）
            </p>
          )}
        </div>
      </section>

      {/* 本地引擎诊断 */}
      <section className="glass-card mt-4 rounded-[22px] p-5 sm:p-6">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-1.5 text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            <Activity className="h-4 w-4 text-accent" />
            本地引擎诊断
          </h2>
          <button
            type="button"
            onClick={() => void loadHealth()}
            disabled={healthLoading}
            className="inline-flex items-center gap-1 rounded-full border border-zinc-200/80 bg-white/80 px-2.5 py-1 text-[10.5px] font-medium text-zinc-600 transition-colors hover:border-zinc-300 dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-300 dark:hover:border-white/20 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3 w-3 ${healthLoading ? "animate-spin" : ""}`}
            />
            刷新检测
          </button>
        </div>

        <div className="mt-3.5 grid gap-2.5 sm:grid-cols-3">
          <div className="glass-subcard rounded-[11px] p-3">
            <p className="font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
              YT-DLP
            </p>
            <p className="mt-1 truncate font-mono text-[12px] font-medium text-zinc-800 dark:text-zinc-100">
              {health?.ytdlpVersion || (health ? "未安装" : "检测中…")}
            </p>
          </div>
          <div className="glass-subcard rounded-[11px] p-3">
            <p className="font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
              FFMPEG
            </p>
            <p className="mt-1 truncate font-mono text-[12px] font-medium text-zinc-800 dark:text-zinc-100">
              {health?.ffmpegVersion
                ? health.ffmpegVersion
                    .replace(/^ffmpeg version\s+/i, "")
                    .split(" ")[0]
                : health
                  ? "未安装"
                  : "检测中…"}
            </p>
          </div>
          <div className="glass-subcard rounded-[11px] p-3">
            <p className="font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
              HARDWARE
            </p>
            <p className="mt-1 truncate font-mono text-[12px] font-medium text-zinc-800 dark:text-zinc-100">
              {health?.platform === "darwin"
                ? health.videotoolbox
                  ? "VideoToolbox 可用"
                  : "仅软编码"
                : health?.platform || "检测中…"}
            </p>
          </div>
        </div>
      </section>
    </main>
  );
}
