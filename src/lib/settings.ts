export type TranscodeMode = "mac-compat" | "remux-only" | "original";
export type OrganizeBy = "flat" | "type" | "platform";

export interface DownloadSettings {
  /** 最大同时下载任务数（1-4，默认 2，兼顾速度与系统稳定性） */
  maxConcurrency: number;
  /** HLS/DASH 分片并发下载数（1/2/4/8，默认 4） */
  concurrentFragments: number;
  /** 单任务限速（如 "5M"、"10M"，空字符串为不限速） */
  rateLimit: string;
  /** 视频兼容转码策略 */
  transcodeMode: TranscodeMode;
  /** 自定义下载根目录（空字符串表示默认 ~/Downloads，必须位于用户主目录内） */
  downloadDir: string;
  /** 子目录自动归档方式 */
  organizeBy: OrganizeBy;
  /** 音频自动嵌入封面与元数据（ID3/MP4 标签） */
  embedMetadata: boolean;
}

export const DEFAULT_DOWNLOAD_SETTINGS: DownloadSettings = {
  maxConcurrency: 2,
  concurrentFragments: 4,
  rateLimit: "",
  transcodeMode: "mac-compat",
  downloadDir: "",
  organizeBy: "flat",
  embedMetadata: true,
};

export const DOWNLOAD_SETTINGS_STORAGE_KEY = "lmf-download-settings";

export const ALLOWED_RATE_LIMITS = new Set([
  "",
  "2M",
  "5M",
  "10M",
  "20M",
  "50M",
]);

export function clampDownloadSettings(value: unknown): DownloadSettings {
  if (!value || typeof value !== "object") {
    return { ...DEFAULT_DOWNLOAD_SETTINGS };
  }
  const raw = value as Record<string, unknown>;

  const rawConcurrency =
    typeof raw.maxConcurrency === "number"
      ? Math.round(raw.maxConcurrency)
      : DEFAULT_DOWNLOAD_SETTINGS.maxConcurrency;
  const maxConcurrency = Math.min(4, Math.max(1, rawConcurrency));

  const rawFragments =
    typeof raw.concurrentFragments === "number"
      ? Math.round(raw.concurrentFragments)
      : DEFAULT_DOWNLOAD_SETTINGS.concurrentFragments;
  const concurrentFragments = [1, 2, 4, 8].includes(rawFragments)
    ? rawFragments
    : DEFAULT_DOWNLOAD_SETTINGS.concurrentFragments;

  const rawRate =
    typeof raw.rateLimit === "string" ? raw.rateLimit.trim().toUpperCase() : "";
  const rateLimit = ALLOWED_RATE_LIMITS.has(rawRate) ? rawRate : "";

  const transcodeMode: TranscodeMode =
    raw.transcodeMode === "mac-compat" ||
    raw.transcodeMode === "remux-only" ||
    raw.transcodeMode === "original"
      ? raw.transcodeMode
      : DEFAULT_DOWNLOAD_SETTINGS.transcodeMode;

  const downloadDir =
    typeof raw.downloadDir === "string" ? raw.downloadDir.trim() : "";

  const organizeBy: OrganizeBy =
    raw.organizeBy === "flat" ||
    raw.organizeBy === "type" ||
    raw.organizeBy === "platform"
      ? raw.organizeBy
      : DEFAULT_DOWNLOAD_SETTINGS.organizeBy;

  const embedMetadata =
    typeof raw.embedMetadata === "boolean"
      ? raw.embedMetadata
      : DEFAULT_DOWNLOAD_SETTINGS.embedMetadata;

  return {
    maxConcurrency,
    concurrentFragments,
    rateLimit,
    transcodeMode,
    downloadDir,
    organizeBy,
    embedMetadata,
  };
}
