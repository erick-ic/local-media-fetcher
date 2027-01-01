import os from "node:os";
import path from "node:path";
import {
  DEFAULT_NETWORK_SETTINGS,
  type NetworkSettings,
  type PlatformRegion,
} from "@/lib/platforms";
import {
  clampDownloadSettings,
  type DownloadSettings,
  type OrganizeBy,
} from "@/lib/settings";

export type CookieBrowser = "chrome" | "edge" | "firefox" | "safari";

/** 用户主目录：用于限制自定义下载目录不得越出用户目录 */
export const HOME_DIR = os.homedir();

/** 下载落盘目录：当前用户的 Downloads 目录（macOS / Windows / Linux 通用） */
export const DOWNLOADS_DIR = path.join(HOME_DIR, "Downloads");

/**
 * 构建子进程环境变量：
 * - Windows 保持原有环境变量与 `;` 分隔符，避免破坏 `Path` 导致找不到 yt-dlp / ffmpeg
 * - macOS / Linux 补齐 Homebrew 常见安装路径
 */
export function buildToolEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  if (platform === "win32") {
    return { ...baseEnv };
  }
  const existing = (baseEnv.PATH ?? "").split(":").filter(Boolean);
  for (const dir of ["/opt/homebrew/bin", "/usr/local/bin"]) {
    if (!existing.includes(dir)) existing.push(dir);
  }
  return {
    ...baseEnv,
    PATH: existing.join(":"),
  };
}

export const TOOL_ENV: NodeJS.ProcessEnv = buildToolEnv();

/** 按操作系统返回 yt-dlp + ffmpeg 推荐安装命令 */
export function installCommandForPlatform(
  platform: NodeJS.Platform = process.platform
): string {
  if (platform === "win32") {
    return "winget install yt-dlp.yt-dlp Gyan.FFmpeg";
  }
  if (platform === "darwin") {
    return "brew install yt-dlp ffmpeg";
  }
  return "pip install -U yt-dlp && sudo apt install ffmpeg";
}

/** 仅允许受支持的浏览器 Cookie 接力来源 */
export function normalizeCookieSource(value: unknown): CookieBrowser | null {
  return value === "chrome" ||
    value === "edge" ||
    value === "firefox" ||
    value === "safari"
    ? value
    : null;
}

/** 严格校验 http/https 链接，避免把任意字符串交给子进程 */
export function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** 判断路径是否位于允许目录内，防止越权打开任意目录（兼容 Windows 大小写不敏感路径） */
export function isInsideDownloads(
  target: string,
  downloadsDir: string = DOWNLOADS_DIR,
  platform: NodeJS.Platform = process.platform
): boolean {
  const pathApi = platform === "win32" ? path.win32 : path;
  const resolved = pathApi.resolve(target);
  const base = pathApi.resolve(downloadsDir);
  if (platform === "win32") {
    const lowerResolved = resolved.toLowerCase();
    const lowerBase = base.toLowerCase();
    return (
      lowerResolved === lowerBase ||
      lowerResolved.startsWith(lowerBase + pathApi.sep)
    );
  }
  return resolved === base || resolved.startsWith(base + pathApi.sep);
}

/**
 * 校验并解析自定义下载根目录：
 * - 空值回退默认 ~/Downloads
 * - 支持 `~` 开头展开到用户主目录
 * - 强制限制在用户主目录内（且禁止直接写主目录根本身），防止误配系统目录或越权写入
 */
export function resolveSafeDownloadDir(
  customDir?: string | null,
  homeDir: string = HOME_DIR,
  platform: NodeJS.Platform = process.platform
): string {
  const pathApi = platform === "win32" ? path.win32 : path;
  const defaultDir = pathApi.join(homeDir, "Downloads");
  const trimmed = typeof customDir === "string" ? customDir.trim() : "";
  if (!trimmed) return defaultDir;

  let expanded = trimmed;
  if (trimmed === "~") {
    return defaultDir;
  }
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    expanded = pathApi.join(homeDir, trimmed.slice(2));
  }

  const resolved = pathApi.resolve(expanded);
  const resolvedHome = pathApi.resolve(homeDir);

  if (
    resolved === resolvedHome ||
    !isInsideDownloads(resolved, resolvedHome, platform)
  ) {
    return defaultDir;
  }

  return resolved;
}

/**
 * 校验目标路径是否位于允许的用户目录范围内（默认 Downloads 或配置目录）
 */
