/**
 * 汽水音乐（qishui.douyin.com）专用解析器。
 *
 * yt-dlp 尚未收录汽水音乐 extractor，因此这里直接读取分享页 SSR 下发的
 * `_ROUTER_DATA`，从中取出歌名、歌手、封面与音频 CDN 直链。
 * 音频为平台直出的 m4a / mp3 / flac 流，无需任何转码。
 */
import { sanitizeFileName } from "@/lib/media";
import type { DirectDownload, ParsedPreset } from "@/lib/extractors/types";

const QISHUI_HOSTS = [
  "qishui.douyin.com",
  "music.douyin.com",
  "qishui.com",
  "www.qishui.com",
];

const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

export interface QishuiTrack {
  id: string;
  title: string;
  artist: string | null;
  cover: string | null;
  durationSeconds: number | null;
  audioUrl: string;
  ext: string;
  /** 版权受限，仅能拿到试听片段 */
  previewOnly: boolean;
  directDownload: DirectDownload;
}

export function isQishuiUrl(rawUrl: string): boolean {
  try {
    const { hostname } = new URL(rawUrl);
    const host = hostname.toLowerCase();
    return QISHUI_HOSTS.some(
      (item) => host === item || host.endsWith(`.${item}`)
    );
  } catch {
    return false;
  }
}

/** 从 HTML 中提取 `_ROUTER_DATA = {...}` 的完整 JSON（按括号配平，避免正则截断） */
export function extractRouterData(html: string): string | null {
  const markerIndex = html.indexOf("_ROUTER_DATA");
  if (markerIndex < 0) return null;

  const start = html.indexOf("{", markerIndex);
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < html.length; index += 1) {
    const char = html[index];

    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }

    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return html.slice(start, index + 1);
    }
  }

  return null;
}

/** 由 CDN 链接上的 mime_type 推断音频容器 */
export function detectAudioExt(audioUrl: string): string {
  const match = audioUrl.match(/mime_type=([^&]+)/i);
  const mime = match ? decodeURIComponent(match[1]).toLowerCase() : "";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
  if (mime.includes("flac")) return "flac";
  if (mime.includes("aac")) return "aac";
  if (mime.includes("wav")) return "wav";
  return "m4a";
}

interface RouterTrackOption {
  trackName?: string;
  artistName?: string;
  coverURL?: string;
  duration?: number;
  url?: string;
  track_id?: string;
  vid?: string;
  hasCopyright?: boolean;
  previewStart?: number;
  previewEnd?: number;
  group_playable_level?: string;
  lyrics?: string;
  lrc?: string;
}

function readTrackOption(payload: unknown): RouterTrackOption | null {
  if (!payload || typeof payload !== "object") return null;

  const root = payload as Record<string, unknown>;
  const loaderData = (root.loaderData ?? {}) as Record<string, unknown>;
  const trackPage = (loaderData.track_page ?? {}) as Record<string, unknown>;
  const option = (trackPage.audioWithLyricsOption ?? {}) as RouterTrackOption;

  if (typeof option.url === "string" && option.url) return option;

  // 兼容兜底：在整棵 JSON 中寻找 audioWithLyricsOption
  const findOption = (node: unknown): RouterTrackOption | null => {
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = findOption(item);
        if (hit) return hit;
      }
      return null;
    }
    if (node && typeof node === "object") {
      const record = node as Record<string, unknown>;
      const candidate = record.audioWithLyricsOption as
        | RouterTrackOption
        | undefined;
      if (candidate && typeof candidate.url === "string" && candidate.url) {
        return candidate;
      }
      for (const value of Object.values(record)) {
        const hit = findOption(value);
        if (hit) return hit;
      }
    }
    return null;
  };

  return findOption(payload);
}

/** 拉取汽水音乐分享页并解析出音频直链与元数据 */
export async function parseQishuiTrack(rawUrl: string): Promise<QishuiTrack> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);

  let html: string;
  try {
    const response = await fetch(rawUrl, {
      signal: controller.signal,
      headers: {
        "User-Agent": MOBILE_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9",
      },
    });
    if (!response.ok) {
      throw new Error(
        `汽水音乐分享页返回 ${response.status}，链接可能已过期或需要重新复制`
      );
    }
    html = await response.text();
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("汽水音乐分享页响应超时，请重试或重新复制分享链接");
    }
    throw error instanceof Error
      ? error
      : new Error("汽水音乐分享页拉取失败");
  } finally {
    clearTimeout(timer);
  }

  const raw = extractRouterData(html);
  if (!raw) {
    throw new Error(
      "未能在汽水音乐分享页中解析到曲目数据，链接可能已失效或被风控拦截"
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error("汽水音乐分享页数据解析失败");
  }

  const option = readTrackOption(payload);
  if (!option || !option.url) {
    throw new Error(
      "该汽水音乐链接未提供可下载音频（可能是歌单或视频分享页，请在 App 内分享单曲）"
    );
  }

  const ext = detectAudioExt(option.url);
  const title = (option.trackName ?? "未知歌曲").trim() || "未知歌曲";
  const artist = option.artistName?.trim() || null;
  const trackId = option.track_id?.trim() || option.vid?.trim() || "qishui";

  const durationSeconds =
    typeof option.duration === "number" && option.duration > 0
      ? Math.round(option.duration)
      : null;

  // 版权受限歌曲只会下发试听片段：可用时长明显短于曲目总时长
  const previewSpan =
    typeof option.previewStart === "number" &&
    typeof option.previewEnd === "number"
      ? option.previewEnd - option.previewStart
      : null;
  const previewOnly = Boolean(
    option.hasCopyright &&
      previewSpan !== null &&
      durationSeconds !== null &&
      previewSpan < durationSeconds - 1
  );

  const fileBase = sanitizeFileName(`${title}_${trackId}`);
  const cover = option.coverURL?.trim() || null;
  const lyrics =
    (typeof option.lrc === "string" && option.lrc.trim()) ||
    (typeof option.lyrics === "string" && option.lyrics.trim()) ||
    null;

  return {
    id: trackId,
    title,
    artist,
    cover,
    durationSeconds,
    audioUrl: option.url,
    ext,
    previewOnly,
    directDownload: {
      url: option.url,
      filename: `${fileBase}.${ext}`,
      ext,
      title,
      artist,
      cover,
      lyrics,
    },
  };
}

/** 汽水音乐只提供一条原始音频流，因此只有「原始音频」一个档位 */
export function buildQishuiPresets(track: QishuiTrack): ParsedPreset[] {
  return [
    {
      key: "audio:ba",
      label: `原始音频 ${track.ext.toUpperCase()}`,
      size: null,
      available: true,
      ext: track.ext,
      bitrate: null,
      kind: "audio",
    },
  ];
}
