import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import {
  DOWNLOADS_DIR,
  TOOL_ENV,
  buildProxyArgs,
  errorMessage,
  formatDuration,
  installCommandForPlatform,
  lastMeaningfulLine,
  normalizeClipTimestamp,
  normalizeDownloadSettings,
  platformErrorHint,
  resolveOrganizedDir,
  resolveSafeDownloadDir,
  type CookieBrowser,
} from "@/lib/media";
import {
  detectRegionByUrl,
  resolvePlatformLabel,
  type NetworkSettings,
  type PlatformRegion,
} from "@/lib/platforms";
import type { DownloadSettings } from "@/lib/settings";
import { registerPreviewStream } from "@/lib/preview-registry";
import { normalizeMediaUrl } from "@/lib/url-normalizer";
import {
  buildQishuiPresets,
  isQishuiUrl,
  parseQishuiTrack,
} from "@/lib/extractors/qishui";
import {
  formatBytes,
  type ClipRange,
  type MediaEntryItem,
  type ParsedMedia,
  type ParsedPreset,
  type PreviewMediaInfo,
  type SubtitleOption,
  type SubtitlePreference,
} from "@/lib/extractors/types";

const execFileAsync = promisify(execFile);

/** 常见纯音频容器扩展名（用于识别 vcodec=none 的音频流） */
const AUDIO_EXTS = new Set([
  "mp3",
  "m4a",
  "flac",
  "aac",
  "ogg",
  "opus",
  "wav",
  "weba",
  "m4b",
  "aiff",
  "ape",
]);

interface YtDlpFragment {
  duration?: number | null;
}

interface YtDlpFormat {
  url?: string | null;
  protocol?: string | null;
  format_id?: string | null;
  height?: number | null;
  ext?: string | null;
  vcodec?: string | null;
  acodec?: string | null;
  audio_ext?: string | null;
  abr?: number | null;
  filesize?: number | null;
  filesize_approx?: number | null;
  tbr?: number | null;
  duration?: number | string | null;
  fragments?: YtDlpFragment[] | null;
  http_headers?: Record<string, string> | null;
}

interface YtDlpInfo {
  _type?: string;
  id?: string;
  title?: string;
  thumbnail?: string;
  thumbnails?: { url?: string }[];
  duration?: number | string | null;
  duration_string?: string | null;
  extractor?: string;
  extractor_key?: string;
  uploader?: string;
  webpage_url?: string;
  url?: string;
  formats?: YtDlpFormat[];
  subtitles?: Record<string, unknown[]> | null;
  automatic_captions?: Record<string, unknown[]> | null;
  http_headers?: Record<string, string> | null;
  entries?: (YtDlpInfo | null)[] | null;
}

export function parsePositiveSeconds(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0
      ? Math.max(1, Math.round(value))
      : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 0) {
      return Math.max(1, Math.round(numeric));
    }
  }
  return null;
}

/** 解析 yt-dlp 的 duration_string（如 "0:45"、"1:23"、"1:02:03"） */
export function parseDurationString(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || !/^\d+(?::\d{1,2}){0,2}(?:\.\d+)?$/.test(trimmed)) {
    return null;
  }
  const parts = trimmed.split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;

  let seconds = 0;
  for (const part of parts) {
    seconds = seconds * 60 + part;
  }
  return seconds > 0 ? Math.max(1, Math.round(seconds)) : null;
}

/** 从元数据、分片列表（HLS/DASH）中尽力提取视频时长 */
export function extractDurationFromMetadata(
  primary: YtDlpInfo,
  root: YtDlpInfo
): number | null {
  const direct =
    parsePositiveSeconds(primary.duration) ??
    parsePositiveSeconds(root.duration) ??
    parseDurationString(primary.duration_string) ??
    parseDurationString(root.duration_string);
  if (direct) return direct;

  const formats = primary.formats ?? root.formats ?? [];
  for (const format of formats) {
    const formatDuration = parsePositiveSeconds(format.duration);
    if (formatDuration) return formatDuration;

    if (Array.isArray(format.fragments) && format.fragments.length > 0) {
      const sum = format.fragments.reduce((acc, fragment) => {
        const d = fragment?.duration;
        return typeof d === "number" && Number.isFinite(d) && d > 0
          ? acc + d
          : acc;
      }, 0);
      if (sum > 0) return Math.max(1, Math.round(sum));
    }
  }

  return null;
}

function buildProbeEnv(
  region: PlatformRegion,
  network: NetworkSettings
): NodeJS.ProcessEnv {
  if (region !== "cn" || !network.cnDirect) return TOOL_ENV;
  const env: NodeJS.ProcessEnv = { ...TOOL_ENV };
  for (const key of [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
  ]) {
    delete env[key];
  }
  return env;
}