export function isInsideAllowedDownloadArea(
  target: string,
  customDownloadDir?: string | null,
  homeDir: string = HOME_DIR,
  platform: NodeJS.Platform = process.platform
): boolean {
  const defaultDir =
    platform === "win32"
      ? path.win32.join(homeDir, "Downloads")
      : path.join(homeDir, "Downloads");
  if (isInsideDownloads(target, defaultDir, platform)) return true;

  const safeCustom = resolveSafeDownloadDir(customDownloadDir, homeDir, platform);
  if (safeCustom !== defaultDir) {
    return isInsideDownloads(target, safeCustom, platform);
  }
  return false;
}

/** 根据归档策略计算最终落盘子目录 */
export function resolveOrganizedDir(options: {
  baseDir: string;
  organizeBy: OrganizeBy;
  isAudio: boolean;
  platformLabel?: string | null;
}): string {
  const { baseDir, organizeBy, isAudio, platformLabel } = options;
  if (organizeBy === "type") {
    return path.join(baseDir, isAudio ? "Audio" : "Video");
  }
  if (organizeBy === "platform") {
    const folder = sanitizeFileName(platformLabel || "Other") || "Other";
    return path.join(baseDir, folder);
  }
  return baseDir;
}

/** 校验并规范化自定义代理地址（仅允许 http / https / socks5 / socks5h） */
export function normalizeProxyUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "socks5:" ||
      parsed.protocol === "socks5h:"
    ) {
      return parsed.toString().replace(/\/$/, "");
    }
    return "";
  } catch {
    return "";
  }
}

/** 校验时间戳（如 "30"、"01:20"、"1:02:30"），用于安全构造 --download-sections */
export function normalizeClipTimestamp(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (/^\d{1,5}(?::[0-5]\d){0,2}$/.test(trimmed)) {
    return trimmed;
  }
  return "";
}

export function normalizeDownloadSettings(value: unknown): DownloadSettings {
  return clampDownloadSettings(value);
}

