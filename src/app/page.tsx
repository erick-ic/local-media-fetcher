"use client";

import Link from "next/link";
import {
  AlertTriangle,
  ArrowDownToLine,
  Check,
  ClipboardPaste,
  Clock,
  Copy,
  FolderOpen,
  Globe,
  Info,
  Layers,
  Link2,
  ListChecks,
  Loader2,
  Lock,
  MapPin,
  Moon,
  Play,
  RefreshCw,
  Repeat,
  ScanSearch,
  Scissors,
  Settings2,
  Square,
  Subtitles,
  Sun,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import {
  DEFAULT_NETWORK_SETTINGS,
  extractUrlFromText,
  extractUrlsWithStats,
  isLikelyPlaylistUrl,
  matchPlatformByUrl,
  NETWORK_STORAGE_KEY,
  PLATFORM_RULES,
  type NetworkSettings,
  type PlatformRegion,
  type PlatformRule,
} from "@/lib/platforms";
import {
  clampDownloadSettings,
  DEFAULT_DOWNLOAD_SETTINGS,
  DOWNLOAD_SETTINGS_STORAGE_KEY,
  type DownloadSettings,
} from "@/lib/settings";
import {
  ACCENT_STORAGE_KEY,
  applyAccent,
  applyColorMode,
  COLOR_MODE_STORAGE_KEY,
  CUSTOM_ACCENT_STORAGE_KEY,
  DEFAULT_ACCENT,
  DEFAULT_COLOR_MODE,
  DEFAULT_CUSTOM_HEX,
  isAccentId,
  isColorMode,
  normalizeHexColor,
} from "@/lib/theme";
import type {
  ClipRange,
  DirectDownload,
  MediaEntryItem,
  PreviewMediaInfo,
  SubtitleOption,
  SubtitlePreference,
} from "@/lib/extractors/types";

type CookieSource = "none" | "chrome" | "edge" | "firefox" | "safari";
type TaskStatus =
  | "queued"
  | "downloading"
  | "merging"
  | "done"
  | "error"
  | "canceled";

interface Preset {
  key: string;
  label: string;
  height?: number | null;
  size?: string | null;
  available: boolean;
  ext?: string | null;
  bitrate?: number | null;
  kind?: "video" | "audio";
}

interface MediaInfo {
  sourceUrl: string;
  normalizedUrl?: string;
  id: string;
  title: string;
  thumbnail: string | null;
  duration: string;
  durationSeconds: number | null;
  extractor: string;
  platformId?: string | null;
  region?: PlatformRegion;
  uploader: string | null;
  webpageUrl: string;
  presets: Preset[];
  audioOnly?: boolean;
  directDownload?: DirectDownload | null;
  preview?: PreviewMediaInfo | null;
  subtitles?: SubtitleOption[];
  entries?: MediaEntryItem[];
  isPlaylist?: boolean;
  hint?: string | null;
}

interface BatchPreview {
  status: "parsing" | "ready" | "error";
  media?: MediaInfo;
  error?: string;
}

interface DownloadTask {
  id: string;
  sourceKey: string;
  url: string;
  title: string;
  thumbnail: string | null;
  format: string;
  formatLabel: string;
  status: TaskStatus;
  progress: number;
  speed: string;
  eta: string;
  filePath?: string;
  missing?: boolean;
  error?: string;
  errorLog?: string;
  platformLabel?: string | null;
  direct?: DirectDownload | null;
  createdAt?: number;
}

interface TaskStreamPayload {
  type: "snapshot" | "upsert" | "remove" | "clear";
  tasks?: DownloadTask[];
  task?: DownloadTask;
  taskId?: string;
}

interface HealthState {
  ok: boolean;
  ytdlp: boolean;
  ffmpeg: boolean;
  ytdlpVersion?: string | null;
  ffmpegVersion?: string | null;
  videotoolbox?: boolean;
  downloadsDir?: string;
  platform?: string;
  installCommand?: string;
}

const TASKS_STORAGE_KEY = "lmf-tasks";
const COOKIE_STORAGE_KEY = "lmf-cookie";

const DEFAULT_PRESETS: Preset[] = [
  { key: "best", label: "最佳画质 MP4", size: null, available: true },
  { key: "720p", label: "720p MP4", size: null, available: true },
  { key: "mp3", label: "仅音频 MP3", size: null, available: true },
];

const BATCH_FORMAT_OPTIONS = [
  { key: "best", label: "最佳画质 MP4" },
  { key: "1080p", label: "1080p MP4" },
  { key: "720p", label: "720p MP4" },
  { key: "audio:ba", label: "原始音频" },
  { key: "mp3", label: "仅音频 MP3" },
];

const MAC_COOKIE_OPTIONS: { value: CookieSource; label: string }[] = [
  { value: "none", label: "关闭" },
  { value: "chrome", label: "Chrome" },
  { value: "safari", label: "Safari" },
];

const WIN_COOKIE_OPTIONS: { value: CookieSource; label: string }[] = [
  { value: "none", label: "关闭" },
  { value: "edge", label: "Edge" },
  { value: "chrome", label: "Chrome" },
  { value: "firefox", label: "Firefox" },
];

const GLOBAL_PLATFORMS = PLATFORM_RULES.filter(
  (platform) => platform.region === "global"
);
const CN_PLATFORMS = PLATFORM_RULES.filter(
  (platform) => platform.region === "cn"
);

function isPersistedTask(value: unknown): value is DownloadTask {
  if (!value || typeof value !== "object") return false;
  const task = value as Record<string, unknown>;
  return (
    typeof task.id === "string" &&
    typeof task.sourceKey === "string" &&
    typeof task.url === "string" &&
    typeof task.title === "string" &&
    (task.thumbnail === null || typeof task.thumbnail === "string") &&
    typeof task.format === "string" &&
    typeof task.formatLabel === "string" &&
    typeof task.status === "string" &&
    ["queued", "downloading", "merging", "done", "error", "canceled"].includes(
      task.status
    ) &&
    typeof task.progress === "number" &&
    typeof task.speed === "string" &&
    typeof task.eta === "string"
  );
}

function readNetworkSettings(): NetworkSettings {
  try {
    const raw = localStorage.getItem(NETWORK_STORAGE_KEY);
    if (!raw) return DEFAULT_NETWORK_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<NetworkSettings>;
    return {
      cnDirect:
        typeof parsed.cnDirect === "boolean"
          ? parsed.cnDirect
          : DEFAULT_NETWORK_SETTINGS.cnDirect,
      proxyUrl: typeof parsed.proxyUrl === "string" ? parsed.proxyUrl : "",
    };
  } catch {
    return DEFAULT_NETWORK_SETTINGS;
  }
}

function readDownloadSettings(): DownloadSettings {
  try {
    const raw = localStorage.getItem(DOWNLOAD_SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_DOWNLOAD_SETTINGS;
    return clampDownloadSettings(JSON.parse(raw));
  } catch {
    return DEFAULT_DOWNLOAD_SETTINGS;
  }
}

function readErrorMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object" && "message" in payload) {
    const message = (payload as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return fallback;
}

function isActiveStatus(status: TaskStatus): boolean {
  return status === "queued" || status === "downloading" || status === "merging";
}

function parseClipTimestampSeconds(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d{1,5}(?::[0-5]\d){0,2}$/.test(trimmed)) return Number.NaN;
  const parts = trimmed.split(":").map(Number);
  return parts.reduce((acc, part) => acc * 60 + part, 0);
}

function formatClipClock(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatClipSpan(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hours > 0) {
    return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
  }
  if (minutes > 0) {
    return secs > 0 ? `${minutes} 分 ${secs} 秒` : `${minutes} 分钟`;
  }
  return `${secs} 秒`;
}

function scaleEstimatedSize(
  sizeLabel: string | null | undefined,
  ratio: number
): string | null {
  if (!sizeLabel || !Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) {
    return sizeLabel ?? null;
  }
  const match = sizeLabel.match(/^~?([\d.]+)\s*(KB|MB|GB)$/i);
  if (!match) return sizeLabel;
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value) || value <= 0) return sizeLabel;

  const unit = match[2].toUpperCase();
  const bytes =
    unit === "GB"
      ? value * 1024 * 1024 * 1024
      : unit === "MB"
        ? value * 1024 * 1024
        : value * 1024;
  const scaled = bytes * ratio;

  if (scaled >= 1024 * 1024 * 1024) {
    return `~${(scaled / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (scaled >= 100 * 1024 * 1024) {
    return `~${Math.round(scaled / (1024 * 1024))} MB`;
  }
  if (scaled >= 1024 * 1024) {
    return `~${(scaled / (1024 * 1024)).toFixed(1)} MB`;
  }
  const kb = Math.max(1, Math.round(scaled / 1024));
  return `~${kb} KB`;
}

function validateClipInputs(
  start: string,
  end: string,
  totalDurationSeconds?: number | null
): {
  valid: boolean;
  error: string | null;
  preview: string | null;
  spanSeconds: number | null;
} {
  const startSec = parseClipTimestampSeconds(start);
  const endSec = parseClipTimestampSeconds(end);
  if (Number.isNaN(startSec) || Number.isNaN(endSec)) {
    return {
      valid: false,
      error: "时间格式请使用 分:秒（如 01:20）或纯秒数（如 80）",
      preview: null,
      spanSeconds: null,
    };
  }
  if (startSec === null && endSec === null) {
    return { valid: true, error: null, preview: null, spanSeconds: null };
  }
  if (
    totalDurationSeconds &&
    startSec !== null &&
    startSec >= totalDurationSeconds
  ) {
    return {
      valid: false,
      error: `开始时间不能超过视频总时长（${formatClipClock(totalDurationSeconds)}）`,
      preview: null,
      spanSeconds: null,
    };
  }
  const effectiveStart = startSec ?? 0;
  if (endSec !== null && endSec <= effectiveStart) {
    return {
      valid: false,
      error: "结束时间必须晚于开始时间",
      preview: null,
      spanSeconds: null,
    };
  }

  const startText = formatClipClock(effectiveStart);
  if (endSec !== null) {
    const clampedEnd =
      totalDurationSeconds && endSec > totalDurationSeconds
        ? totalDurationSeconds
        : endSec;
    const span = Math.max(0, clampedEnd - effectiveStart);
    const exceedNote =
      totalDurationSeconds && endSec > totalDurationSeconds
        ? `（已按总时长 ${formatClipClock(totalDurationSeconds)} 截断）`
        : "";
    return {
      valid: true,
      error: null,
      preview: `${startText} → ${formatClipClock(clampedEnd)} · 共 ${formatClipSpan(span)}${exceedNote}`,
      spanSeconds: span,
    };
  }

  if (totalDurationSeconds && totalDurationSeconds > effectiveStart) {
    const span = totalDurationSeconds - effectiveStart;
    return {
      valid: true,
      error: null,
      preview: `${startText} → ${formatClipClock(totalDurationSeconds)} · 共 ${formatClipSpan(span)}`,
      spanSeconds: span,
    };
  }

  return {
    valid: true,
    error: null,
    preview: `${startText} → 结尾`,
    spanSeconds: null,
  };
}

function persistTasksNow(list: DownloadTask[]) {
  try {
    if (list.length === 0) {
      localStorage.removeItem(TASKS_STORAGE_KEY);
    } else {
      localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(list));
    }
  } catch {
    // 隐私模式或存储不足时忽略
  }
}

function mergeServerWithLocalTasks(
  serverTasks: DownloadTask[],
  localTasks: DownloadTask[]
): DownloadTask[] {
  const serverIds = new Set(serverTasks.map((t) => t.id));
  const localHistory = localTasks
    .filter((t) => !serverIds.has(t.id))
    .map((t) =>
      isActiveStatus(t.status)
        ? {
            ...t,
            status: "error" as const,
            error: "服务曾重启导致任务中断，可点击重试",
            speed: "",
            eta: "",
          }
        : t
    );
  return [...serverTasks, ...localHistory].slice(0, 150);
}

export default function Home() {
  const [health, setHealth] = useState<HealthState | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [cookie, setCookie] = useState<CookieSource>("none");
  const [network, setNetwork] = useState<NetworkSettings>(
    DEFAULT_NETWORK_SETTINGS
  );
  const [downloadSettings, setDownloadSettings] = useState<DownloadSettings>(
    DEFAULT_DOWNLOAD_SETTINGS
  );
  const [input, setInput] = useState("");
  const [includePlaylist, setIncludePlaylist] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [media, setMedia] = useState<MediaInfo | null>(null);
  const [selectedFormat, setSelectedFormat] = useState<string>("best");

  // 片段截取 & 字幕选项
  const [clipStart, setClipStart] = useState("");
  const [clipEnd, setClipEnd] = useState("");
  const [subMode, setSubMode] = useState<"none" | "srt" | "embed">("none");
  const [subLang, setSubLang] = useState("");

  // 下载前在线预览与片段试播
  const [showPreviewPlayer, setShowPreviewPlayer] = useState(false);
  const [previewError, setPreviewError] = useState(false);
  const [clipLooping, setClipLooping] = useState(false);
  const previewPlayerRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(
    null
  );
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  // 合集/分 P 勾选
  const [selectedEntryIds, setSelectedEntryIds] = useState<string[]>([]);

  // 批量链接模式
  const [batchUrls, setBatchUrls] = useState<string[]>([]);
  const [batchPreviews, setBatchPreviews] = useState<
    Record<string, BatchPreview>
  >({});
  const [batchDedupCount, setBatchDedupCount] = useState(0);
  const [batchFormat, setBatchFormat] = useState("best");
  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const batchUrlsRef = useRef<string[]>([]);
  const batchPreviewsRef = useRef<Record<string, BatchPreview>>({});
  const batchInFlightRef = useRef(new Set<string>());
  const batchSessionRef = useRef(0);
  const cookieRef = useRef<CookieSource>(cookie);
  const networkRef = useRef<NetworkSettings>(network);

  useEffect(() => {
    batchUrlsRef.current = batchUrls;
  }, [batchUrls]);

  useEffect(() => {
    batchPreviewsRef.current = batchPreviews;
  }, [batchPreviews]);

  useEffect(() => {
    cookieRef.current = cookie;
  }, [cookie]);

  useEffect(() => {
    networkRef.current = network;
  }, [network]);

  const [tasks, setTasks] = useState<DownloadTask[]>([]);
  const [copied, setCopied] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [isDark, setIsDark] = useState(false);
  const [parsedWithCookie, setParsedWithCookie] = useState<CookieSource | null>(
    null
  );
  const [toast, setToast] = useState<{
    message: string;
    tone: "info" | "error";
    scrollToQueue?: boolean;
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const queueSectionRef = useRef<HTMLElement | null>(null);
  const startingRef = useRef(new Set<string>());

  const showToast = useCallback(
    (
      message: string,
      tone: "info" | "error" = "info",
      scrollToQueue = false
    ) => {
      setToast({ message, tone, scrollToQueue });
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, 2800);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const checkHealth = useCallback(async () => {
    setHealthLoading(true);
    try {
      const response = await fetch("/api/health", { cache: "no-store" });
      setHealth((await response.json()) as HealthState);
    } catch {
      setHealth({ ok: false, ytdlp: false, ffmpeg: false });
    } finally {
      setHealthLoading(false);
    }
  }, []);

  useEffect(() => {
    void checkHealth();
  }, [checkHealth]);

  // 恢复 Cookie、网络分流与下载配置
  useEffect(() => {
    try {
      const saved = localStorage.getItem(COOKIE_STORAGE_KEY);
      if (
        saved === "chrome" ||
        saved === "edge" ||
        saved === "firefox" ||
        saved === "safari" ||
        saved === "none"
      ) {
        setCookie(saved);
      }
    } catch {
      // 隐私模式下忽略
    }

    const syncSettings = () => {
      setNetwork(readNetworkSettings());
      setDownloadSettings(readDownloadSettings());
      try {
        const savedMode = localStorage.getItem(COLOR_MODE_STORAGE_KEY);
        const mode = isColorMode(savedMode) ? savedMode : DEFAULT_COLOR_MODE;
        setIsDark(applyColorMode(mode) === "dark");

        const savedAccent = localStorage.getItem(ACCENT_STORAGE_KEY);
        const accent = isAccentId(savedAccent) ? savedAccent : DEFAULT_ACCENT;
        const customHex =
          normalizeHexColor(localStorage.getItem(CUSTOM_ACCENT_STORAGE_KEY)) ??
          DEFAULT_CUSTOM_HEX;
        applyAccent(accent, customHex);
      } catch {
        // 忽略
      }
    };
    syncSettings();
    window.addEventListener("focus", syncSettings);
    window.addEventListener("storage", syncSettings);
    return () => {
      window.removeEventListener("focus", syncSettings);
      window.removeEventListener("storage", syncSettings);
    };
  }, []);

  const toggleDarkMode = () => {
    const next = isDark ? "light" : "dark";
    setIsDark(applyColorMode(next) === "dark");
    try {
      localStorage.setItem(COLOR_MODE_STORAGE_KEY, next);
    } catch {
      // 忽略
    }
  };

  // 订阅全局后端任务流（单条 SSE，刷新页面不断开下载）+ 合并本地历史
  useEffect(() => {
    let cancelled = false;
    let initialLocal: DownloadTask[] = [];

    try {
      const raw = localStorage.getItem(TASKS_STORAGE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) {
        initialLocal = parsed.filter(isPersistedTask);
      }
    } catch {
      initialLocal = [];
    }

    const checkMissingFiles = (list: DownloadTask[]) => {
      const donePaths = list
        .filter((t) => t.status === "done" && t.filePath && !t.missing)
        .map((t) => t.filePath as string);
      if (donePaths.length === 0) return;

      const currentDownloadDir = readDownloadSettings().downloadDir;
      void fetch("/api/file-status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paths: donePaths,
          downloadDir: currentDownloadDir,
        }),
      })
        .then((res) => res.json())
        .then((data: { missing?: unknown }) => {
          if (cancelled) return;
          const missingSet = new Set(
            Array.isArray(data?.missing)
              ? data.missing.filter((i): i is string => typeof i === "string")
              : []
          );
          if (missingSet.size === 0) return;
          setTasks((prev) =>
            prev.map((t) =>
              t.filePath && missingSet.has(t.filePath)
                ? { ...t, missing: true }
                : t
            )
          );
        })
        .catch(() => {});
    };

    const eventSource = new EventSource("/api/tasks/stream");
    let firstSnapshot = true;

    eventSource.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as TaskStreamPayload;
        if (payload.type === "snapshot" && Array.isArray(payload.tasks)) {
          const serverTasks = payload.tasks;
          setTasks((prev) => {
            const base = firstSnapshot ? initialLocal : prev;
            const merged = mergeServerWithLocalTasks(serverTasks, base);
            if (firstSnapshot) {
              firstSnapshot = false;
              setHistoryLoaded(true);
              checkMissingFiles(merged);
            }
            return merged;
          });
        } else if (payload.type === "upsert" && payload.task) {
          const incoming = payload.task;
          setTasks((prev) => {
            const exists = prev.some((t) => t.id === incoming.id);
            if (exists) {
              return prev.map((t) =>
                t.id === incoming.id ? { ...t, ...incoming } : t
              );
            }
            return [incoming, ...prev].slice(0, 150);
          });
        } else if (payload.type === "remove" && payload.taskId) {
          setTasks((prev) => prev.filter((t) => t.id !== payload.taskId));
        } else if (payload.type === "clear" && Array.isArray(payload.tasks)) {
          setTasks(payload.tasks);
        }
      } catch {
        // 忽略心跳或格式异常
      }
    };

    eventSource.onerror = () => {
      if (firstSnapshot) {
        firstSnapshot = false;
        const fallback = mergeServerWithLocalTasks([], initialLocal);
        setTasks(fallback);
        setHistoryLoaded(true);
        checkMissingFiles(fallback);
      }
    };

    return () => {
      cancelled = true;
      eventSource.close();
    };
  }, []);

  // 任务变化后防抖写入 localStorage（仅用于服务完全重启后的历史留存）
  useEffect(() => {
    if (!historyLoaded) return;
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(tasks));
      } catch {
        // 忽略存储空间不足
      }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [tasks, historyLoaded]);

  const changeCookie = (next: CookieSource) => {
    setCookie(next);
    try {
      localStorage.setItem(COOKIE_STORAGE_KEY, next);
    } catch {
      // 忽略
    }
  };

  const applyPastedText = (text: string) => {
    const { urls: allUrls, duplicateCount } = extractUrlsWithStats(text);
    if (allUrls.length === 0) return false;

    if (allUrls.length > 1 || batchUrls.length > 1) {
      const existing = new Set(batchUrls);
      let crossDuplicates = 0;
      const added: string[] = [];
      for (const item of allUrls) {
        if (existing.has(item)) {
          crossDuplicates += 1;
        } else {
          existing.add(item);
          added.push(item);
        }
      }
      const totalDuplicates = duplicateCount + crossDuplicates;
      const merged = [...batchUrls, ...added].slice(0, 30);
      setBatchUrls(merged);
      setBatchDedupCount((prev) =>
        batchUrls.length > 1 ? prev + totalDuplicates : totalDuplicates
      );
      setInput("");
      setParseError(null);
      if (totalDuplicates > 0) {
        showToast(`已自动去重 ${totalDuplicates} 条重复链接`, "info");
      }
      return true;
    }

    setBatchUrls([]);
    setBatchDedupCount(0);
    setInput(allUrls[0]);
    setParseError(null);
    if (duplicateCount > 0) {
      showToast(`已自动去重 ${duplicateCount} 条重复链接`, "info");
    }
    return true;
  };

  const pumpBatchPreviews = useCallback(() => {
    const urls = batchUrlsRef.current;
    if (urls.length <= 1) return;

    const session = batchSessionRef.current;
    while (batchInFlightRef.current.size < 2) {
      const nextUrl = urls.find(
        (u) => !batchPreviewsRef.current[u] && !batchInFlightRef.current.has(u)
      );
      if (!nextUrl) break;

      batchInFlightRef.current.add(nextUrl);
      batchPreviewsRef.current = {
        ...batchPreviewsRef.current,
        [nextUrl]: { status: "parsing" },
      };
      setBatchPreviews((prev) => ({
        ...prev,
        [nextUrl]: { status: "parsing" },
      }));

      const activeCookie = cookieRef.current;
      const activeNetwork = networkRef.current;

      void fetch("/api/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: nextUrl,
          browserCookie: activeCookie === "none" ? undefined : activeCookie,
          network: activeNetwork,
        }),
      })
        .then(async (response) => {
          const payload: unknown = await response.json().catch(() => null);
          if (!response.ok) {
            throw new Error(readErrorMessage(payload, "解析失败"));
          }
          const parsed = payload as { ok: boolean; media: MediaInfo };
          if (batchSessionRef.current !== session) return;
          const nextEntry: BatchPreview = {
            status: "ready",
            media: { ...parsed.media, sourceUrl: nextUrl },
          };
          batchPreviewsRef.current = {
            ...batchPreviewsRef.current,
            [nextUrl]: nextEntry,
          };
          setBatchPreviews((prev) => ({ ...prev, [nextUrl]: nextEntry }));
        })
        .catch((error) => {
          if (batchSessionRef.current !== session) return;
          const nextEntry: BatchPreview = {
            status: "error",
            error: error instanceof Error ? error.message : "解析失败",
          };
          batchPreviewsRef.current = {
            ...batchPreviewsRef.current,
            [nextUrl]: nextEntry,
          };
          setBatchPreviews((prev) => ({ ...prev, [nextUrl]: nextEntry }));
        })
        .finally(() => {
          batchInFlightRef.current.delete(nextUrl);
          if (batchSessionRef.current === session) {
            pumpBatchPreviews();
          }
        });
    }
  }, []);

  useEffect(() => {
    if (batchUrls.length > 1) {
      pumpBatchPreviews();
    }
  }, [batchUrls, pumpBatchPreviews]);

  const resetBatchState = useCallback(() => {
    batchSessionRef.current += 1;
    batchInFlightRef.current.clear();
    batchUrlsRef.current = [];
    batchPreviewsRef.current = {};
    setBatchUrls([]);
    setBatchPreviews({});
    setBatchDedupCount(0);
  }, []);

  const reparseAllBatchPreviews = useCallback(() => {
    if (batchUrlsRef.current.length <= 1) return;
    batchSessionRef.current += 1;
    batchInFlightRef.current.clear();
    batchPreviewsRef.current = {};
    setBatchPreviews({});
    window.setTimeout(() => pumpBatchPreviews(), 0);
  }, [pumpBatchPreviews]);

  const retrySingleBatchPreview = useCallback(
    (targetUrl: string) => {
      batchInFlightRef.current.delete(targetUrl);
      const next = { ...batchPreviewsRef.current };
      delete next[targetUrl];
      batchPreviewsRef.current = next;
      setBatchPreviews(next);
      window.setTimeout(() => pumpBatchPreviews(), 0);
    },
    [pumpBatchPreviews]
  );

  const removeBatchUrl = (targetUrl: string) => {
    setBatchUrls((prev) => {
      const next = prev.filter((item) => item !== targetUrl);
      if (next.length === 1) {
        const remaining = next[0];
        const cached = batchPreviewsRef.current[remaining];
        setInput(remaining);
        if (cached?.status === "ready" && cached.media) {
          setMedia(cached.media);
          setParsedWithCookie(cookieRef.current);
          setSelectedFormat(cached.media.presets[0]?.key ?? "best");
        }
        batchSessionRef.current += 1;
        batchInFlightRef.current.clear();
        batchPreviewsRef.current = {};
        setBatchPreviews({});
        setBatchDedupCount(0);
        return [];
      }
      return next;
    });
  };

  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!applyPastedText(text)) {
        setInput(text.trim());
        setParseError("剪贴板中未找到有效链接");
      }
    } catch {
      setParseError("无法读取剪贴板，请手动粘贴链接");
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData("text");
    if (applyPastedText(text)) {
      event.preventDefault();
    }
  };

  const looksLikePlaylist = useMemo(() => {
    const url = extractUrlFromText(input);
    return url ? isLikelyPlaylistUrl(url) : false;
  }, [input]);

  const handleParse = async (
    forcePlaylist?: boolean,
    cookieOverride?: CookieSource
  ) => {
    if (parsing) return;
    const url = extractUrlFromText(input);
    if (!url) {
      setParseError("未识别到有效链接，请粘贴包含 http(s) 链接的文本");
      return;
    }

    const usePlaylist = forcePlaylist ?? includePlaylist;
    const activeCookie = cookieOverride ?? cookie;
    setInput(url);
    setBatchUrls([]);
    setParsing(true);
    setParseError(null);
    setMedia(null);
    setClipStart("");
    setClipEnd("");
    setSubMode("none");
    setSubLang("");
    setSelectedEntryIds([]);
    setShowPreviewPlayer(false);
    setPreviewError(false);
    setClipLooping(false);

    try {
      const response = await fetch("/api/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url,
          browserCookie: activeCookie === "none" ? undefined : activeCookie,
          network,
          includePlaylist: usePlaylist,
        }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) {
        throw new Error(readErrorMessage(payload, "解析失败，请稍后重试"));
      }
      const parsed = payload as { ok: boolean; media: MediaInfo };
      setMedia({ ...parsed.media, sourceUrl: url });
      setParsedWithCookie(activeCookie);
      setSelectedFormat(parsed.media.presets[0]?.key ?? "best");
      if (parsed.media.subtitles && parsed.media.subtitles.length > 0) {
        setSubLang(parsed.media.subtitles[0].lang);
      }
      if (parsed.media.entries && parsed.media.entries.length > 1) {
        setSelectedEntryIds(parsed.media.entries.map((item) => item.id));
      }
    } catch (error) {
      setParseError(
        error instanceof Error ? error.message : "解析失败，请稍后重试"
      );
    } finally {
      setParsing(false);
    }
  };

  const enqueueSingleJob = async (job: {
    sourceKey: string;
    url: string;
    formatType: string;
    formatLabel: string;
    title: string;
    thumbnail: string | null;
    platformLabel?: string | null;
    direct?: DirectDownload | null;
    clipRange?: ClipRange | null;
    subtitle?: SubtitlePreference | null;
  }) => {
    const lockKey = `${job.sourceKey}:${job.formatType}`;
    if (startingRef.current.has(lockKey)) return;
    startingRef.current.add(lockKey);
    window.setTimeout(() => startingRef.current.delete(lockKey), 1000);

    try {
      const response = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...job,
          browserCookie: cookie === "none" ? undefined : cookie,
          network,
          downloadSettings,
        }),
      });
      if (response.ok) {
        showToast("已加入后台下载队列", "info", true);
      } else {
        const payload: unknown = await response.json().catch(() => null);
        showToast(readErrorMessage(payload, "提交下载任务失败"), "error");
      }
    } catch {
      showToast("无法连接本地服务，请确认服务正在运行", "error");
    }
  };

  const clipValidation = useMemo(
    () => validateClipInputs(clipStart, clipEnd, media?.durationSeconds),
    [clipStart, clipEnd, media?.durationSeconds]
  );

  const handleMarkClipBoundary = (boundary: "start" | "end") => {
    const el = previewPlayerRef.current;
    if (!el || !Number.isFinite(el.currentTime)) return;
    const formatted = formatClipClock(el.currentTime);
    if (boundary === "start") {
      setClipStart(formatted);
    } else {
      setClipEnd(formatted);
    }
  };

  const syncDashAudio = useCallback((action: "play" | "pause" | "seek" | "rate") => {
    const video = previewPlayerRef.current;
    const audio = previewAudioRef.current;
    if (!video || !audio) return;
    if (action === "seek") {
      if (Math.abs(audio.currentTime - video.currentTime) > 0.25) {
        audio.currentTime = video.currentTime;
      }
      return;
    }
    if (action === "rate") {
      audio.playbackRate = video.playbackRate;
      return;
    }
    if (action === "play") {
      if (Math.abs(audio.currentTime - video.currentTime) > 0.25) {
        audio.currentTime = video.currentTime;
      }
      audio.playbackRate = video.playbackRate;
      void audio.play().catch(() => {});
      return;
    }
    audio.pause();
  }, []);

  const toggleClipLoopPreview = () => {
    const el = previewPlayerRef.current;
    if (!el) return;
    if (clipLooping) {
      setClipLooping(false);
      el.pause();
      previewAudioRef.current?.pause();
      return;
    }
    const startSec = parseClipTimestampSeconds(clipStart) ?? 0;
    if (Number.isNaN(startSec)) return;
    el.currentTime = startSec;
    if (previewAudioRef.current) {
      previewAudioRef.current.currentTime = startSec;
    }
    setClipLooping(true);
    void el.play().catch(() => {
      setClipLooping(false);
    });
  };

  const handlePreviewTimeUpdate = () => {
    if (!clipLooping) return;
    const el = previewPlayerRef.current;
    if (!el) return;
    const startSec = parseClipTimestampSeconds(clipStart) ?? 0;
    const endSec = parseClipTimestampSeconds(clipEnd);
    if (
      endSec !== null &&
      !Number.isNaN(endSec) &&
      el.currentTime >= endSec
    ) {
      const target = Number.isNaN(startSec) ? 0 : startSec;
      el.currentTime = target;
      if (previewAudioRef.current) {
        previewAudioRef.current.currentTime = target;
      }
      void el.play().catch(() => {});
    }
  };

  const buildSingleSourceKey = useCallback(
    (target: MediaInfo) => {
      const parts = [`${target.extractor}:${target.id}`];
      if (!target.directDownload && (clipStart.trim() || clipEnd.trim())) {
        parts.push(`clip:${clipStart.trim() || "0"}-${clipEnd.trim() || "end"}`);
      }
      if (!target.audioOnly && subMode !== "none" && subLang) {
        parts.push(`sub:${subMode}:${subLang}`);
      }
      return parts.join("|");
    },
    [clipStart, clipEnd, subMode, subLang]
  );

  const startDownload = async (format: string) => {
    if (!media) return;
    if (!media.directDownload && !clipValidation.valid) {
      showToast(clipValidation.error || "片段时间格式有误", "error");
      return;
    }

    const clipRange: ClipRange | null =
      !media.directDownload && (clipStart.trim() || clipEnd.trim())
        ? { start: clipStart.trim() || undefined, end: clipEnd.trim() || undefined }
        : null;

    const subtitle: SubtitlePreference | null =
      !media.audioOnly && subMode !== "none" && subLang
        ? { mode: subMode, lang: subLang }
        : null;

    const baseLabel =
      media.presets.find((preset) => preset.key === format)?.label ?? format;
    const formatLabel = clipRange
      ? `${baseLabel} · 片段`
      : subtitle
        ? `${baseLabel} · 含字幕`
        : baseLabel;

    await enqueueSingleJob({
      sourceKey: buildSingleSourceKey(media),
      url: media.normalizedUrl || media.sourceUrl,
      formatType: format,
      formatLabel,
      title: media.title,
      thumbnail: media.thumbnail,
      platformLabel: media.extractor,
      direct: media.directDownload ?? null,
      clipRange,
      subtitle,
    });
  };

  const startSelectedEntriesDownload = async () => {
    if (!media?.entries || selectedEntryIds.length === 0) return;
    const selectedSet = new Set(selectedEntryIds);
    const chosen = media.entries.filter((item) => selectedSet.has(item.id));
    if (chosen.length === 0) return;

    const formatLabel =
      media.presets.find((preset) => preset.key === selectedFormat)?.label ??
      selectedFormat;

    setBatchSubmitting(true);
    try {
      const jobs = chosen.map((entry) => ({
        sourceKey: `${media.extractor}:${entry.id}`,
        url: entry.url,
        formatType: selectedFormat,
        formatLabel,
        title: entry.title,
        thumbnail: entry.thumbnail || media.thumbnail,
        platformLabel: media.extractor,
        browserCookie: cookie === "none" ? undefined : cookie,
        network,
        downloadSettings,
      }));
      const response = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobs }),
      });
      if (response.ok) {
        showToast(`已将 ${chosen.length} 个合集条目加入后台队列`, "info", true);
      } else {
        const payload: unknown = await response.json().catch(() => null);
        showToast(readErrorMessage(payload, "批量入队失败"), "error");
      }
    } catch {
      showToast("无法连接本地服务，请确认服务正在运行", "error");
    } finally {
      setBatchSubmitting(false);
    }
  };

  const submitBatchUrls = async () => {
    if (batchUrls.length === 0 || batchSubmitting) return;
    const count = batchUrls.length;
    setBatchSubmitting(true);
    const formatLabel =
      BATCH_FORMAT_OPTIONS.find((opt) => opt.key === batchFormat)?.label ??
      batchFormat;

    try {
      const jobs = batchUrls.map((url) => {
        const preview = batchPreviews[url];
        const parsed = preview?.status === "ready" ? preview.media : undefined;
        const resolvedFormat =
          parsed?.audioOnly && !batchFormat.startsWith("audio:") && batchFormat !== "mp3"
            ? parsed.presets[0]?.key || "audio:ba"
            : batchFormat;
        const resolvedLabel =
          parsed?.audioOnly && resolvedFormat !== batchFormat
            ? parsed.presets[0]?.label || "原始音频"
            : formatLabel;

        return {
          sourceKey: parsed ? `${parsed.extractor}:${parsed.id}` : url,
          url: parsed?.normalizedUrl || url,
          formatType: resolvedFormat,
          formatLabel: resolvedLabel,
          title: parsed?.title || url,
          thumbnail: parsed?.thumbnail ?? null,
          platformLabel: parsed?.extractor ?? null,
          direct: parsed?.directDownload ?? null,
          browserCookie: cookie === "none" ? undefined : cookie,
          network,
          downloadSettings,
        };
      });
      const response = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobs }),
      });
      if (response.ok) {
        resetBatchState();
        setInput("");
        showToast(`已将 ${count} 条链接加入后台排队下载`, "info", true);
      } else {
        const payload: unknown = await response.json().catch(() => null);
        showToast(readErrorMessage(payload, "批量入队失败"), "error");
      }
    } catch {
      showToast("无法连接本地服务，请确认服务正在运行", "error");
    } finally {
      setBatchSubmitting(false);
    }
  };

  const retryTask = async (task: DownloadTask) => {
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "retry" }),
      });
      if (res.ok) return;
    } catch {
      // 回退重新入队
    }

    // 若该记录来自重启前的历史，删除旧记录并重新入队
    setTasks((prev) => prev.filter((item) => item.id !== task.id));
    await enqueueSingleJob({
      sourceKey: task.sourceKey,
      url: task.url,
      formatType: task.format,
      formatLabel: task.formatLabel,
      title: task.title,
      thumbnail: task.thumbnail,
      platformLabel: task.platformLabel,
      direct: task.direct ?? null,
    });
  };

  const cancelTask = async (taskId: string) => {
    await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "cancel" }),
    }).catch(() => {});
  };

  const deleteTask = async (taskId: string) => {
    await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: "DELETE",
    }).catch(() => {});
    setTasks((previous) => {
      const next = previous.filter((task) => task.id !== taskId);
      persistTasksNow(next);
      return next;
    });
  };

  const clearHistory = async () => {
    await fetch("/api/tasks", { method: "DELETE" }).catch(() => {});
    setTasks((previous) => {
      const next = previous.filter((task) => isActiveStatus(task.status));
      persistTasksNow(next);
      return next;
    });
  };

  const clearMissingHistory = async () => {
    const missingIds = tasks
      .filter((task) => !isActiveStatus(task.status) && task.missing)
      .map((task) => task.id);
    if (missingIds.length === 0) return;

    await Promise.all(
      missingIds.map((id) =>
        fetch(`/api/tasks/${encodeURIComponent(id)}`, {
          method: "DELETE",
        }).catch(() => {})
      )
    );
    const missingSet = new Set(missingIds);
    setTasks((previous) => {
      const next = previous.filter((task) => !missingSet.has(task.id));
      persistTasksNow(next);
      return next;
    });
    showToast(`已清理 ${missingIds.length} 条失效记录`, "info");
  };

  const openInFinder = async (taskId?: string, filePath?: string) => {
    try {
      const response = await fetch("/api/open-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filePath,
          downloadDir: downloadSettings.downloadDir,
        }),
      });
      const data = (await response.json().catch(() => null)) as {
        ok?: boolean;
        missing?: boolean;
      } | null;

      if (taskId && data?.missing) {
        setTasks((previous) =>
          previous.map((task) =>
            task.id === taskId ? { ...task, missing: true } : task
          )
        );
      }
    } catch {
      // 忽略
    }
  };

  const isWindows = health?.platform === "win32";
  const fileManagerName = isWindows ? "资源管理器" : "Finder";
  const downloadsLabel =
    downloadSettings.downloadDir || (isWindows ? "Downloads" : "~/Downloads");
  const installCommand =
    health?.installCommand ||
    (isWindows
      ? "winget install yt-dlp.yt-dlp Gyan.FFmpeg"
      : "brew install yt-dlp ffmpeg");
  const cookieOptions = isWindows ? WIN_COOKIE_OPTIONS : MAC_COOKIE_OPTIONS;

  useEffect(() => {
    if (isWindows && cookie === "safari") {
      setCookie("none");
    }
  }, [isWindows, cookie]);

  const copyInstallCommand = async () => {
    try {
      await navigator.clipboard.writeText(installCommand);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // 忽略
    }
  };

  const missingTools = health
    ? [!health.ytdlp && "yt-dlp", !health.ffmpeg && "ffmpeg"].filter(Boolean)
    : [];

  const activeSourceKey = media ? buildSingleSourceKey(media) : "";
  const queuedTask =
    media && !media.isPlaylist
      ? tasks.find(
          (task) =>
            task.sourceKey === activeSourceKey &&
            task.format === selectedFormat &&
            !task.missing &&
            (isActiveStatus(task.status) || task.status === "done")
        )
      : undefined;

  const activeTasks = tasks.filter((task) => isActiveStatus(task.status));
  const historyTasks = tasks.filter((task) => !isActiveStatus(task.status));
  const missingHistoryCount = historyTasks.filter((task) => task.missing).length;
  const cookieChangedSinceParse = Boolean(
    media && parsedWithCookie !== null && parsedWithCookie !== cookie
  );

  const renderTaskRow = (task: DownloadTask) => (
    <TaskRow
      key={task.id}
      task={task}
      fileManagerName={fileManagerName}
      downloadDir={downloadSettings.downloadDir}
      onCancel={(id) => void cancelTask(id)}
      onRetry={(t) => void retryTask(t)}
      onDelete={(id) => void deleteTask(id)}
      onOpen={(taskId, filePath) => void openInFinder(taskId, filePath)}
    />
  );

  return (
    <div className="relative min-h-screen">
      {/* Hero 双通道环境光漫反射 */}
      <div
        aria-hidden
        className="hero-ambient-glow pointer-events-none absolute inset-x-0 top-0 h-[440px]"
      />

      <main className="relative mx-auto w-full max-w-6xl px-5 pb-16 pt-6 sm:px-8">
        {/* 顶部导航 */}
        <header className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="btn-primary flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px]">
              <ArrowDownToLine className="h-4 w-4" strokeWidth={2.5} />
            </span>
            <span className="truncate text-[14px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
              Local Media Fetcher
            </span>
          </div>

          <div
            className="flex shrink-0 items-center gap-1.5"
            title="需要登录态的内容（如 Instagram）请选择已登录的浏览器"
          >
            <span className="hidden text-[10.5px] text-zinc-400 dark:text-zinc-500 sm:inline">
              Cookies
            </span>
            <div
              role="group"
              aria-label="浏览器 Cookie 接力"
              className="flex items-center rounded-full bg-zinc-200/60 p-0.5 dark:bg-white/[0.08]"
            >
              {cookieOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => changeCookie(option.value)}
                  className={`h-7 rounded-full px-2.5 text-[11px] font-medium ${
                    cookie === option.value
                      ? "bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100"
                      : "text-zinc-500 hover:text-zinc-700 dark:text-zinc-400 dark:hover:text-zinc-200"
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={toggleDarkMode}
              aria-label={isDark ? "切换为浅色模式" : "切换为深色模式"}
              title={isDark ? "切换为浅色模式" : "切换为深色模式"}
              className="glass-card flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-zinc-500 transition-colors hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              {isDark ? (
                <Sun className="h-3.5 w-3.5" />
              ) : (
                <Moon className="h-3.5 w-3.5" />
              )}
            </button>
            <Link
              href="/settings"
              aria-label="偏好设置"
              title="偏好设置（队列、存储、网络与 Liquid Glass 主题）"
              className="glass-card flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-zinc-500 transition-colors hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              <Settings2 className="h-3.5 w-3.5" />
            </Link>
          </div>
        </header>

        {/* Hero */}
        <section className="mt-12 text-center sm:mt-16">
          <h1 className="mx-auto max-w-xl text-[30px] font-semibold leading-[1.12] tracking-[-0.025em] text-zinc-900 dark:text-zinc-50 sm:text-[44px]">
            把喜欢，收进 Downloads。
          </h1>
          <p className="mx-auto mt-3.5 max-w-lg text-[13.5px] leading-6 text-zinc-500 dark:text-zinc-400 sm:text-[15px]">
            粘贴单个或批量视频/音乐链接，选择画质、字幕或片段，后台稳定排队下载。
          </p>
          <div className="mt-4 flex items-center justify-center gap-1.5 font-mono text-[9.5px] tracking-[0.08em] text-zinc-400 dark:text-zinc-500">
            <span className="glass-card rounded-full px-2.5 py-0.5">
              [ YT-DLP + FFMPEG · MAX {downloadSettings.maxConcurrency} CONCURRENT ]
            </span>
          </div>
        </section>

        {/* 依赖缺失引导（保持警告语义色独立） */}
        {!healthLoading && health && !health.ok && (
          <section className="mt-8 overflow-hidden rounded-[20px] border border-amber-200/80 bg-amber-50/85 p-4 dark:border-amber-500/30 dark:bg-amber-950/35">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400">
                <AlertTriangle className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-semibold text-amber-900 dark:text-amber-200">
                  下载引擎尚未就绪
                </p>
                <p className="mt-1 text-[12px] leading-5 text-amber-800/80 dark:text-amber-300/80">
                  未检测到 {missingTools.join(" 与 ")}，安装后点击重新检测，无需重启服务。
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <code className="rounded-lg border border-amber-200 bg-white px-2.5 py-1.5 font-mono text-[11.5px] text-amber-900 dark:border-amber-500/30 dark:bg-zinc-900/80 dark:text-amber-200">
                    {installCommand}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyInstallCommand()}
                    className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-amber-800 transition-colors hover:bg-amber-100/60 dark:border-amber-500/30 dark:bg-zinc-900/60 dark:text-amber-200 dark:hover:bg-amber-900/40"
                  >
                    {copied ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copied ? "已复制" : "复制"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void checkHealth()}
                    disabled={healthLoading}
                    className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-amber-800 transition-colors hover:bg-amber-100/60 dark:border-amber-500/30 dark:bg-zinc-900/60 dark:text-amber-200 dark:hover:bg-amber-900/40 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${healthLoading ? "animate-spin" : ""}`}
                    />
                    重新检测
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* 链接输入 */}
        <section className="mt-8">
          <div className="glass-card rounded-[22px] p-4">
            <div className="space-y-2 border-b border-zinc-200/60 pb-3.5 dark:border-white/[0.08]">
              <PlatformMarqueeRow
                label="国际"
                region="global"
                direction="left"
                platforms={GLOBAL_PLATFORMS}
              />
              <PlatformMarqueeRow
                label="国内"
                region="cn"
                direction="right"
                platforms={CN_PLATFORMS}
              />
            </div>

            <div className="relative mt-3">
              <Link2 className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400 dark:text-zinc-500" />
              <input
                value={input}
                onChange={(event) => {
                  setInput(event.target.value);
                  if (batchUrls.length > 0) setBatchUrls([]);
                }}
                onPaste={handlePaste}
                onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void handleParse();
                  } else if (event.key === "Escape") {
                    setInput("");
                    setBatchUrls([]);
                    setParseError(null);
                  }
                }}
                placeholder={
                  batchUrls.length > 1
                    ? `已识别 ${batchUrls.length} 条链接至下方列表，可继续粘贴追加…`
                    : "粘贴视频/音乐链接（支持多条链接批量粘贴或混合分享文案）"
                }
                spellCheck={false}
                className="h-[52px] w-full rounded-2xl border border-transparent bg-zinc-200/50 pl-11 pr-10 font-mono text-[12.5px] text-zinc-800 outline-none transition-all placeholder:font-sans placeholder:text-[13px] placeholder:text-zinc-400 focus:border-accent/40 focus:bg-white/90 dark:bg-white/[0.06] dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:bg-white/[0.09]"
              />
              {input && !parsing && (
                <button
                  type="button"
                  onClick={() => {
                    setInput("");
                    setBatchUrls([]);
                    setParseError(null);
                  }}
                  aria-label="清空输入"
                  title="清空输入 (Esc)"
                  className="absolute right-3 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-zinc-300/60 hover:text-zinc-700 dark:text-zinc-500 dark:hover:bg-white/10 dark:hover:text-zinc-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 px-1">
              <div className="flex items-center gap-2">
                <p className="hidden text-[10.5px] text-zinc-400 dark:text-zinc-500 sm:block">
                  支持分享口令与批量粘贴 · 刷新不断链 · 回车解析
                </p>
                {(looksLikePlaylist || includePlaylist) && (
                  <button
                    type="button"
                    disabled={parsing}
                    onClick={() => {
                      const next = !includePlaylist;
                      setIncludePlaylist(next);
                      if (media && extractUrlFromText(input)) {
                        void handleParse(next);
                      }
                    }}
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10.5px] font-medium transition-all ${
                      includePlaylist
                        ? "sidebar-item-active"
                        : "border-zinc-200/80 bg-white/70 text-zinc-500 hover:border-zinc-300 dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-400 dark:hover:border-white/20"
                    }`}
                  >
                    <Layers className="h-3 w-3" />
                    {includePlaylist ? "已开启合集/播放列表解析" : "解析整个合集/歌单"}
                  </button>
                )}
              </div>
              <div className="flex flex-1 gap-2 sm:flex-none">
                <button
                  type="button"
                  onClick={() => void pasteFromClipboard()}
                  disabled={parsing}
                  className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full border border-zinc-200/80 bg-white/80 px-4 text-[12px] font-medium text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-white dark:border-white/10 dark:bg-white/[0.06] dark:text-zinc-200 dark:hover:border-white/20 dark:hover:bg-white/[0.1] disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none"
                >
                  <ClipboardPaste className="h-3.5 w-3.5" />
                  粘贴
                </button>
                <button
                  type="button"
                  onClick={() => void handleParse()}
                  disabled={parsing || !input.trim()}
                  className="btn-primary inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full px-4 text-[12px] font-semibold transition-all active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none"
                >
                  {parsing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ScanSearch className="h-3.5 w-3.5" />
                  )}
                  {parsing ? "解析中…" : "解析链接"}
                </button>
              </div>
            </div>

            {/* 批量链接快速入队面板（自动并发 2 路解析预览） */}
            {batchUrls.length > 1 && (() => {
              const readyCount = batchUrls.filter(
                (u) => batchPreviews[u]?.status === "ready"
              ).length;
              const parsingCount = batchUrls.filter(
                (u) => !batchPreviews[u] || batchPreviews[u]?.status === "parsing"
              ).length;
              return (
                <div className="glass-subcard mt-3 rounded-[11px] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-[12px] font-medium text-zinc-800 dark:text-zinc-100">
                      <ListChecks className="h-4 w-4 text-accent" />
                      <span>已识别 {batchUrls.length} 条链接</span>
                      {parsingCount > 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-zinc-200/60 px-2 py-0.5 font-mono text-[10px] text-zinc-500 dark:bg-white/10 dark:text-zinc-400">
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          预览解析 {readyCount}/{batchUrls.length}
                        </span>
                      ) : (
                        <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                          已解析 {readyCount}/{batchUrls.length}
                        </span>
                      )}
                      {batchDedupCount > 0 && (
                        <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                          已自动去重 {batchDedupCount} 条
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={reparseAllBatchPreviews}
                        title="使用当前 Cookie / 网络设置重新解析全部预览"
                        className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200"
                      >
                        <RefreshCw className="h-3 w-3" />
                        重新解析
                      </button>
                      <button
                        type="button"
                        onClick={resetBatchState}
                        className="text-[11px] text-zinc-400 hover:text-zinc-600 dark:text-zinc-500 dark:hover:text-zinc-300"
                      >
                        取消批量
                      </button>
                    </div>
                  </div>

                  <ul className="mt-2.5 max-h-64 space-y-1.5 overflow-y-auto pr-1">
                    {batchUrls.map((itemUrl, index) => {
                      const preview = batchPreviews[itemUrl];
                      const parsed = preview?.media;
                      const isParsing =
                        !preview || preview.status === "parsing";
                      const isError = preview?.status === "error";
                      const platformLabel =
                        parsed?.extractor ||
                        matchPlatformByUrl(itemUrl)?.label ||
                        null;

                      return (
                        <li
                          key={itemUrl}
                          className="flex items-center gap-2.5 rounded-[6px] border border-zinc-200/70 bg-white/75 p-2 text-[11px] dark:border-white/[0.08] dark:bg-white/[0.04]"
                        >
                          {/* 缩略图预览 */}
                          <div className="relative h-10 w-16 shrink-0 overflow-hidden rounded-[4px] bg-zinc-100 dark:bg-zinc-800">
                            {parsed?.thumbnail ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={parsed.thumbnail}
                                alt={parsed.title}
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-zinc-300 dark:text-zinc-600">
                                {isParsing ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-400" />
                                ) : isError ? (
                                  <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                                ) : (
                                  <ArrowDownToLine className="h-3.5 w-3.5" />
                                )}
                              </div>
                            )}
                            {parsed?.duration && parsed.duration !== "未知时长" && (
                              <span className="absolute bottom-0.5 right-0.5 rounded bg-black/70 px-1 py-px font-mono text-[8.5px] leading-tight text-white">
                                {parsed.duration}
                              </span>
                            )}
                          </div>

                          {/* 标题与元信息 */}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[9.5px] text-zinc-400 dark:text-zinc-500">
                                {index + 1}.
                              </span>
                              {platformLabel && (
                                <span className="shrink-0 rounded-full bg-zinc-200/60 px-1.5 py-0.5 text-[9.5px] font-medium text-zinc-600 dark:bg-white/10 dark:text-zinc-300">
                                  {platformLabel}
                                </span>
                              )}
                              {parsed?.uploader && (
                                <span className="truncate text-[10px] text-zinc-400 dark:text-zinc-500">
                                  {parsed.uploader}
                                </span>
                              )}
                            </div>

                            {parsed ? (
                              <p
                                title={parsed.title}
                                className="mt-0.5 truncate text-[11.5px] font-medium text-zinc-800 dark:text-zinc-100"
                              >
                                {parsed.title}
                              </p>
                            ) : (
                              <p
                                title={itemUrl}
                                className="mt-0.5 truncate font-mono text-[10.5px] text-zinc-500 dark:text-zinc-400"
                              >
                                {itemUrl}
                              </p>
                            )}

                            {isError && preview?.error && (
                              <p className="mt-0.5 truncate text-[10px] text-red-600 dark:text-red-400">
                                {preview.error}
                              </p>
                            )}
                          </div>

                          {/* 单条重试 & 移除 */}
                          <div className="flex shrink-0 items-center gap-1">
                            {isError && (
                              <button
                                type="button"
                                onClick={() => retrySingleBatchPreview(itemUrl)}
                                title="重新解析此链接"
                                className="flex h-6 w-6 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-zinc-200/70 hover:text-zinc-700 dark:text-zinc-500 dark:hover:bg-white/10 dark:hover:text-zinc-200"
                              >
                                <RefreshCw className="h-3 w-3" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => removeBatchUrl(itemUrl)}
                              aria-label={`移除第 ${index + 1} 条链接`}
                              title="移除此链接"
                              className="flex h-6 w-6 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-zinc-200/70 hover:text-zinc-700 dark:text-zinc-500 dark:hover:bg-white/10 dark:hover:text-zinc-200"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {BATCH_FORMAT_OPTIONS.map((opt) => (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => setBatchFormat(opt.key)}
                          className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-all ${
                            batchFormat === opt.key
                              ? "sidebar-item-active"
                              : "border-zinc-200/80 bg-white/75 text-zinc-600 hover:border-zinc-300 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:border-white/20"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      disabled={batchSubmitting}
                      onClick={() => void submitBatchUrls()}
                      className="btn-primary inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-[11.5px] font-semibold transition-all disabled:opacity-50"
                    >
                      {batchSubmitting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ArrowDownToLine className="h-3.5 w-3.5" />
                      )}
                      批量入队 ({batchUrls.length})
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>

          {parseError && (
            <div className="mt-3 flex items-start gap-2 rounded-2xl border border-red-200/80 bg-red-50/80 px-3.5 py-2.5 text-[11.5px] leading-5 text-red-600 dark:border-red-500/30 dark:bg-red-950/40 dark:text-red-400">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{parseError}</span>
            </div>
          )}
        </section>

        {/* 媒体预览 */}
        {media && (
          <section className="glass-card mt-4 overflow-hidden rounded-[22px] p-3">
            <div className="flex gap-3.5 p-1">
              <div className="relative aspect-video w-32 shrink-0 self-start overflow-hidden rounded-[11px] bg-zinc-100 dark:bg-zinc-800 sm:w-52">
                {media.thumbnail ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={media.thumbnail}
                    alt={media.title}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-zinc-300 dark:text-zinc-600">
                    <ArrowDownToLine className="h-6 w-6" />
                  </div>
                )}
                <span className="absolute bottom-1.5 right-1.5 rounded-[5.5px] bg-black/65 px-1 py-0.5 font-mono text-[9px] text-white backdrop-blur-sm">
                  {media.isPlaylist && media.entries
                    ? `${media.entries.length} 项`
                    : media.duration}
                </span>
              </div>

              <div className="min-w-0 flex-1 pt-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-block rounded-full bg-zinc-200/60 px-2 py-0.5 font-mono text-[9.5px] tracking-wide text-zinc-600 dark:bg-white/[0.08] dark:text-zinc-300">
                    {media.extractor}
                  </span>
                  {media.region === "cn" && network.cnDirect && (
                    <span className="inline-block rounded-full bg-emerald-500/10 px-2 py-0.5 text-[9.5px] font-medium text-emerald-600 dark:text-emerald-400">
                      国内直连
                    </span>
                  )}
                  {media.isPlaylist && (
                    <span className="sidebar-item-active inline-block rounded-full border px-2 py-0.5 text-[9.5px] font-medium">
                      合集 / 多分 P
                    </span>
                  )}
                  {media.preview && !media.isPlaylist && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowPreviewPlayer((v) => !v);
                        setPreviewError(false);
                        setClipLooping(false);
                      }}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9.5px] font-medium transition-all ${
                        showPreviewPlayer
                          ? "sidebar-item-active"
                          : "border-zinc-200/80 bg-white/80 text-zinc-600 hover:border-zinc-300 dark:border-white/10 dark:bg-white/[0.06] dark:text-zinc-300"
                      }`}
                    >
                      <Play className="h-2.5 w-2.5 fill-current" />
                      {showPreviewPlayer ? "收起预览" : "预览播放"}
                    </button>
                  )}
                </div>
                <h2 className="mt-2 line-clamp-2 text-[14.5px] font-semibold leading-6 text-zinc-900 dark:text-zinc-100">
                  {media.title}
                </h2>
                <p className="mt-0.5 truncate font-mono text-[10.5px] text-zinc-400 dark:text-zinc-500">
                  {media.uploader || media.webpageUrl}
                </p>
              </div>
            </div>

            {/* 下载前在线预览与片段试播 */}
            {showPreviewPlayer && media.preview && !media.isPlaylist && (
              <div className="glass-subcard mx-1 mt-3 rounded-[11px] p-3">
                {previewError ? (
                  <p className="flex items-center gap-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    该媒体流暂不支持浏览器直接预览（或临时链接已过期），可直接下载到本地查看。
                  </p>
                ) : (
                  <>
                    {media.preview.kind === "video" ? (
                      <>
                        <video
                          ref={(node) => {
                            previewPlayerRef.current = node;
                          }}
                          controls
                          playsInline
                          muted={Boolean(media.preview.audioToken)}
                          preload="metadata"
                          src={`/api/preview/remote?token=${encodeURIComponent(media.preview.token)}`}
                          onPlay={() => syncDashAudio("play")}
                          onPause={() => {
                            setClipLooping(false);
                            syncDashAudio("pause");
                          }}
                          onSeeked={() => syncDashAudio("seek")}
                          onRateChange={() => syncDashAudio("rate")}
                          onTimeUpdate={handlePreviewTimeUpdate}
                          onError={() => setPreviewError(true)}
                          className="max-h-72 w-full rounded-[6.5px] bg-black"
                        />
                        {media.preview.audioToken && (
                          <audio
                            ref={previewAudioRef}
                            preload="metadata"
                            src={`/api/preview/remote?token=${encodeURIComponent(media.preview.audioToken)}`}
                            className="hidden"
                          />
                        )}
                      </>
                    ) : (
                      <audio
                        ref={(node) => {
                          previewPlayerRef.current = node;
                        }}
                        controls
                        preload="metadata"
                        src={`/api/preview/remote?token=${encodeURIComponent(media.preview.token)}`}
                        onTimeUpdate={handlePreviewTimeUpdate}
                        onPause={() => setClipLooping(false)}
                        onError={() => setPreviewError(true)}
                        className="w-full"
                      />
                    )}
                    {!media.directDownload && (
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleMarkClipBoundary("start")}
                            className="inline-flex items-center gap-1 rounded-full border border-zinc-200/80 bg-white/80 px-2.5 py-1 text-[10.5px] font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-white dark:border-white/10 dark:bg-white/[0.06] dark:text-zinc-200"
                          >
                            <Scissors className="h-3 w-3" />
                            当前设为起点
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMarkClipBoundary("end")}
                            className="inline-flex items-center gap-1 rounded-full border border-zinc-200/80 bg-white/80 px-2.5 py-1 text-[10.5px] font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-white dark:border-white/10 dark:bg-white/[0.06] dark:text-zinc-200"
                          >
                            <Scissors className="h-3 w-3" />
                            当前设为终点
                          </button>
                        </div>
                        {clipValidation.valid && clipValidation.preview && (
                          <button
                            type="button"
                            onClick={toggleClipLoopPreview}
                            className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[10.5px] font-medium transition-all ${
                              clipLooping
                                ? "sidebar-item-active"
                                : "border-zinc-200/80 bg-white/80 text-zinc-700 hover:border-zinc-300 dark:border-white/10 dark:bg-white/[0.06] dark:text-zinc-200"
                            }`}
                          >
                            {clipLooping ? (
                              <>
                                <Square className="h-2.5 w-2.5 fill-current" />
                                停止试播片段
                              </>
                            ) : (
                              <>
                                <Repeat className="h-3 w-3" />
                                循环试播截取片段
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {cookieChangedSinceParse && (
              <div className="sidebar-item-active mx-1 mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[11px]">
                <span className="flex items-center gap-1.5">
                  <RefreshCw className="h-3.5 w-3.5 shrink-0" />
                  浏览器 Cookie 已切换，重新解析以刷新可用画质 / 完整版
                </span>
                <button
                  type="button"
                  disabled={parsing}
                  onClick={() => void handleParse(includePlaylist, cookie)}
                  className="btn-primary rounded-full px-3 py-1 text-[10.5px] font-semibold"
                >
                  重新解析
                </button>
              </div>
            )}

            {media.hint && !cookieChangedSinceParse && (
              <div className="mx-1 mt-2.5 flex items-start gap-1.5 rounded-xl border border-amber-200/70 bg-amber-50/75 px-3 py-2 text-[11px] leading-4 text-amber-700 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-300">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                <span>{media.hint}</span>
              </div>
            )}

            {/* 合集/分 P 勾选列表 */}
            {media.entries && media.entries.length > 1 && (
              <div className="glass-subcard mx-1 mt-3 rounded-xl p-3">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-zinc-700 dark:text-zinc-200">
                    合集条目（已选 {selectedEntryIds.length} / {media.entries.length}）
                  </span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedEntryIds(
                          media.entries?.map((item) => item.id) ?? []
                        )
                      }
                      className="text-accent hover:underline"
                    >
                      全选
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedEntryIds([])}
                      className="text-zinc-400 hover:text-zinc-600 dark:text-zinc-500 dark:hover:text-zinc-300"
                    >
                      清空
                    </button>
                  </div>
                </div>
                <div className="mt-2 max-h-44 space-y-1 overflow-y-auto pr-1">
                  {media.entries.map((entry, idx) => {
                    const checked = selectedEntryIds.includes(entry.id);
                    return (
                      <label
                        key={entry.id}
                        className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-[11.5px] hover:bg-white/80 dark:hover:bg-white/[0.06]"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedEntryIds((prev) =>
                              checked
                                ? prev.filter((id) => id !== entry.id)
                                : [...prev, entry.id]
                            )
                          }
                          className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
                        />
                        <span className="w-5 shrink-0 font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
                          {idx + 1}.
                        </span>
                        <span className="min-w-0 flex-1 truncate text-zinc-700 dark:text-zinc-200">
                          {entry.title}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
                          {entry.duration}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 单媒体高级选项：片段截取 & 字幕 */}
            {!media.directDownload && !media.isPlaylist && (
              <div className="glass-subcard mx-1 mt-3 rounded-xl px-3 py-2.5 text-[11px]">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Scissors className="h-3.5 w-3.5 text-zinc-400 dark:text-zinc-500" />
                    <span className="text-zinc-500 dark:text-zinc-400">片段截取</span>
                    <input
                      value={clipStart}
                      onChange={(e) => setClipStart(e.target.value)}
                      placeholder="00:00"
                      aria-label="截取开始时间"
                      className={`h-7 w-[72px] rounded-lg border bg-white/80 px-2 text-center font-mono text-[11px] text-zinc-700 outline-none dark:bg-zinc-900/60 dark:text-zinc-200 ${
                        clipValidation.valid
                          ? "border-zinc-200/80 focus:border-accent dark:border-white/10"
                          : "border-red-400 focus:border-red-500 dark:border-red-500/60"
                      }`}
                    />
                    <span className="text-zinc-400">→</span>
                    <input
                      value={clipEnd}
                      onChange={(e) => setClipEnd(e.target.value)}
                      placeholder={
                        media.durationSeconds
                          ? formatClipClock(media.durationSeconds)
                          : "00:30"
                      }
                      aria-label="截取结束时间"
                      className={`h-7 w-[72px] rounded-lg border bg-white/80 px-2 text-center font-mono text-[11px] text-zinc-700 outline-none dark:bg-zinc-900/60 dark:text-zinc-200 ${
                        clipValidation.valid
                          ? "border-zinc-200/80 focus:border-accent dark:border-white/10"
                          : "border-red-400 focus:border-red-500 dark:border-red-500/60"
                      }`}
                    />
                    {clipValidation.preview ? (
                      <>
                        <span className="sidebar-item-active rounded-full border px-2 py-0.5 font-mono text-[10px]">
                          {clipValidation.preview}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setClipStart("");
                            setClipEnd("");
                          }}
                          className="text-[10.5px] text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200"
                        >
                          重置
                        </button>
                      </>
                    ) : (
                      clipValidation.valid && (
                        <span className="text-[10.5px] text-zinc-400 dark:text-zinc-500">
                          分:秒 或 秒数（留空下载完整视频）
                        </span>
                      )
                    )}
                  </div>

                  {media.subtitles && media.subtitles.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Subtitles className="h-3.5 w-3.5 text-zinc-400 dark:text-zinc-500" />
                      <span className="text-zinc-500 dark:text-zinc-400">字幕</span>
                      <select
                        value={subMode}
                        onChange={(e) =>
                          setSubMode(
                            e.target.value as "none" | "srt" | "embed"
                          )
                        }
                        className="h-7 rounded-lg border border-zinc-200/80 bg-white/80 px-2 text-[11px] text-zinc-700 outline-none focus:border-accent dark:border-white/10 dark:bg-zinc-900/60 dark:text-zinc-200"
                      >
                        <option value="none">不下载</option>
                        <option value="srt">独立 .srt</option>
                        <option value="embed">内嵌字幕</option>
                      </select>
                      {subMode !== "none" && (
                        <select
                          value={subLang}
                          onChange={(e) => setSubLang(e.target.value)}
                          className="h-7 rounded-lg border border-zinc-200/80 bg-white/80 px-2 text-[11px] text-zinc-700 outline-none focus:border-accent dark:border-white/10 dark:bg-zinc-900/60 dark:text-zinc-200"
                        >
                          {media.subtitles.map((sub) => (
                            <option key={sub.lang} value={sub.lang}>
                              {sub.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  )}
                </div>
                {!clipValidation.valid && clipValidation.error && (
                  <p className="mt-1.5 flex items-center gap-1 text-[10.5px] text-red-600 dark:text-red-400">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    {clipValidation.error}
                  </p>
                )}
              </div>
            )}

            <div className="mt-3 px-1 pb-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[10.5px] font-medium text-zinc-400 dark:text-zinc-500">
                  {media.audioOnly ? "选择音质" : "选择画质"}
                </p>
                {clipValidation.preview && (
                  <span className="text-[10px] text-zinc-400 dark:text-zinc-500">
                    · 片段体积按时长比例估算，实际因码率略有浮动
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="flex flex-1 flex-wrap gap-1.5">
                  {(media.presets.length ? media.presets : DEFAULT_PRESETS).map(
                    (preset) => {
                      const active = selectedFormat === preset.key;
                      const clipRatio =
                        clipValidation.valid &&
                        clipValidation.spanSeconds &&
                        media.durationSeconds &&
                        media.durationSeconds > 0
                          ? clipValidation.spanSeconds / media.durationSeconds
                          : null;
                      const displaySize = clipRatio
                        ? scaleEstimatedSize(preset.size, clipRatio)
                        : preset.size;
                      return (
                        <button
                          key={preset.key}
                          type="button"
                          disabled={!preset.available}
                          onClick={() => setSelectedFormat(preset.key)}
                          className={`min-w-[94px] rounded-xl border px-3 py-2 text-left transition-all disabled:cursor-not-allowed disabled:opacity-40 ${
                            active
                              ? "sidebar-item-active"
                              : "border-zinc-200/80 bg-white/75 hover:border-zinc-300 dark:border-white/10 dark:bg-white/[0.04] dark:hover:border-white/20"
                          }`}
                        >
                          <span
                            className={`block text-[11px] font-medium ${
                              active
                                ? "text-accent"
                                : "text-zinc-700 dark:text-zinc-200"
                            }`}
                          >
                            {preset.label}
                          </span>
                          <span className="mt-0.5 block font-mono text-[9.5px] text-zinc-400 dark:text-zinc-500">
                            {displaySize ?? "—"}
                          </span>
                        </button>
                      );
                    }
                  )}
                </div>

                {media.isPlaylist && media.entries && media.entries.length > 1 ? (
                  <button
                    type="button"
                    disabled={selectedEntryIds.length === 0 || batchSubmitting}
                    onClick={() => void startSelectedEntriesDownload()}
                    className="btn-primary inline-flex h-10 w-full shrink-0 items-center justify-center gap-2 rounded-full px-4 text-[12.5px] font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-40 sm:w-40"
                  >
                    {batchSubmitting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ArrowDownToLine className="h-4 w-4" />
                    )}
                    下载已选 ({selectedEntryIds.length})
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={
                      Boolean(queuedTask) ||
                      (!media.directDownload && !clipValidation.valid)
                    }
                    onClick={() => void startDownload(selectedFormat)}
                    title={
                      queuedTask
                        ? queuedTask.status === "done"
                          ? "该画质已下载，可在下载历史中定位文件"
                          : "该画质已在下载队列中"
                        : undefined
                    }
                    className="btn-primary inline-flex h-10 w-full shrink-0 items-center justify-center gap-2 rounded-full text-[12.5px] font-semibold transition-all active:scale-[0.995] disabled:cursor-not-allowed disabled:opacity-40 sm:w-36"
                  >
                    {queuedTask ? (
                      queuedTask.status === "done" ? (
                        <>
                          <Check className="h-4 w-4" />
                          已下载
                        </>
                      ) : queuedTask.status === "queued" ? (
                        <>
                          <Clock className="h-4 w-4" />
                          排队中
                        </>
                      ) : (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          下载中
                        </>
                      )
                    ) : (
                      <>
                        <ArrowDownToLine className="h-4 w-4" />
                        立即下载
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          </section>
        )}

        {/* 下载队列：进行中与排队中 */}
        <section ref={queueSectionRef} className="mt-8">
          <div className="mb-2.5 flex items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                下载队列
              </h2>
              {activeTasks.length > 0 && (
                <span className="rounded-full bg-zinc-200/60 px-1.5 py-0.5 font-mono text-[9.5px] text-zinc-500 dark:bg-white/[0.08] dark:text-zinc-400">
                  {activeTasks.length}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => void openInFinder()}
              title={`在 ${fileManagerName} 中打开 ${downloadsLabel}`}
              className="inline-flex items-center gap-1 rounded-full px-2 py-1 font-mono text-[10px] text-zinc-400 transition-colors hover:bg-white/80 hover:text-zinc-700 dark:text-zinc-500 dark:hover:bg-white/[0.06] dark:hover:text-zinc-200"
            >
              <FolderOpen className="h-3 w-3" />
              {downloadsLabel}
            </button>
          </div>

          {activeTasks.length === 0 ? (
            <div className="rounded-[20px] border border-dashed border-zinc-300/70 bg-white/45 px-6 py-8 text-center backdrop-blur-md dark:border-white/10 dark:bg-white/[0.03]">
              <ArrowDownToLine className="mx-auto h-5 w-5 text-zinc-300 dark:text-zinc-600" />
              <p className="mt-2 text-[11.5px] text-zinc-400 dark:text-zinc-500">
                {historyTasks.length > 0
                  ? "当前没有进行中或排队中的下载"
                  : "还没有任务。解析链接后点击「立即下载」。"}
              </p>
            </div>
          ) : (
            <div className="glass-card divide-y divide-zinc-200/50 overflow-hidden rounded-[20px] dark:divide-white/[0.06]">
              {activeTasks.map(renderTaskRow)}
            </div>
          )}
        </section>

        {/* 下载历史 */}
        {historyTasks.length > 0 && (
          <section className="mt-7">
            <div className="mb-2.5 flex items-center justify-between gap-2 px-1">
              <div className="flex items-center gap-2">
                <h2 className="text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                  下载历史
                </h2>
                <span className="rounded-full bg-zinc-200/60 px-1.5 py-0.5 font-mono text-[9.5px] text-zinc-500 dark:bg-white/[0.08] dark:text-zinc-400">
                  {historyTasks.length}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {missingHistoryCount > 0 && (
                  <button
                    type="button"
                    onClick={() => void clearMissingHistory()}
                    title="仅移除本地文件已不存在的历史记录"
                    className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] text-amber-600 transition-colors hover:bg-amber-500/10 dark:text-amber-400"
                  >
                    <AlertTriangle className="h-3 w-3" />
                    清理失效 ({missingHistoryCount})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void clearHistory()}
                  title="清空历史记录，不会删除已下载文件"
                  className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] text-zinc-400 transition-colors hover:bg-white/80 hover:text-zinc-700 dark:text-zinc-500 dark:hover:bg-white/[0.06] dark:hover:text-zinc-200"
                >
                  <Trash2 className="h-3 w-3" />
                  清空历史
                </button>
              </div>
            </div>
            <div className="glass-card max-h-[420px] divide-y divide-zinc-200/50 overflow-y-auto rounded-[20px] dark:divide-white/[0.06]">
              {historyTasks.map(renderTaskRow)}
            </div>
          </section>
        )}
      </main>

      {/* 轻量操作反馈 Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 px-4"
        >
          <button
            type="button"
            onClick={() => {
              if (toast.scrollToQueue) {
                queueSectionRef.current?.scrollIntoView({
                  behavior: "smooth",
                  block: "start",
                });
              }
              setToast(null);
            }}
            className={`glass-card inline-flex items-center gap-2 rounded-full px-4 py-2 text-[12px] font-medium shadow-lg transition-transform hover:scale-[1.02] ${
              toast.tone === "error"
                ? "border-red-300/80 text-red-600 dark:border-red-500/40 dark:text-red-400"
                : "text-zinc-800 dark:text-zinc-100"
            }`}
          >
            {toast.tone === "error" ? (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />
            ) : (
              <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
            )}
            <span>{toast.message}</span>
            {toast.scrollToQueue && (
              <span className="font-mono text-[10px] text-accent">查看队列</span>
            )}
          </button>
        </div>
      )}
    </div>
  );
}

function isLocalAudioFile(filePath: string): boolean {
  return /\.(mp3|m4a|aac|flac|wav|ogg|opus)$/i.test(filePath);
}

function TaskRow({
  task,
  fileManagerName,
  downloadDir,
  onCancel,
  onRetry,
  onDelete,
  onOpen,
}: {
  task: DownloadTask;
  fileManagerName: string;
  downloadDir: string;
  onCancel: (taskId: string) => void;
  onRetry: (task: DownloadTask) => void;
  onDelete: (taskId: string) => void;
  onOpen: (taskId: string, filePath?: string) => void;
}) {
  const [showLog, setShowLog] = useState(false);
  const [showLocalPlayer, setShowLocalPlayer] = useState(false);
  const [localPlayError, setLocalPlayError] = useState(false);
  const active = isActiveStatus(task.status);
  const done = task.status === "done";
  const progress = done || task.status === "merging" ? 100 : task.progress;
  const localPreviewUrl =
    done && !task.missing && task.filePath
      ? `/api/preview/local?path=${encodeURIComponent(task.filePath)}&downloadDir=${encodeURIComponent(downloadDir)}`
      : null;

  return (
    <div className="px-4 py-3.5">
      <div className="flex items-start gap-3">
        <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-zinc-100 dark:bg-zinc-800">
          {task.thumbnail ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={task.thumbnail}
              alt=""
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-zinc-300 dark:text-zinc-600">
              <ArrowDownToLine className="h-4 w-4" />
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <p className="truncate text-[12.5px] font-medium text-zinc-800 dark:text-zinc-100">
              {task.title}
            </p>
            <span className="shrink-0 font-mono text-[9.5px] text-zinc-400 dark:text-zinc-500">
              {task.formatLabel}
            </span>
          </div>

          <div className="mt-2 flex items-center gap-2.5">
            <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-zinc-200/70 dark:bg-white/10">
              <div
                className={`h-full rounded-full transition-[width] duration-300 ease-out ${
                  done
                    ? "bg-emerald-500"
                    : task.status === "merging"
                      ? "accent-progress-fill animate-pulse"
                      : task.status === "queued"
                        ? "bg-zinc-300 dark:bg-zinc-700"
                        : task.status === "error" || task.status === "canceled"
                          ? "bg-zinc-300 dark:bg-zinc-700"
                          : "accent-progress-fill"
                }`}
                style={{ width: `${Math.min(100, Math.max(progress, 0))}%` }}
              />
            </div>
            <span
              className={`shrink-0 font-mono text-[10.5px] tabular-nums ${
                done
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-zinc-500 dark:text-zinc-400"
              }`}
            >
              {task.status === "queued" ? "排队" : `${Math.round(progress)}%`}
            </span>
          </div>

          <div className="mt-1.5 flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 text-[11px]">
              {task.status === "queued" && (
                <>
                  <Clock className="h-3 w-3 text-zinc-400 dark:text-zinc-500" />
                  <span className="text-zinc-500 dark:text-zinc-400">
                    排队等待空闲通道…
                  </span>
                </>
              )}
              {task.status === "downloading" && (
                <span className="text-zinc-500 dark:text-zinc-400">下载中</span>
              )}
              {task.status === "merging" && (
                <>
                  <Loader2 className="h-3 w-3 animate-spin text-zinc-400" />
                  <span className="text-zinc-500 dark:text-zinc-400">
                    合并 / 封装处理中…
                  </span>
                </>
              )}
              {done && task.missing && (
                <>
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                  <span className="text-amber-600 dark:text-amber-400">
                    文件已被删除
                  </span>
                </>
              )}
              {done && !task.missing && (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                  <span className="text-emerald-600 dark:text-emerald-400">
                    已完成
                  </span>
                </>
              )}
              {task.status === "canceled" && (
                <span className="text-zinc-400 dark:text-zinc-500">已取消</span>
              )}
              {task.status === "error" && (
                <>
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />
                  <span className="truncate text-red-600 dark:text-red-400">
                    {task.error || "下载失败"}
                  </span>
                </>
              )}
            </span>

            <span className="flex shrink-0 items-center gap-2 font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
              {task.status === "downloading" && task.speed && (
                <span>{task.speed}</span>
              )}
              {task.status === "downloading" && task.eta && (
                <span>ETA {task.eta}</span>
              )}
              {active && (
                <button
                  type="button"
                  onClick={() => onCancel(task.id)}
                  title="取消任务"
                  className="rounded-full p-1 text-zinc-400 transition-colors hover:bg-zinc-200/60 hover:text-zinc-700 dark:hover:bg-white/10 dark:hover:text-zinc-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
              {task.status === "error" && task.errorLog && (
                <button
                  type="button"
                  onClick={() => setShowLog((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-full border border-zinc-200/80 bg-white/80 px-2 py-1 text-[10px] font-medium text-zinc-500 transition-colors hover:border-zinc-300 hover:text-zinc-800 dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-400 dark:hover:text-zinc-200"
                >
                  <Terminal className="h-3 w-3" />
                  {showLog ? "收起日志" : "日志"}
                </button>
              )}
              {(task.status === "error" || task.status === "canceled") && (
                <button
                  type="button"
                  onClick={() => onRetry(task)}
                  className="inline-flex items-center gap-1 rounded-full border border-zinc-200/80 bg-white/80 px-2 py-1 text-[10px] font-medium text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-white dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-300 dark:hover:border-white/20"
                >
                  <RefreshCw className="h-3 w-3" />
                  重试
                </button>
              )}
              {done && localPreviewUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setShowLocalPlayer((v) => !v);
                    setLocalPlayError(false);
                  }}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[10px] font-medium transition-colors ${
                    showLocalPlayer
                      ? "sidebar-item-active"
                      : "border-zinc-200/80 bg-white/80 text-zinc-600 hover:border-zinc-300 hover:bg-white dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-300 dark:hover:border-white/20"
                  }`}
                >
                  <Play className="h-2.5 w-2.5 fill-current" />
                  {showLocalPlayer ? "收起" : "预览"}
                </button>
              )}
              {done && (
                <button
                  type="button"
                  disabled={task.missing}
                  onClick={() => onOpen(task.id, task.filePath)}
                  title={
                    task.missing
                      ? "文件可能已被删除或移动"
                      : `在 ${fileManagerName} 中显示`
                  }
                  className="inline-flex items-center gap-1 rounded-full border border-zinc-200/80 bg-white/80 px-2 py-1 text-[10px] font-medium text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-white dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-300 dark:hover:border-white/20 disabled:cursor-not-allowed"
                >
                  <FolderOpen className="h-3 w-3" />
                  {task.missing ? "文件不存在" : `在 ${fileManagerName} 中显示`}
                </button>
              )}
              {!active && (
                <button
                  type="button"
                  onClick={() => onDelete(task.id)}
                  title="删除记录（不会删除文件）"
                  aria-label="删除记录"
                  className="rounded-full p-1 text-zinc-400 transition-colors hover:bg-red-500/10 hover:text-red-500"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </span>
          </div>
        </div>
      </div>

      {showLocalPlayer && localPreviewUrl && task.filePath && (
        <div className="glass-subcard mt-2.5 rounded-xl p-2.5">
          {localPlayError ? (
            <p className="flex items-center gap-1.5 text-[11px] text-amber-600 dark:text-amber-400">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              当前浏览器不支持该编码格式，请点击「在 {fileManagerName} 中显示」使用本地播放器打开。
            </p>
          ) : isLocalAudioFile(task.filePath) ? (
            <audio
              controls
              autoPlay
              preload="metadata"
              src={localPreviewUrl}
              onError={() => setLocalPlayError(true)}
              className="w-full"
            />
          ) : (
            <video
              controls
              autoPlay
              playsInline
              preload="metadata"
              src={localPreviewUrl}
              onError={() => setLocalPlayError(true)}
              className="max-h-64 w-full rounded-[6.5px] bg-black"
            />
          )}
        </div>
      )}

      {showLog && task.errorLog && (
        <pre className="mt-2.5 max-h-40 overflow-auto rounded-xl border border-zinc-200 bg-zinc-950 p-3 font-mono text-[10px] leading-4 text-zinc-200 dark:border-white/10">
          {task.errorLog}
        </pre>
      )}
    </div>
  );
}

function PlatformMarqueeRow({
  label,
  region,
  direction,
  platforms,
}: {
  label: string;
  region: PlatformRegion;
  direction: "left" | "right";
  platforms: PlatformRule[];
}) {
  const Icon = region === "global" ? Globe : MapPin;

  const renderHalfTrack = (hidden: boolean) => (
    <div
      aria-hidden={hidden || undefined}
      className="flex shrink-0 items-center gap-2.5 pr-2.5"
    >
      {[0, 1].map((dup) =>
        platforms.map((platform) => (
          <PlatformBadge
            key={`${hidden ? "clone" : "main"}-${dup}-${platform.id}`}
            platform={platform}
            tabIndex={hidden ? -1 : undefined}
          />
        ))
      )}
    </div>
  );

  return (
    <div className="marquee-lane flex items-center gap-2.5">
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-zinc-200/80 bg-zinc-200/45 px-2.5 py-1 text-[10px] font-medium text-zinc-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-zinc-300">
        <Icon className="h-3 w-3 text-zinc-400 dark:text-zinc-400" />
        {label}
      </span>
      <div className="marquee-mask relative min-w-0 flex-1 overflow-hidden py-0.5">
        <div
          className={`flex w-max ${
            direction === "left" ? "marquee-track-left" : "marquee-track-right"
          }`}
        >
          {renderHalfTrack(false)}
          {renderHalfTrack(true)}
        </div>
      </div>
    </div>
  );
}

function PlatformBadge({
  platform,
  tabIndex,
}: {
  platform: PlatformRule;
  tabIndex?: number;
}) {
  const needsCookie = platform.cookiePolicy === "required";
  const hint =
    platform.cookieHint ||
    (platform.region === "cn"
      ? `${platform.label}：公开内容免登录，国内自动直连`
      : `${platform.label}：公开内容免登录`);

  return (
    <a
      href={platform.homeUrl}
      target="_blank"
      rel="noopener noreferrer"
      tabIndex={tabIndex}
      title={`${hint}（点击打开 ${platform.label}）`}
      className="inline-flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-full border border-zinc-200/70 bg-white/75 py-1.5 pl-2 pr-3 text-[11px] font-medium text-zinc-600 transition-all hover:border-zinc-300 hover:bg-white hover:text-zinc-900 hover:shadow-sm active:scale-[0.98] dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-300 dark:hover:border-white/20 dark:hover:bg-white/[0.1] dark:hover:text-white"
    >
      <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center overflow-hidden rounded-[5px] bg-white ring-1 ring-black/[0.06]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={platform.icon}
          alt=""
          width={18}
          height={18}
          className={`h-full w-full ${
            platform.id === "bilibili"
              ? "object-contain p-[1.5px]"
              : platform.id === "netease"
                ? "scale-[1.14] object-cover"
                : "object-cover"
          }`}
        />
      </span>
      <span>{platform.label}</span>
      {needsCookie && (
        <span className="ml-0.5 inline-flex items-center gap-0.5 text-[9px] text-amber-600 dark:text-amber-400">
          <Lock className="h-2.5 w-2.5 text-amber-500" />
          需Cookie
        </span>
      )}
    </a>
  );
}