/**
 * 当站点元数据未返回 duration（常见于小红书、部分 Instagram 帖子）时，
 * 用 ffprobe 轻量探测远端流头部时长（仅拉取极少字节，限时 4 秒，失败静默忽略）。
 */
async function probeRemoteDuration(
  primary: YtDlpInfo,
  region: PlatformRegion,
  network: NetworkSettings
): Promise<number | null> {
  const formats = primary.formats ?? [];
  const candidates = formats.filter(
    (format) => typeof format.url === "string" && /^https?:\/\//i.test(format.url)
  );
  if (candidates.length === 0) return null;

  const chosen =
    candidates.find((format) => format.ext === "mp4" || format.ext === "m4a") ??
    candidates[0];
  const streamUrl = chosen.url as string;

  const args = ["-v", "error"];
  const rawHeaders = chosen.http_headers ?? primary.http_headers;
  if (rawHeaders && typeof rawHeaders === "object") {
    const allowed = new Set(["user-agent", "referer", "cookie", "origin"]);
    const headerLines = Object.entries(rawHeaders)
      .filter(
        ([key, val]) =>
          allowed.has(key.toLowerCase()) &&
          typeof val === "string" &&
          val.trim() &&
          !/[\r\n]/.test(key) &&
          !/[\r\n]/.test(val)
      )
      .map(([key, val]) => `${key}: ${val}`);
    if (headerLines.length > 0) {
      args.push("-headers", `${headerLines.join("\r\n")}\r\n`);
    }
  }

  args.push(
    "-show_entries",
    "format=duration",
    "-of",
    "default=nw=1:nk=1",
    streamUrl
  );

  try {
    const { stdout } = await execFileAsync("ffprobe", args, {
      env: buildProbeEnv(region, network),
      timeout: 4000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    return parsePositiveSeconds(stdout.trim());
  } catch {
    return null;
  }
}

/** 最后兜底：若同时有文件体积与码率，按 filesize * 8 / (tbr * 1000) 估算 */
function estimateDurationFromFormats(formats: YtDlpFormat[]): number | null {
  for (const format of formats) {
    const size = format.filesize ?? format.filesize_approx;
    if (
      typeof size === "number" &&
      size > 0 &&
      typeof format.tbr === "number" &&
      format.tbr > 0
    ) {
      const seconds = (size * 8) / (format.tbr * 1000);
      if (Number.isFinite(seconds) && seconds >= 1 && seconds <= 86_400) {
        return Math.round(seconds);
      }
    }
  }
  return null;
}

export class ParseRouteError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** 优先使用 yt-dlp 给出的体积，缺失时按码率 × 时长估算 */
function estimateBytes(
  format: YtDlpFormat | undefined,
  duration: number | null
): number | null {
  if (!format) return null;
  const direct = format.filesize ?? format.filesize_approx;
  if (typeof direct === "number" && direct > 0) return direct;
  if (duration && typeof format.tbr === "number" && format.tbr > 0) {
    return (format.tbr * 1000 * duration) / 8;
  }
  return null;
}

/** 码率（kbps）：优先 abr，其次 tbr */
function audioBitrate(format: YtDlpFormat): number | null {
  const value = format.abr ?? format.tbr;
  return typeof value === "number" && value > 0 ? Math.round(value) : null;
}

/**
 * 判断是否为纯音频流：
 * 网易云等平台只给出 vcodec=none 的音频条目（acodec 可能为 null），
 * 因此不能只看 acodec，否则音乐资源会被误判成「没有音频」而丢失码率与体积。
 */
function isAudioOnlyFormat(format: YtDlpFormat): boolean {
  if (format.vcodec && format.vcodec !== "none") return false;
  if (format.acodec && format.acodec !== "none") return true;
  const ext = (format.ext ?? "").toLowerCase();
  if (AUDIO_EXTS.has(ext)) return true;
  const audioExt = (format.audio_ext ?? "").toLowerCase();
  return Boolean(audioExt && audioExt !== "none");
}

/** 整个资源是否为纯音频（音乐平台） */
function isAudioOnlyMedia(formats: YtDlpFormat[]): boolean {
  if (formats.length === 0) return false;
  const hasVideo = formats.some(
    (format) =>
      typeof format.height === "number" &&
      format.height > 0 &&
      format.vcodec &&
      format.vcodec !== "none"
  );
  if (hasVideo) return false;
  return formats.some(isAudioOnlyFormat);
}

/** 判断画质档位是否为纯音频（无需走 macOS 视频兼容转码链路） */
export function isAudioFormatType(value: unknown): boolean {
  if (value === "mp3") return true;
  return typeof value === "string" && value.startsWith("audio:");
}

/** 生成 yt-dlp 格式选择器：优先精确 format_id，退化到按扩展名挑选 */
function buildAudioSelector(format: YtDlpFormat): string {
  const formatId = format.format_id ?? "";
  if (/^[A-Za-z0-9._-]+$/.test(formatId)) return formatId;
  const ext = (format.ext ?? "").toLowerCase();
  return ext ? `ba[ext=${ext}]` : "ba";
}

/** 纯音频档位：直接下载平台原始流，不做任何转码（零 CPU 占用、无二次有损） */
function buildAudioPresets(
  formats: YtDlpFormat[],
  duration: number | null
): ParsedPreset[] {
  const seen = new Set<string>();
  const presets: ParsedPreset[] = [];

  const ranked = [...formats].sort((a, b) => {
    const bitrateDiff = (audioBitrate(b) ?? 0) - (audioBitrate(a) ?? 0);
    if (bitrateDiff !== 0) return bitrateDiff;
    return (
      (b.filesize ?? b.filesize_approx ?? 0) -
      (a.filesize ?? a.filesize_approx ?? 0)
    );
  });

  for (const format of ranked) {
    const ext = (format.ext ?? "").toLowerCase() || "audio";
    const bitrate = audioBitrate(format);
    const dedupeKey = `${ext}:${bitrate ?? 0}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    presets.push({
      key: `audio:${buildAudioSelector(format)}`,
      label: `原始音频 ${ext.toUpperCase()}${bitrate ? ` · ${bitrate}k` : ""}`,
      size: formatBytes(estimateBytes(format, duration)),
      available: true,
      ext,
      bitrate,
      kind: "audio",
    });
  }

  return presets;
}

/** 最佳音频流体积（用于视频档位估算总大小） */
function audioBytesOf(formats: YtDlpFormat[]): number | null {
  const best = [...formats].sort(
    (a, b) => (audioBitrate(b) ?? 0) - (audioBitrate(a) ?? 0)
  )[0];
  if (!best) return null;
  return best.filesize ?? best.filesize_approx ?? null;
}

/**
 * 根据实际可用格式生成画质 / 音质档位，并估算每个档位的文件大小。
 * 纯音频资源（音乐平台）不再伪造「最佳画质 MP4」，只给出真实可用的音频档位。
 */
export function buildPresets(
  formats: YtDlpFormat[],
  duration: number | null
): ParsedPreset[] {
  const videoFormats = formats.filter(
    (format) =>
      typeof format.height === "number" &&
      format.height > 0 &&
      format.vcodec &&
      format.vcodec !== "none"
  );
  const audioFormats = formats.filter(isAudioOnlyFormat);
  const audioPresets = buildAudioPresets(audioFormats, duration);

  // 纯音频资源：只提供音频档位
  if (videoFormats.length === 0) {
    if (audioPresets.length === 0) {
      return [
        {
          key: "best",
          label: "最佳画质 MP4",
          size: null,
          available: true,
          kind: "video",
        },
      ];
    }

    // 原始流已经是 MP3 时无需再转码，避免无意义的二次有损
    if (audioPresets[0].ext !== "mp3") {
      audioPresets.push({
        key: "mp3",
        label: "转码 MP3",
        size: null,
        available: true,
        ext: "mp3",
        bitrate: null,
        kind: "audio",
      });
    }

    return audioPresets;
  }

  // 取最高 6 档，避免不同平台格式过多导致选项爆炸
  const heights = Array.from(
    new Set(videoFormats.map((format) => format.height as number))
  )
    .sort((a, b) => b - a)
    .slice(0, 6);

  const presets: ParsedPreset[] = heights.map((height) => {
    const candidates = videoFormats.filter((format) => format.height === height);
    const chosen =
      candidates.find((format) => format.ext === "mp4") ??
      [...candidates].sort((a, b) => (b.tbr ?? 0) - (a.tbr ?? 0))[0];
    const hasAudio = Boolean(chosen?.acodec && chosen.acodec !== "none");
    const videoBytes = estimateBytes(chosen, duration);
    const totalBytes =
      videoBytes === null
        ? null
        : videoBytes + (hasAudio ? 0 : (audioBytesOf(audioFormats) ?? 0));

    return {
      key: `${height}p`,
      label: `${height}p MP4`,
      height,
      size: formatBytes(totalBytes),
      available: true,
      kind: "video",
    };
  });

  if (presets.length === 0) {
    const fallback = [...videoFormats].sort(
      (a, b) => (b.tbr ?? 0) - (a.tbr ?? 0)
    )[0];
    presets.push({
      key: "best",
      label: "最佳画质 MP4",
      size: formatBytes(estimateBytes(fallback, duration)),
      available: true,
      kind: "video",
    });
  }

  // 「原始音频」档位：只下载音频流，不再先下整段视频再抽音轨
  const nativeAudio = audioPresets[0];
  const bestAudioFormat = [...audioFormats].sort(
    (a, b) => (audioBitrate(b) ?? 0) - (audioBitrate(a) ?? 0)
  )[0];
  if (nativeAudio) {
    presets.push({
      ...nativeAudio,
      label: `仅音频 ${(nativeAudio.ext ?? "").toUpperCase()}`,
    });
  }

  /**
   * 仅当源文件不会是 MP3 时才提供「仅音频 MP3」转码档位：
   * 源本身是 .MP3 时，yt-dlp 的 ExtractAudio 会把目标写成同名 .mp3，
   * 在 macOS 大小写不敏感的 APFS 上等同于源文件，转码后会被 yt-dlp 自己删除。
   */
  if (!nativeAudio || nativeAudio.ext !== "mp3") {
    presets.push({
      key: "mp3",
      label: "仅音频 MP3",
      size: formatBytes(estimateBytes(bestAudioFormat, duration)),
      available: true,
      ext: "mp3",
      bitrate: null,
      kind: "audio",
    });
  }

  return presets;
}


/**
 * 画质选择参数：
 * 同时优先 H.264 (avc1) 与 HEVC (hvc1/hev1)（macOS QuickTime 原生解码 HEVC，避免漏掉 B 站高清流）
 */
export function resolveFormatArgs(value: unknown): string[] | null {
  if (value === "mp3") {
    /**
     * 只取音频流再转码：相比旧版「先按 best 下整段视频再抽音轨」，
     * 下载体积与磁盘写入可下降一个数量级，转码耗时也随之大幅缩短。
     */
    return ["-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0"];
  }
  if (typeof value === "string" && value.startsWith("audio:")) {
    // 原始音频流：完全不做转码，直接落盘平台原始容器（零 CPU、零二次有损）
    const selector = value.slice("audio:".length).trim();
    if (selector) {
      return ["-f", `${selector}/ba`];
    }
  }
  if (value === "best") {
    return [
      "-f",
      "bestvideo[vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]/bestvideo[vcodec^=hev1]+bestaudio/bestvideo[vcodec^=hvc1]+bestaudio/bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best[ext=mp4]/best",
      "--merge-output-format",
      "mp4",
    ];
  }

  if (typeof value === "string") {
    const match = value.match(/^(\d{3,4})p$/);
    if (match) {
      const height = Number(match[1]);
      if (height >= 144 && height <= 4320) {
        return [
          "-f",
          `bestvideo[height<=${height}][vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${height}][vcodec^=hev1]+bestaudio/bestvideo[height<=${height}][vcodec^=hvc1]+bestaudio/bestvideo[height<=${height}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${height}]+bestaudio/best[height<=${height}][ext=mp4]/best`,
          "--merge-output-format",
          "mp4",
        ];
      }
    }
  }

  return null;
}

/** 常用字幕语言展示名与排序权重 */
const SUBTITLE_LABELS: Record<string, { label: string; rank: number }> = {
  "zh-Hans": { label: "简体中文", rank: 1 },
  "zh-CN": { label: "简体中文", rank: 2 },
  zh: { label: "中文", rank: 3 },
  "zh-Hant": { label: "繁体中文", rank: 4 },
  "zh-TW": { label: "繁体中文", rank: 5 },
  "zh-HK": { label: "繁体中文 (香港)", rank: 6 },
  en: { label: "English", rank: 10 },
  "en-US": { label: "English (US)", rank: 11 },
  "en-GB": { label: "English (UK)", rank: 12 },
  ja: { label: "日本語", rank: 20 },
  ko: { label: "한국어", rank: 21 },
};

/** 从 yt-dlp 元数据中提取常用字幕列表（人工字幕优先，其次自动字幕，最多 8 项） */
export function extractSubtitles(info: YtDlpInfo): SubtitleOption[] {
  const seen = new Set<string>();
  const items: (SubtitleOption & { rank: number })[] = [];

  const collect = (
    map: Record<string, unknown[]> | null | undefined,
    auto: boolean
  ) => {
    if (!map || typeof map !== "object") return;
    for (const [lang, tracks] of Object.entries(map)) {
      if (!Array.isArray(tracks) || tracks.length === 0) continue;
      if (!/^[A-Za-z0-9_-]{2,20}$/.test(lang)) continue;
      if (lang === "live_chat") continue;
      const lower = lang.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);

      const known = SUBTITLE_LABELS[lang];
      const baseRank = known?.rank ?? 50;
      const label = known
        ? `${known.label}${auto ? " (自动)" : ""}`
        : `${lang}${auto ? " (自动)" : ""}`;
      items.push({
        lang,
        label,
        auto,
        rank: auto ? baseRank + 100 : baseRank,
      });
    }
  };

  collect(info.subtitles, false);
  collect(info.automatic_captions, true);

  return items
    .sort((a, b) => a.rank - b.rank || a.lang.localeCompare(b.lang))
    .slice(0, 8)
    .map(({ lang, label, auto }) => ({ lang, label, auto }));
}

/** 提取合集/分P/播放列表的子条目（最多 50 项，防止大列表拖垮内存） */
function extractEntries(
  info: YtDlpInfo,
  fallbackUrl: string
): MediaEntryItem[] {
  if (!Array.isArray(info.entries) || info.entries.length <= 1) return [];

  const result: MediaEntryItem[] = [];
  for (let i = 0; i < info.entries.length && result.length < 50; i += 1) {
    const item = info.entries[i];
    if (!item || typeof item !== "object") continue;

    const entryUrl =
      (typeof item.webpage_url === "string" && /^https?:\/\//i.test(item.webpage_url)
        ? item.webpage_url
        : typeof item.url === "string" && /^https?:\/\//i.test(item.url)
          ? item.url
          : null) ?? fallbackUrl;

    const durationSeconds = extractDurationFromMetadata(item, item);
    const thumb =
      item.thumbnail ||
      (Array.isArray(item.thumbnails)
        ? [...item.thumbnails].reverse().find((t) => t?.url)?.url
        : undefined) ||
      null;

    result.push({
      id: item.id || `entry-${i + 1}`,
      title: item.title?.trim() || `第 ${i + 1} 项`,
      url: entryUrl,
      duration: formatDuration(durationSeconds),
      durationSeconds,
      thumbnail: thumb,
    });
  }
  return result;
}

/** 按档位选择输出模板：转码走暂存目录，原生流直落目标目录 */
export function buildOutputTemplate(
  formatType: string,
  outputDir: string = DOWNLOADS_DIR,
  stagingDir: string = path.join(outputDir, ".lmf-staging")
): string {
  if (formatType === "mp3") {
    return path.join(stagingDir, "%(title).80s_%(id)s.%(ext)s");
  }
  return path.join(outputDir, "%(title).80s_%(id)s.%(ext)s");
}

async function runYtDlpJson(args: string[]): Promise<string> {
  const result = await execFileAsync("yt-dlp", args, {
    env: TOOL_ENV,
    timeout: 90_000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return result.stdout;
}

const PREVIEW_AUDIO_MIME: Record<string, string> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
  wav: "audio/wav",
  webm: "audio/webm",
  weba: "audio/webm",
};

function sanitizePreviewHeaders(
  raw: Record<string, string> | null | undefined
): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const allowed = new Set(["user-agent", "referer", "cookie", "origin"]);
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (
      allowed.has(key.toLowerCase()) &&
      typeof val === "string" &&
      val.trim() &&
      !/[\r\n]/.test(key) &&
      !/[\r\n]/.test(val)
    ) {
      out[key] = val.trim();
    }
  }
  return out;
}

function isDirectPlayableUrl(format: YtDlpFormat): boolean {
  const url = format.url;
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return false;
  if (/\.m3u8(?:$|\?)|\.mpd(?:$|\?)/i.test(url)) return false;
  const proto = (format.protocol ?? "").toLowerCase();
  if (
    proto.includes("m3u8") ||
    proto.includes("dash") ||
    proto.includes("ism") ||
    proto.includes("rtmp") ||
    proto.includes("rtsp")
  ) {
    return false;
  }
  return true;
}

/**
 * 从解析出的格式列表中挑选一条浏览器原生可直接播放的流（支持 Range 拖动），
 * 经由受限的本地代理提供下载前预览与片段试播：
 * 1. 优先单轨含音视频的 MP4/WebM（兼容 Instagram / 小红书 / TikTok 等未显式标明 acodec 的渐进式 MP4）
 * 2. 若站点为 DASH 音视频分离（如 B 站 / YouTube），自动配对一条视频流 + 一条音频流供前端同步有声播放
 */
export function registerPlayablePreview(
  primary: YtDlpInfo,
  formats: YtDlpFormat[],
  audioOnly: boolean
): PreviewMediaInfo | null {
  const directFormats = formats.filter(isDirectPlayableUrl);
  if (directFormats.length === 0) return null;

  const pickAudioTrack = () => {
    const audioCandidates = directFormats
      .filter((f) => {
        if (f.vcodec && f.vcodec !== "none") return false;
        const ext = (f.ext ?? "").toLowerCase();
        return ext in PREVIEW_AUDIO_MIME;
      })
      .sort((a, b) => (audioBitrate(b) ?? 0) - (audioBitrate(a) ?? 0));
    return audioCandidates[0] ?? null;
  };

  if (audioOnly) {
    const chosen = pickAudioTrack();
    if (!chosen?.url) return null;
    const ext = (chosen.ext ?? "m4a").toLowerCase();
    const token = registerPreviewStream({
      url: chosen.url,
      headers: sanitizePreviewHeaders(chosen.http_headers ?? primary.http_headers),
      kind: "audio",
      mimeType: PREVIEW_AUDIO_MIME[ext] || "audio/mp4",
    });
    return { token, kind: "audio" };
  }

  const scoreVideo = (f: YtDlpFormat): number => {
    let s = 0;
    const ext = (f.ext ?? "").toLowerCase();
    const vcodec = (f.vcodec ?? "").toLowerCase();
    const height = f.height ?? 0;
    if (ext === "mp4") s += 100;
    if (vcodec.startsWith("avc1") || vcodec.includes("h264")) s += 50;
    else if (!vcodec) s += 20;
    if (height >= 360 && height <= 720) s += 40;
    else if (height > 720 && height <= 1080) s += 25;
    else if (height > 0 && height < 360) s += 10;
    return s;
  };

  // 1) 优先单轨含音视频的渐进式流（注意：Instagram / 小红书等渐进式 MP4 的 acodec 常为 null/undefined，仅排除明确 "none"）
  const muxedVideos = directFormats.filter((f) => {
    const ext = (f.ext ?? "").toLowerCase();
    if (ext !== "mp4" && ext !== "webm") return false;
    if (f.vcodec === "none" || f.acodec === "none") return false;
    const looksLikeVideo =
      Boolean(f.vcodec) || (typeof f.height === "number" && f.height > 0);
    return looksLikeVideo;
  });

  if (muxedVideos.length > 0) {
    const chosen = [...muxedVideos].sort((a, b) => scoreVideo(b) - scoreVideo(a))[0];
    if (chosen?.url) {
      const ext = (chosen.ext ?? "mp4").toLowerCase();
      const token = registerPreviewStream({
        url: chosen.url,
        headers: sanitizePreviewHeaders(chosen.http_headers ?? primary.http_headers),
        kind: "video",
        mimeType: ext === "webm" ? "video/webm" : "video/mp4",
      });
      return { token, kind: "video" };
    }
  }

  // 2) 回退 DASH 音视频分离流（如 B 站 / YouTube）：视频流 + 伴音流双轨同步预览
  const videoOnlyStreams = directFormats.filter((f) => {
    const ext = (f.ext ?? "").toLowerCase();
    if (ext !== "mp4" && ext !== "webm") return false;
    return Boolean(f.vcodec && f.vcodec !== "none" && f.acodec === "none");
  });

  if (videoOnlyStreams.length > 0) {
    const chosenVideo = [...videoOnlyStreams].sort(
      (a, b) => scoreVideo(b) - scoreVideo(a)
    )[0];
    if (chosenVideo?.url) {
      const vExt = (chosenVideo.ext ?? "mp4").toLowerCase();
      const videoToken = registerPreviewStream({
        url: chosenVideo.url,
        headers: sanitizePreviewHeaders(
          chosenVideo.http_headers ?? primary.http_headers
        ),
        kind: "video",
        mimeType: vExt === "webm" ? "video/webm" : "video/mp4",
      });

      const chosenAudio = pickAudioTrack();
      let audioToken: string | null = null;
      if (chosenAudio?.url) {
        const aExt = (chosenAudio.ext ?? "m4a").toLowerCase();
        audioToken = registerPreviewStream({
          url: chosenAudio.url,
          headers: sanitizePreviewHeaders(
            chosenAudio.http_headers ?? primary.http_headers
          ),
          kind: "audio",
          mimeType: PREVIEW_AUDIO_MIME[aExt] || "audio/mp4",
        });
      }

      return { token: videoToken, kind: "video", audioToken };
    }
  }

  return null;
}

/** 统一解析入口：短链规范化 → yt-dlp 平台增强通道 */
export async function parseMediaLink(options: {
  url: string;
  cookie: CookieBrowser | null;
  network: NetworkSettings;
  includePlaylist?: boolean;
}): Promise<ParsedMedia> {
  const { url, cookie, network, includePlaylist = false } = options;

  // 汽水音乐：yt-dlp 尚无对应 extractor，改走专用解析器 + CDN 直链下载
  if (isQishuiUrl(url.trim())) {
    const track = await parseQishuiTrack(url.trim());
    const previewToken = registerPreviewStream({
      url: track.audioUrl,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36",
        Referer: "https://qishui.douyin.com/",
      },
      kind: "audio",
      mimeType: PREVIEW_AUDIO_MIME[track.ext] || "audio/mp4",
    });
    return {
      id: track.id,
      title: track.title,
      thumbnail: track.cover,
      duration: formatDuration(track.durationSeconds),
      durationSeconds: track.durationSeconds,
      extractor: "汽水音乐",
      platformId: "qishui",
      region: "cn",
      uploader: track.artist,
      webpageUrl: url.trim(),
      normalizedUrl: url.trim(),
      presets: buildQishuiPresets(track),
      audioOnly: true,
      directDownload: track.directDownload,
      preview: { token: previewToken, kind: "audio" },
      subtitles: [],
      entries: [],
      isPlaylist: false,
      hint: track.previewOnly
        ? "该歌曲受版权限制，实际下载到的可能仅为试听片段"
        : null,
    };
  }

  const normalized = await normalizeMediaUrl(url);
  const { platform, normalizedUrl } = normalized;
  const region = platform?.region ?? detectRegionByUrl(normalizedUrl);

  // yt-dlp 增强通道（自动分流国内直连 / 国际代理 + 按需启用浏览器指纹伪装）
  const baseArgs = [
    "--dump-single-json",
    "--no-warnings",
    ...(includePlaylist
      ? ["--flat-playlist", "--playlist-end", "50"]
      : ["--no-playlist"]),
    ...buildProxyArgs(region, network),
  ];
  if (cookie) baseArgs.push("--cookies-from-browser", cookie);

  const attemptArgs = platform?.impersonate
    ? [...baseArgs, "--impersonate", "chrome", normalizedUrl]
    : [...baseArgs, normalizedUrl];

  let stdout: string;
  try {
    stdout = await runYtDlpJson(attemptArgs);
  } catch (error) {
    const stderr =
      typeof (error as { stderr?: unknown }).stderr === "string"
        ? (error as { stderr: string }).stderr
        : "";

    // 若运行环境的 yt-dlp 不支持 impersonate，自动回退一次无指纹参数重试
    if (platform?.impersonate && /impersonate/i.test(stderr)) {
      try {
        stdout = await runYtDlpJson([...baseArgs, normalizedUrl]);
      } catch (retryError) {
        throw formatYtDlpParseError(retryError, platform?.id, Boolean(cookie));
      }
    } else {
      throw formatYtDlpParseError(error, platform?.id, Boolean(cookie));
    }
  }

  let info: YtDlpInfo;
  try {
    info = JSON.parse(stdout) as YtDlpInfo;
  } catch {
    throw new ParseRouteError("无法解析 yt-dlp 返回的元数据", 502);
  }

  const entries = extractEntries(info, normalizedUrl);
  const isPlaylist = entries.length > 1;

  // 多媒体合集 / 轮播帖（如 Instagram Carousel、B 站分 P）的真实时长与格式在 entries[0] 内
  const firstEntry = Array.isArray(info.entries)
    ? info.entries.find(
        (item): item is YtDlpInfo => Boolean(item && typeof item === "object")
      )
    : undefined;
  const primary: YtDlpInfo = firstEntry
    ? {
        ...info,
        ...firstEntry,
        title: isPlaylist
          ? info.title?.trim() || firstEntry.title?.trim()
          : firstEntry.title?.trim() || info.title,
        uploader: firstEntry.uploader ?? info.uploader,
        webpage_url: info.webpage_url || firstEntry.webpage_url,
      }
    : info;

  const thumbnail =
    primary.thumbnail ||
    (Array.isArray(primary.thumbnails)
      ? [...primary.thumbnails].reverse().find((item) => item?.url)?.url
      : undefined) ||
    info.thumbnail ||
    null;

  const formats = primary.formats ?? info.formats ?? [];
  const durationSeconds =
    extractDurationFromMetadata(primary, info) ??
    (isPlaylist ? null : await probeRemoteDuration(primary, region, network)) ??
    estimateDurationFromFormats(formats);

  const rawExtractor =
    primary.extractor_key ||
    primary.extractor ||
    info.extractor_key ||
    info.extractor;
  const extractor = resolvePlatformLabel(rawExtractor, normalizedUrl);

  const hint =
    !cookie && platform?.cookiePolicy === "recommended" && platform.cookieHint
      ? platform.cookieHint
      : null;

  const subtitles = isPlaylist ? [] : extractSubtitles(primary);
  const audioOnly = isAudioOnlyMedia(formats);
  const preview = isPlaylist
    ? null
    : registerPlayablePreview(primary, formats, audioOnly);

  return {
    id: primary.id ?? info.id ?? "",
    title: primary.title?.trim() || info.title?.trim() || "未命名媒体",
    thumbnail,
    duration: formatDuration(durationSeconds),
    durationSeconds,
    extractor,
    platformId: platform?.id ?? null,
    region,
    uploader: primary.uploader ?? info.uploader ?? null,
    webpageUrl: primary.webpage_url || info.webpage_url || normalizedUrl,
    normalizedUrl,
    presets: buildPresets(formats, durationSeconds),
    audioOnly,
    directDownload: null,
    preview,
    subtitles,
    entries,
    isPlaylist,
    hint,
  };
}

function formatYtDlpParseError(
  error: unknown,
  platformId: string | undefined,
  cookieEnabled: boolean
): ParseRouteError {
  if ((error as { code?: unknown }).code === "ENOENT") {
    return new ParseRouteError(
      `系统未检测到 yt-dlp，请先执行 ${installCommandForPlatform()}`,
      503
    );
  }
  const stderr =
    typeof (error as { stderr?: unknown }).stderr === "string"
      ? (error as { stderr: string }).stderr
      : "";
  const detail = lastMeaningfulLine(stderr).replace(/^ERROR:\s*/i, "");
  const friendly = platformErrorHint(detail, platformId, cookieEnabled);
  return new ParseRouteError(
    friendly || detail || errorMessage(error, "解析失败，请检查链接或 Cookie 设置"),
    422
  );
}

export interface PreparedDownloadCommand {
  args: string[];
  platformId: string | undefined;
  outputDir: string;
  stagingDir: string;
}

/** 统一构建下载阶段 yt-dlp 参数 */
export async function prepareDownloadCommand(options: {
  url: string;
  formatType: string;
  formatArgs: string[];
  cookie: CookieBrowser | null;
  network: NetworkSettings;
  downloadSettings?: DownloadSettings;
  platformLabel?: string | null;
  clipRange?: ClipRange | null;
  subtitle?: SubtitlePreference | null;
}): Promise<PreparedDownloadCommand> {
  const {
    url,
    formatType,
    formatArgs,
    cookie,
    network,
    platformLabel,
    clipRange,
    subtitle,
  } = options;
  const settings = normalizeDownloadSettings(options.downloadSettings);
  const normalized = await normalizeMediaUrl(url);
  const { platform, normalizedUrl } = normalized;
  const region = platform?.region ?? detectRegionByUrl(normalizedUrl);
  const proxyArgs = buildProxyArgs(region, network);

  const isAudio = isAudioFormatType(formatType);
  const baseDir = resolveSafeDownloadDir(settings.downloadDir);
  const outputDir = resolveOrganizedDir({
    baseDir,
    organizeBy: settings.organizeBy,
    isAudio,
    platformLabel: platformLabel || platform?.label || null,
  });
  const stagingDir = path.join(outputDir, ".lmf-staging");

  const args = [
    "--newline",
    "--no-playlist",
    "--progress",
    "--continue",
    "--retries",
    "3",
    "--fragment-retries",
    "3",
    "--concurrent-fragments",
    String(settings.concurrentFragments),
    ...proxyArgs,
    ...formatArgs,
  ];

  if (settings.rateLimit) {
    args.push("--limit-rate", settings.rateLimit);
  }

  // 音频元数据嵌入（不触发有损重编码，零额外体积开销）
  if (isAudio && settings.embedMetadata) {
    args.push("--embed-metadata");
    if (formatType === "mp3") {
      args.push("--embed-thumbnail", "--convert-thumbnails", "jpg");
    }
  }

  // 片段截取（视频与音频均支持）：仅拉取目标区间，避免整段下载
  if (clipRange) {
    const start = normalizeClipTimestamp(clipRange.start);
    const end = normalizeClipTimestamp(clipRange.end);
    if (start || end) {
      args.push("--download-sections", `*${start || "0"}-${end || "inf"}`);
      if (!isAudio) {
        args.push("--force-keyframes-at-cuts");
      }
    }
  }

  // 视频字幕下载或内嵌
  if (
    !isAudio &&
    subtitle &&
    subtitle.mode !== "none" &&
    typeof subtitle.lang === "string" &&
    /^[A-Za-z0-9_-]{2,20}$/.test(subtitle.lang)
  ) {
    args.push("--write-subs", "--write-auto-subs", "--sub-langs", subtitle.lang);
    if (subtitle.mode === "embed") {
      args.push("--embed-subs");
    } else {
      args.push("--convert-subs", "srt");
    }
  }

  if (platform?.impersonate) {
    args.push("--impersonate", "chrome");
  }
  if (cookie) {
    args.push("--cookies-from-browser", cookie);
  }
  args.push("-o", buildOutputTemplate(formatType, outputDir, stagingDir), normalizedUrl);

  return { args, platformId: platform?.id, outputDir, stagingDir };
}