/** 文件名净化：去掉路径分隔符与控制字符，避免越权写入 Downloads 之外的位置 */
export function sanitizeFileName(name: string): string {
  const cleaned = Array.from(name)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code >= 32 && code !== 127;
    })
    .join("")
    .replace(/[/\\:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    // 去掉前导点，避免生成 "." / ".." 之类的特殊文件名
    .replace(/^\.+/, "")
    .trim();
  if (!cleaned || /^\.+$/.test(cleaned)) return "";
  return cleaned.slice(0, 120);
}

/** 秒数格式化为 0:00 / 0:00:00 */
export function formatDuration(totalSeconds?: number | null): string {
  if (!totalSeconds || totalSeconds <= 0) return "未知时长";
  const seconds = Math.round(totalSeconds);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(rest).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${minutes}:${ss}`;
}

/** 从多行日志中取最后一条有效信息 */
export function lastMeaningfulLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .pop() ?? ""
  );
}

export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message || fallback;
  if (typeof error === "string" && error.trim()) return error;
  return fallback;
}

/** 识别浏览器 Cookie 读取失败，给出 macOS 权限或路径指引并保留原始细节 */
export function cookieErrorHint(detail: string): string | null {
  if (
    /operation not permitted|cookies\.binarycookies|permission denied|operation not allowed/i.test(
      detail
    )
  ) {
    return `无法读取浏览器 Cookie（权限被拒）：请在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中为运行 npm run dev 的终端 / IDE 开启权限，完全退出（Cmd+Q）并重启后再试。（${detail}）`;
  }

  // macOS 上终端无完全磁盘访问权限时，Python os.path.isfile 会吞掉 EPERM 导致 yt-dlp 报找不到 Safari 数据库
  if (/could not find safari cookies database/i.test(detail)) {
    return `无法访问 Safari Cookie 数据库：这在 macOS 上通常是运行 npm run dev 的终端 / IDE 未开启「完全磁盘访问权限」导致的（系统会隐藏 Safari Cookie 文件）。请前往「系统设置 → 隐私与安全性 → 完全磁盘访问权限」勾选对应终端 / IDE，完全退出（Cmd+Q）并重启服务后再试。`;
  }

  if (/could not copy chrome cookie database|failed to decrypt with dpapi/i.test(detail)) {
    return `无法读取 Windows 浏览器 Cookie：新版 Chrome / Edge 运行时会锁定或加密 Cookie 数据库，请完全关闭浏览器后重试，或改用 Firefox 登录该平台后在右上角切换为 Firefox。（${detail}）`;
  }

  if (/could not find .*cookies database|cookies database.*not found/i.test(detail)) {
    return `未找到所选浏览器的 Cookie 数据库：若你实际使用的是 Edge / Brave / Arc / Firefox / Chrome 测试版，或登录在其他浏览器中，选当前选项会读不到对应目录。（${detail}）`;
  }

  return null;
}

/** 识别登录态 / 风控类错误，转换为可执行的中文提示 */
export function authErrorHint(
  detail: string,
  cookieEnabled: boolean
): string | null {
  const authPattern =
    /empty media response|login required|login needed|requires authentication|use --cookies|--cookies-from-browser|sign in to confirm|not logged in|private (?:video|account|post)|http error 401|http error 403/i;
  if (!authPattern.test(detail)) return null;

  const upgradeTip =
    process.platform === "win32"
      ? "winget upgrade yt-dlp.yt-dlp 或 yt-dlp -U"
      : "brew upgrade yt-dlp";

  if (cookieEnabled) {
    return `平台仍拒绝访问：请确认浏览器中已登录对应账号；若浏览器正在后台运行，请完全退出后重试。必要时执行 ${upgradeTip} 更新解析器。`;
  }

  if (process.platform === "win32") {
    return "该内容需要登录态：请在右上角「Cookies」中选择已登录该平台的 Edge、Chrome 或 Firefox 后重试（新版 Chrome 若提示解密失败建议改用 Firefox）。";
  }

  return "该内容需要登录态：请在右上角「浏览器 Cookies」中选择 Chrome 或 Safari，并确保浏览器已登录该平台后重试（Safari 需为终端或 Trae 开启「完全磁盘访问权限」）。";
}

export function normalizeNetworkSettings(value: unknown): NetworkSettings {
  if (!value || typeof value !== "object") {
    return { ...DEFAULT_NETWORK_SETTINGS };
  }
  const raw = value as Record<string, unknown>;
  return {
    cnDirect:
      typeof raw.cnDirect === "boolean"
        ? raw.cnDirect
        : DEFAULT_NETWORK_SETTINGS.cnDirect,
    proxyUrl: normalizeProxyUrl(raw.proxyUrl),
  };
}

/** 按站点区域自动生成 yt-dlp 代理参数：国内默认强制直连，国际优先用自定义代理，否则跟随系统代理 */
export function buildProxyArgs(
  region: PlatformRegion,
  network: NetworkSettings
): string[] {
  if (region === "cn" && network.cnDirect) {
    return ["--proxy", ""];
  }
  const customProxy = normalizeProxyUrl(network.proxyUrl);
  if (customProxy) {
    return ["--proxy", customProxy];
  }
  return [];
}

/** 针对国内平台常见风控/Cookie/参数错误给出精准可执行提示 */
export function platformErrorHint(
  detail: string,
  platformId: string | undefined,
  cookieEnabled: boolean
): string | null {
  const cookieHint = cookieErrorHint(detail);
  if (cookieHint) return cookieHint;

  if (platformId === "xiaohongshu") {
    if (/404|not found|xsec_token|unable to extract|login|forbidden/i.test(detail)) {
      return "小红书解析受限：请从 App 复制包含完整参数的最新分享链接（含 xhslink.com 或 xsec_token），并在右上角开启已登录小红书的浏览器 Cookie 后重试。";
    }
  }

  if (platformId === "netease") {
    if (/registered users|login|cookie|vip|unavailable|quality|need/i.test(detail)) {
      return "网易云音乐该曲目需要登录态或更高音质权限：请在右上角开启已登录网易云音乐的浏览器 Cookie 后重试。";
    }
  }

  if (platformId === "qqmusic") {
    if (/registered users|login|cookie|unavailable|vip|only available/i.test(detail)) {
      return "QQ音乐单曲需要登录态：请在右上角「浏览器 Cookies」中选择已登录 QQ音乐的 Chrome 或 Safari 后重试（Safari 需为终端开启完全磁盘访问权限）。";
    }
  }

  if (platformId === "bilibili") {
    if (/vip|大会员|region|地区|copyright|版权/i.test(detail)) {
      return "B 站该内容受大会员或地区版权限制：请确认已开启对应账号的浏览器 Cookie，并检查「设置」中已开启“国内平台强制直连”。";
    }
  }

  return authErrorHint(detail, cookieEnabled);
}

