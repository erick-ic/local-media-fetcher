export type PlatformRegion = "global" | "cn";
export type CookiePolicy = "none" | "recommended" | "required";

export interface PlatformRule {
  id: string;
  label: string;
  extractorLabel?: string;
  icon: string;
  homeUrl: string;
  region: PlatformRegion;
  cookiePolicy: CookiePolicy;
  cookieHint?: string;
  impersonate?: boolean;
  domains: string[];
  shortDomains?: string[];
  extractorKeys?: string[];
}

/** 统一平台注册表：前端展示、短链展开、代理分流、解析路由与报错指引均由此驱动 */
export const PLATFORM_RULES: PlatformRule[] = [
  // 国际平台
  {
    id: "youtube",
    label: "YouTube",
    icon: "/platforms/youtube.png",
    homeUrl: "https://www.youtube.com",
    region: "global",
    cookiePolicy: "none",
    domains: ["youtube.com", "youtu.be", "music.youtube.com"],
    shortDomains: ["youtu.be"],
    extractorKeys: ["Youtube", "YoutubeTab", "Youtube Music"],
  },
  {
    id: "tiktok",
    label: "TikTok",
    icon: "/platforms/tiktok.png",
    homeUrl: "https://www.tiktok.com",
    region: "global",
    cookiePolicy: "none",
    domains: ["tiktok.com"],
    shortDomains: ["vm.tiktok.com", "vt.tiktok.com"],
    extractorKeys: ["TikTok", "TikTokVM"],
  },
  {
    id: "x",
    label: "X",
    extractorLabel: "X / Twitter",
    icon: "/platforms/x.png",
    homeUrl: "https://x.com",
    region: "global",
    cookiePolicy: "none",
    domains: ["x.com", "twitter.com"],
    shortDomains: ["t.co"],
    extractorKeys: ["Twitter"],
  },
  {
    id: "facebook",
    label: "Facebook",
    icon: "/platforms/facebook.png",
    homeUrl: "https://www.facebook.com",
    region: "global",
    cookiePolicy: "none",
    domains: ["facebook.com", "fb.watch"],
    shortDomains: ["fb.watch"],
    extractorKeys: ["Facebook", "FacebookReel"],
  },
  {
    id: "instagram",
    label: "Instagram",
    icon: "/platforms/instagram.png",
    homeUrl: "https://www.instagram.com",
    region: "global",
    cookiePolicy: "required",
    cookieHint: "Instagram 多数内容需要开启浏览器 Cookie 接力",
    domains: ["instagram.com", "instagr.am"],
    extractorKeys: ["Instagram", "InstagramStory", "InstagramReel"],
  },

  // 国内平台（默认直连，避免海外代理导致风控或限速）
  {
    id: "bilibili",
    label: "Bilibili",
    icon: "/platforms/bilibili.png",
    homeUrl: "https://www.bilibili.com",
    region: "cn",
    cookiePolicy: "recommended",
    cookieHint: "未登录最高 480p，开启浏览器 Cookie 可解锁 1080p / 4K",
    domains: ["bilibili.com", "b23.tv", "bili2233.cn"],
    shortDomains: ["b23.tv", "bili2233.cn"],
    extractorKeys: [
      "BiliBili",
      "BiliBiliBangumi",
      "BiliBiliBangumiMedia",
      "BiliBiliDynamic",
    ],
  },
  {
    id: "netease",
    label: "网易云音乐",
    icon: "/platforms/netease.png",
    homeUrl: "https://music.163.com",
    region: "cn",
    cookiePolicy: "recommended",
    cookieHint:
      "未登录时网易云只下发约 30 秒试听片段，开启浏览器 Cookie 可解锁完整版与 320kbps / 无损（FLAC）",
    domains: ["music.163.com", "y.music.163.com"],
    extractorKeys: ["NetEaseMusic", "NeteaseSong", "NeteaseAlbum", "NeteasePlaylist"],
  },
  {
    id: "qqmusic",
    label: "QQ音乐",
    icon: "/platforms/qqmusic.png",
    homeUrl: "https://y.qq.com",
    region: "cn",
    cookiePolicy: "required",
    cookieHint:
      "QQ音乐单曲几乎都需要登录态，请先在右上角开启已登录 QQ音乐的浏览器 Cookie",
    domains: ["y.qq.com", "c.y.qq.com", "i.qq.com", "u.qq.com"],
    extractorKeys: ["QQMusic"],
  },
  {
    id: "qishui",
    label: "汽水音乐",
    icon: "/platforms/qishui.png",
    homeUrl: "https://qishui.douyin.com",
    region: "cn",
    cookiePolicy: "none",
    domains: ["qishui.douyin.com", "music.douyin.com", "qishui.com"],
  },
  {
    id: "xiaohongshu",
    label: "小红书",
    icon: "/platforms/xiaohongshu.png",
    homeUrl: "https://www.xiaohongshu.com",
    region: "cn",
    cookiePolicy: "recommended",
    cookieHint: "建议从 App 复制完整分享链接，必要时开启浏览器 Cookie",
    impersonate: true,
    domains: ["xiaohongshu.com", "xhslink.com"],
    shortDomains: ["xhslink.com"],
    extractorKeys: ["XiaoHongShu"],
  },
];

