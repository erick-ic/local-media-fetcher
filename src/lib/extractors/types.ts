import type { PlatformRegion } from "@/lib/platforms";

/** 资源类型：视频内容 / 纯音频内容（音乐平台） */
export type MediaKind = "video" | "audio";

export interface ParsedPreset {
  key: string;
  label: string;
  height?: number | null;
  size: string | null;
  available: boolean;
  /** 音频档位的容器扩展名（原始流，不转码） */
  ext?: string | null;
  /** 音频档位码率（kbps） */
  bitrate?: number | null;
  /** 该档位属于视频画质还是音频 */
  kind?: MediaKind;
}

/**
 * 解析器直出的音频直链（汽水音乐等 yt-dlp 尚未覆盖的平台）：
 * 由服务端直接下载 CDN 资源，绕开 yt-dlp 通用抽取器的命名与扩展名猜测。
 */
export interface DirectDownload {
  url: string;
  filename: string;
  ext: string;
}

export interface ParsedMedia {
  id: string;
  title: string;
  thumbnail: string | null;
  duration: string;
  durationSeconds: number | null;
  extractor: string;
  platformId: string | null;
  region: PlatformRegion;
  uploader: string | null;
  webpageUrl: string;
  normalizedUrl: string;
  presets: ParsedPreset[];
  /** 该资源是否为纯音频（音乐平台） */
  audioOnly: boolean;
  /** 直链下载信息（可选） */
  directDownload?: DirectDownload | null;
  hint?: string | null;
}

export function formatBytes(bytes: number | null): string | null {
  if (!bytes || bytes <= 0) return null;
  const mb = bytes / 1024 / 1024;
  if (mb >= 1024) return `~${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 100) return `~${Math.round(mb)} MB`;
  return `~${mb.toFixed(1)} MB`;
}