/** 常见其他国内域名：即使未出现在首页徽章中，也自动识别为国内直连 */
const EXTRA_CN_DOMAINS = [
  "kuaishou.com",
  "chenzhongtech.com",
  "zhihu.com",
  "acfun.cn",
  "cctv.com",
  "douyu.com",
  "huya.com",
  "qq.com",
  "iqiyi.com",
  "youku.com",
  "mgtv.com",
  "sohu.com",
  "baidu.com",
  "pearvideo.com",
  "163.com",
  "douyin.com",
  "douyinvod.com",
  "douyinpic.com",
  "kugou.com",
  "kuwo.cn",
  "migu.cn",
];

function hostnameMatches(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase();
  const target = domain.toLowerCase();
  return host === target || host.endsWith(`.${target}`);
}

export function matchPlatformByUrl(rawUrl: string): PlatformRule | null {
  try {
    const { hostname } = new URL(rawUrl);
    for (const rule of PLATFORM_RULES) {
      if (
        rule.domains.some((domain) => hostnameMatches(hostname, domain)) ||
        rule.shortDomains?.some((domain) => hostnameMatches(hostname, domain))
      ) {
        return rule;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function isShortLinkHost(rawUrl: string): boolean {
  try {
    const { hostname } = new URL(rawUrl);
    return PLATFORM_RULES.some((rule) =>
      rule.shortDomains?.some((domain) => hostnameMatches(hostname, domain))
    );
  } catch {
    return false;
  }
}

export function detectRegionByUrl(rawUrl: string): PlatformRegion {
  const matched = matchPlatformByUrl(rawUrl);
  if (matched) return matched.region;

  try {
    const { hostname } = new URL(rawUrl);
    if (
      hostname.toLowerCase().endsWith(".cn") ||
      EXTRA_CN_DOMAINS.some((domain) => hostnameMatches(hostname, domain))
    ) {
      return "cn";
    }
  } catch {
    // 非法 URL 回退默认策略
  }

  return "global";
}

export function resolvePlatformLabel(
  extractorKey: string | undefined,
  fallbackUrl?: string
): string {
  if (extractorKey) {
    const matched = PLATFORM_RULES.find((rule) =>
      rule.extractorKeys?.some(
        (key) => key.toLowerCase() === extractorKey.toLowerCase()
      )
    );
    if (matched) return matched.extractorLabel ?? matched.label;
  }

  if (fallbackUrl) {
    const byUrl = matchPlatformByUrl(fallbackUrl);
    if (byUrl) return byUrl.extractorLabel ?? byUrl.label;
  }

  return extractorKey || "未知平台";
}

export interface NetworkSettings {
  cnDirect: boolean;
  /** 可选：国际平台自定义代理地址（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7890） */
  proxyUrl?: string;
}

export const DEFAULT_NETWORK_SETTINGS: NetworkSettings = {
  cnDirect: true,
  proxyUrl: "",
};

export const NETWORK_STORAGE_KEY = "lmf-network";

/**
 * 从分享文案中提取首个 http(s) 链接。
 * 仅匹配合法 ASCII URL 字符，防止国内 App 分享口令中紧贴链接的汉字/书名号/Emoji 被吞入 URL。
 */
export function extractUrlFromText(text: string): string | null {
  const match = text.match(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/i);
  if (!match) return null;
  return match[0].replace(/[),.;\]}]+$/, "");
}

/**
 * 从多行或混合文本中提取全部去重后的 http(s) 链接及去重条数（最多 30 条，防止误贴大文本导致过载）。
 */
export function extractUrlsWithStats(
  text: string,
  limit = 30
): { urls: string[]; duplicateCount: number } {
  const matches = text.match(
    /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi
  );
  if (!matches) return { urls: [], duplicateCount: 0 };
  const seen = new Set<string>();
  const urls: string[] = [];
  let duplicateCount = 0;

  for (const raw of matches) {
    const cleaned = raw.replace(/[),.;\]}]+$/, "");
    if (!cleaned) continue;
    if (seen.has(cleaned)) {
      duplicateCount += 1;
      continue;
    }
    if (urls.length >= limit) continue;
    seen.add(cleaned);
    urls.push(cleaned);
  }
  return { urls, duplicateCount };
}

/**
 * 从多行或混合文本中提取全部去重后的 http(s) 链接（最多 30 条，防止误贴大文本导致过载）。
 */
export function extractAllUrlsFromText(text: string, limit = 30): string[] {
  return extractUrlsWithStats(text, limit).urls;
}

/** 判断链接是否明显指向播放列表 / 歌单 / 专辑，便于前端提示可开启合集解析 */
export function isLikelyPlaylistUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const full = `${parsed.hostname}${parsed.pathname}${parsed.search}${parsed.hash}`.toLowerCase();
    if (parsed.searchParams.has("list")) return true;
    if (/\/playlist\b|\/album\b|\/collection\b|\/favlist\b|\/medialist\b/i.test(full)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

