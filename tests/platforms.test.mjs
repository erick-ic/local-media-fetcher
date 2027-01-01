import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
const ROOT = process.cwd();

function loadTs(relPath, mocks = {}) {
  const fullPath = path.join(ROOT, relPath);
  const source = fs.readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  const fn = new Function("require", "module", "exports", outputText);
  fn((id) => (id in mocks ? mocks[id] : require(id)), mod, mod.exports);
  return mod.exports;
}

const platforms = loadTs("src/lib/platforms.ts");
const settings = loadTs("src/lib/settings.ts");
const theme = loadTs("src/lib/theme.ts");
const media = loadTs("src/lib/media.ts", {
  "@/lib/platforms": platforms,
  "@/lib/settings": settings,
});
const types = loadTs("src/lib/extractors/types.ts", {
  "@/lib/platforms": platforms,
});
const normalizer = loadTs("src/lib/url-normalizer.ts", {
  "@/lib/platforms": platforms,
});
const qishui = loadTs("src/lib/extractors/qishui.ts", {
  "@/lib/media": media,
  "@/lib/extractors/types": types,
});
const previewRegistry = loadTs("src/lib/preview-registry.ts");
const extractors = loadTs("src/lib/extractors/index.ts", {
  "@/lib/media": media,
  "@/lib/platforms": platforms,
  "@/lib/settings": settings,
  "@/lib/preview-registry": previewRegistry,
  "@/lib/url-normalizer": normalizer,
  "@/lib/extractors/types": types,
  "@/lib/extractors/qishui": qishui,
});

test("所有已注册平台的配置完整且官方图标文件存在", () => {
  assert.ok(platforms.PLATFORM_RULES.length >= 10);
  const ids = new Set();
  for (const rule of platforms.PLATFORM_RULES) {
    assert.ok(rule.id && !ids.has(rule.id), `重复或空的平台 ID: ${rule.id}`);
    ids.add(rule.id);
    assert.ok(rule.label, `${rule.id} 缺少 label`);
    assert.match(
      rule.icon,
      /^\/platforms\/[a-z0-9-]+\.(png|svg|webp)$/i,
      `${rule.id} 的 icon 路径格式无效: ${rule.icon}`
    );
    const iconFile = path.join(ROOT, "public", rule.icon.replace(/^\//, ""));
    assert.ok(fs.existsSync(iconFile), `${rule.id} 对应的图标文件不存在: ${rule.icon}`);
    assert.match(
      rule.homeUrl,
      /^https:\/\/.+/,
      `${rule.id} 缺少合法的 https homeUrl`
    );
    assert.ok(rule.domains.length > 0, `${rule.id} 缺少 domains`);
  }
});

test("分享文案 URL 提取兼容中英文口令与紧贴中文字符", () => {
  const cases = [
    [
      "78 博主发布小红书😆http://xhslink.com/a/abc123【点击查看】",
      "http://xhslink.com/a/abc123",
    ],
    [
      "【B站视频】https://b23.tv/BV1xx411c7mD，快来看！",
      "https://b23.tv/BV1xx411c7mD",
    ],
    [
      "Watch this: https://youtu.be/dQw4w9WgXcQ?si=abc123)",
      "https://youtu.be/dQw4w9WgXcQ?si=abc123",
    ],
    [
      "Check https://x.com/user/status/1234567890123456789.",
      "https://x.com/user/status/1234567890123456789",
    ],
  ];

  for (const [input, expected] of cases) {
    assert.equal(platforms.extractUrlFromText(input), expected);
  }
});

test("已有 5 个国际平台回归校验：路由、标签、参数与无直连超时", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = async () => {
    fetchCalled = true;
    throw new Error("国际平台短链不应触发服务端无代理 fetch");
  };

  try {
    const cases = [
      {
        url: "https://youtu.be/dQw4w9WgXcQ",
        id: "youtube",
        extractorKey: "Youtube",
        expectedLabel: "YouTube",
      },
      {
        url: "https://vm.tiktok.com/ZM8xxxxxx/",
        id: "tiktok",
        extractorKey: "TikTok",
        expectedLabel: "TikTok",
      },
      {
        url: "https://t.co/abcdef1234",
        id: "x",
        extractorKey: "Twitter",
        expectedLabel: "X / Twitter",
      },
      {
        url: "https://fb.watch/abcdef1234/",
        id: "facebook",
        extractorKey: "Facebook",
        expectedLabel: "Facebook",
      },
      {
        url: "https://www.instagram.com/reel/C123456789/",
        id: "instagram",
        extractorKey: "Instagram",
        expectedLabel: "Instagram",
      },
    ];

    for (const item of cases) {
      const normalized = await normalizer.normalizeMediaUrl(item.url);
      assert.equal(normalized.platform?.id, item.id);
      assert.equal(normalized.platform?.region, "global");
      assert.equal(normalized.normalizedUrl, item.url);
      assert.equal(
        platforms.resolvePlatformLabel(item.extractorKey, item.url),
        item.expectedLabel
      );

      const cmd = await extractors.prepareDownloadCommand({
        url: item.url,
        formatType: "best",
        formatArgs: extractors.resolveFormatArgs("best"),
        cookie: null,
        network: { cnDirect: true },
      });
      assert.ok(!cmd.args.includes("--proxy"), `${item.id} 默认不应注入 --proxy`);
      assert.ok(
        !cmd.args.includes("--impersonate"),
        `${item.id} 不应注入 --impersonate`
      );
      assert.equal(cmd.args.at(-1), item.url);
    }

    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("国内平台 URL 规范化、强制直连与指纹参数校验", async () => {
  // B 站保留分 P 并去除追踪参数
  const bili = await normalizer.normalizeMediaUrl(
    "https://www.bilibili.com/video/BV1xx411c7mD?spm_id_from=333&p=2&vd_source=abc"
  );
  assert.equal(
    bili.normalizedUrl,
    "https://www.bilibili.com/video/BV1xx411c7mD?p=2"
  );

  // 小红书保留 xsec_token，且验证国内直连与指纹伪装参数
  const xhs = await normalizer.normalizeMediaUrl(
    "https://www.xiaohongshu.com/discovery/item/65abc123def?xsec_token=TOK123&xsec_source=pc&noise=1"
  );
  assert.equal(
    xhs.normalizedUrl,
    "https://www.xiaohongshu.com/explore/65abc123def?xsec_token=TOK123&xsec_source=pc"
  );

  const xhsCmd = await extractors.prepareDownloadCommand({
    url: xhs.normalizedUrl,
    formatType: "1080p",
    formatArgs: extractors.resolveFormatArgs("1080p"),
    cookie: "chrome",
    network: { cnDirect: true },
  });
  const proxyIdx = xhsCmd.args.indexOf("--proxy");
  assert.ok(proxyIdx >= 0 && xhsCmd.args[proxyIdx + 1] === "");
  assert.ok(xhsCmd.args.includes("--impersonate"));
  const cookieIdx = xhsCmd.args.indexOf("--cookies-from-browser");
  assert.ok(cookieIdx >= 0 && xhsCmd.args[cookieIdx + 1] === "chrome");
});

test("国内直连开关控制代理参数", () => {
  assert.deepEqual(media.buildProxyArgs("cn", { cnDirect: true }), [
    "--proxy",
    "",
  ]);
  assert.deepEqual(media.buildProxyArgs("cn", { cnDirect: false }), []);
  assert.deepEqual(media.buildProxyArgs("global", { cnDirect: true }), []);
});

test("Cookie 读取报错精确区分 Safari 权限拦截与其他浏览器路径缺失", () => {
  const safariHint = media.cookieErrorHint("could not find safari cookies database");
  assert.ok(safariHint && safariHint.includes("完全磁盘访问权限"));

  const chromeHint = media.cookieErrorHint(
    'could not find chrome cookies database in "/Users/test/Library/Application Support/Google/Chrome"'
  );
  assert.ok(
    chromeHint &&
      chromeHint.includes("Google/Chrome") &&
      chromeHint.includes("Edge")
  );

  // 非 Cookie 相关的 no such file 不应被误判为浏览器 Cookie 数据库缺失
  assert.equal(media.cookieErrorHint("No such file or directory: /tmp/foo.mp4"), null);
});

test("多来源视频时长解析（数字/字符串/duration_string/分片汇总）", () => {
  assert.equal(extractors.parsePositiveSeconds(42.6), 43);
  assert.equal(extractors.parsePositiveSeconds("18.2"), 18);
  assert.equal(extractors.parsePositiveSeconds(0.4), 1);
  assert.equal(extractors.parsePositiveSeconds(0), null);

  assert.equal(extractors.parseDurationString("0:45"), 45);
  assert.equal(extractors.parseDurationString("1:23"), 83);
  assert.equal(extractors.parseDurationString("1:02:03"), 3723);
  assert.equal(extractors.parseDurationString("invalid"), null);

  // 支持从 duration_string 提取
  assert.equal(
    extractors.extractDurationFromMetadata({ duration_string: "2:15" }, {}),
    135
  );

  // 支持从 HLS/DASH fragments 汇总时长
  assert.equal(
    extractors.extractDurationFromMetadata(
      {
        formats: [
          {
            fragments: [{ duration: 10.2 }, { duration: 10.4 }, { duration: 5.1 }],
          },
        ],
      },
      {}
    ),
    26
  );
});

test("国内音乐平台注册、识别与强制直连", async () => {
  const cases = [
    {
      url: "https://music.163.com/song?id=1878123120",
      id: "netease",
      label: "网易云音乐",
      extractorKey: "NetEaseMusic",
    },
    {
      url: "https://y.qq.com/n/ryqq/songDetail/0029Zemv0kR1ur",
      id: "qqmusic",
      label: "QQ音乐",
      extractorKey: "QQMusic",
    },
    {
      url: "https://qishui.douyin.com/s/iXv17hH4/",
      id: "qishui",
      label: "汽水音乐",
      extractorKey: undefined,
    },
  ];

  for (const item of cases) {
    const matched = platforms.matchPlatformByUrl(item.url);
    assert.equal(matched?.id, item.id, `${item.id} 平台识别失败`);
    assert.equal(matched?.region, "cn");
    assert.equal(platforms.detectRegionByUrl(item.url), "cn");
    if (item.extractorKey) {
      assert.equal(
        platforms.resolvePlatformLabel(item.extractorKey, item.url),
        item.label
      );
    }
  }

  // 国内音乐平台默认强制直连，避免海外代理触发风控
  const cmd = await extractors.prepareDownloadCommand({
    url: "https://music.163.com/song?id=1878123120",
    formatType: "audio:standard",
    formatArgs: extractors.resolveFormatArgs("audio:standard"),
    cookie: null,
    network: { cnDirect: true },
  });
  const proxyIdx = cmd.args.indexOf("--proxy");
  assert.ok(proxyIdx >= 0 && cmd.args[proxyIdx + 1] === "");
  assert.equal(cmd.args[cmd.args.indexOf("-f") + 1], "standard/ba");
});

test("纯音频资源只生成音频档位，不再伪造 MP4 画质", () => {
  // 网易云音乐真实返回的格式形态：vcodec=none、acodec 为空、ext 为大写 MP3
  const presets = extractors.buildPresets(
    [
      {
        format_id: "standard",
        ext: "MP3",
        vcodec: "none",
        acodec: null,
        audio_ext: "MP3",
        abr: 128,
        tbr: 128,
        filesize: 481115,
      },
    ],
    122
  );

  assert.equal(presets.length, 1);
  assert.equal(presets[0].key, "audio:standard");
  assert.equal(presets[0].kind, "audio");
  assert.equal(presets[0].ext, "mp3");
  assert.equal(presets[0].bitrate, 128);
  assert.match(presets[0].label, /原始音频 MP3/);
  assert.equal(presets[0].size, "~0.5 MB");

  // 原始流已是 MP3 时不再提供「转码 MP3」，避免二次有损与同名覆盖
  assert.ok(!presets.some((item) => item.key === "mp3"));
  assert.ok(!presets.some((item) => item.label.includes("MP4")));
});

test("音频档位的 yt-dlp 参数：原始流零转码，MP3 先取音频流", () => {
  assert.deepEqual(extractors.resolveFormatArgs("audio:standard"), [
    "-f",
    "standard/ba",
  ]);
  assert.deepEqual(extractors.resolveFormatArgs("audio:lossless"), [
    "-f",
    "lossless/ba",
  ]);

  const mp3Args = extractors.resolveFormatArgs("mp3");
  assert.deepEqual(mp3Args.slice(0, 2), ["-f", "ba/b"]);
  assert.ok(mp3Args.includes("-x"));
  assert.ok(mp3Args.includes("--audio-format"));
  assert.ok(mp3Args.includes("mp3"));

  assert.equal(extractors.resolveFormatArgs("audio:"), null);
  assert.equal(extractors.resolveFormatArgs("unknown"), null);
  assert.equal(extractors.isAudioFormatType("audio:standard"), true);
  assert.equal(extractors.isAudioFormatType("mp3"), true);
  assert.equal(extractors.isAudioFormatType("1080p"), false);
});

test("汽水音乐链接识别、SSR 数据提取与容器推断", () => {
  assert.equal(
    qishui.isQishuiUrl("https://qishui.douyin.com/s/iXv17hH4/"),
    true
  );
  assert.equal(qishui.isQishuiUrl("https://music.douyin.com/s/abc"), true);
  assert.equal(qishui.isQishuiUrl("https://music.163.com/song?id=1"), false);

  const html =
    '<script>_ROUTER_DATA = {"loaderData":{"track_page":{"audioWithLyricsOption":' +
    '{"url":"https://cdn.example.com/a.m4a?mime_type=audio_mp4","trackName":"测试歌曲",' +
    '"artistName":"测试歌手","duration":182.472,"track_id":"7655688045702989870"}}}}</script>';

  const raw = qishui.extractRouterData(html);
  assert.ok(raw);
  const parsed = JSON.parse(raw);
  const option = parsed.loaderData.track_page.audioWithLyricsOption;
  assert.equal(option.trackName, "测试歌曲");
  assert.equal(option.artistName, "测试歌手");
  assert.equal(option.track_id, "7655688045702989870");

  assert.equal(qishui.detectAudioExt(option.url), "m4a");
  assert.equal(
    qishui.detectAudioExt("https://cdn.example.com/a.mp3?mime_type=audio_mpeg"),
    "mp3"
  );
  assert.equal(
    qishui.detectAudioExt("https://cdn.example.com/a.flac?mime_type=audio_flac"),
    "flac"
  );
});

test("下载文件名净化，防止越权写入 Downloads 之外", () => {
  assert.equal(
    media.sanitizeFileName("残荷听雨_7655688045702989870"),
    "残荷听雨_7655688045702989870"
  );
  const traversal = media.sanitizeFileName("../../etc/passwd");
  assert.ok(!traversal.includes("/"), "净化后不得残留路径分隔符");
  assert.ok(!/^\.+$/.test(traversal), "净化后不得为 . 或 ..");
  assert.equal(media.sanitizeFileName(".."), "");
  assert.equal(media.sanitizeFileName("a/b:c*d?e\"f"), "a b c d e f");
  assert.equal(media.sanitizeFileName("   "), "");
});

test("Windows 跨平台兼容：环境变量、路径校验、浏览器 Cookie 与安装命令", () => {
  // Windows 下不得注入 /opt/homebrew/bin 或以冒号覆写 PATH
  const winEnv = media.buildToolEnv(
    { Path: "C:\\Windows\\System32;C:\\Tools" },
    "win32"
  );
  assert.equal(winEnv.Path, "C:\\Windows\\System32;C:\\Tools");
  assert.equal(winEnv.PATH, undefined);

  // macOS 下补齐 Homebrew 路径
  const macEnv = media.buildToolEnv({ PATH: "/usr/bin" }, "darwin");
  assert.ok(macEnv.PATH.includes("/opt/homebrew/bin"));
  assert.ok(macEnv.PATH.includes("/usr/local/bin"));

  // Windows 路径大小写不敏感且防御目录穿越
  assert.equal(
    media.isInsideDownloads(
      "c:\\users\\alice\\downloads\\song.mp3",
      "C:\\Users\\Alice\\Downloads",
      "win32"
    ),
    true
  );
  assert.equal(
    media.isInsideDownloads(
      "C:\\Users\\Alice\\Downloads\\..\\Desktop\\secret.txt",
      "C:\\Users\\Alice\\Downloads",
      "win32"
    ),
    false
  );

  // 支持 Edge / Firefox Cookie 来源与 winget 安装命令
  assert.equal(media.normalizeCookieSource("edge"), "edge");
  assert.equal(media.normalizeCookieSource("firefox"), "firefox");
  assert.equal(media.normalizeCookieSource("opera"), null);
  assert.match(media.installCommandForPlatform("win32"), /winget install/);

  // Windows Chrome DPAPI / 锁定数据库错误给出明确指引
  const dpapiHint = media.cookieErrorHint(
    "ERROR: Could not copy Chrome cookie database. See https://github.com/yt-dlp/yt-dlp/issues/7271"
  );
  assert.ok(dpapiHint && dpapiHint.includes("Firefox"));
});

test("批量链接提取、合集识别与参数边界保护", () => {
  const { urls, duplicateCount } = platforms.extractUrlsWithStats(
    "第一条 https://youtu.be/aaa111\n第二条 https://www.bilibili.com/video/BV1xx411c7mD，重复 https://youtu.be/aaa111"
  );
  assert.deepEqual(urls, [
    "https://youtu.be/aaa111",
    "https://www.bilibili.com/video/BV1xx411c7mD",
  ]);
  assert.equal(duplicateCount, 1);

  assert.equal(
    platforms.isLikelyPlaylistUrl(
      "https://www.youtube.com/watch?v=abc&list=PL12345"
    ),
    true
  );
  assert.equal(
    platforms.isLikelyPlaylistUrl("https://music.163.com/#/playlist?id=12345"),
    true
  );
  assert.equal(
    platforms.isLikelyPlaylistUrl("https://www.youtube.com/watch?v=abc"),
    false
  );

  // 下载设置边界校验，防止异常并发或非法值影响系统稳定性
  const clamped = settings.clampDownloadSettings({
    maxConcurrency: 99,
    concurrentFragments: 32,
    rateLimit: "999G",
    transcodeMode: "invalid",
    organizeBy: "unknown",
  });
  assert.equal(clamped.maxConcurrency, 4);
  assert.equal(clamped.concurrentFragments, 4);
  assert.equal(clamped.rateLimit, "");
  assert.equal(clamped.transcodeMode, "mac-compat");
  assert.equal(clamped.organizeBy, "flat");
});

test("自定义下载目录安全边界、归档子目录与自定义代理", () => {
  const fakeHome = "/Users/alice";
  // 拒绝越出主目录或直接写主目录根
  assert.equal(
    media.resolveSafeDownloadDir("/etc/passwd", fakeHome, "darwin"),
    "/Users/alice/Downloads"
  );
  assert.equal(
    media.resolveSafeDownloadDir("~", fakeHome, "darwin"),
    "/Users/alice/Downloads"
  );
  assert.equal(
    media.resolveSafeDownloadDir("~/Movies/Clips", fakeHome, "darwin"),
    "/Users/alice/Movies/Clips"
  );
  assert.equal(
    media.isInsideAllowedDownloadArea(
      "/Users/alice/Movies/Clips/test.mp4",
      "~/Movies/Clips",
      fakeHome,
      "darwin"
    ),
    true
  );
  assert.equal(
    media.isInsideAllowedDownloadArea(
      "/etc/hosts",
      "~/Movies/Clips",
      fakeHome,
      "darwin"
    ),
    false
  );

  // 子目录归档
  assert.equal(
    media.resolveOrganizedDir({
      baseDir: "/Users/alice/Downloads",
      organizeBy: "type",
      isAudio: true,
    }),
    "/Users/alice/Downloads/Audio"
  );
  assert.equal(
    media.resolveOrganizedDir({
      baseDir: "/Users/alice/Downloads",
      organizeBy: "platform",
      isAudio: false,
      platformLabel: "Bilibili",
    }),
    "/Users/alice/Downloads/Bilibili"
  );

  // 国内直连优先于自定义代理；国际站点使用自定义代理
  assert.deepEqual(
    media.buildProxyArgs("cn", {
      cnDirect: true,
      proxyUrl: "http://127.0.0.1:7890",
    }),
    ["--proxy", ""]
  );
  assert.deepEqual(
    media.buildProxyArgs("global", {
      cnDirect: true,
      proxyUrl: "http://127.0.0.1:7890",
    }),
    ["--proxy", "http://127.0.0.1:7890"]
  );
});

test("字幕提取、片段截取与断点续传/分片并发参数生成", async () => {
  const subs = extractors.extractSubtitles({
    subtitles: {
      en: [{ ext: "vtt" }],
      "zh-Hans": [{ ext: "vtt" }],
    },
    automatic_captions: {
      ja: [{ ext: "vtt" }],
      en: [{ ext: "vtt" }],
    },
  });
  assert.equal(subs[0].lang, "zh-Hans");
  assert.equal(subs[0].auto, false);
  assert.equal(subs[1].lang, "en");
  assert.equal(subs[2].lang, "ja");
  assert.equal(subs[2].auto, true);

  const cmd = await extractors.prepareDownloadCommand({
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    formatType: "1080p",
    formatArgs: extractors.resolveFormatArgs("1080p"),
    cookie: null,
    network: { cnDirect: true },
    downloadSettings: {
      maxConcurrency: 2,
      concurrentFragments: 8,
      rateLimit: "10M",
      transcodeMode: "remux-only",
      downloadDir: "",
      organizeBy: "flat",
      embedMetadata: true,
    },
    clipRange: { start: "00:30", end: "01:15" },
    subtitle: { mode: "srt", lang: "zh-Hans" },
  });

  assert.ok(cmd.args.includes("--continue"));
  assert.equal(cmd.args[cmd.args.indexOf("--concurrent-fragments") + 1], "8");
  assert.equal(cmd.args[cmd.args.indexOf("--limit-rate") + 1], "10M");
  assert.equal(
    cmd.args[cmd.args.indexOf("--download-sections") + 1],
    "*00:30-01:15"
  );
  assert.ok(cmd.args.includes("--write-subs"));
  assert.equal(cmd.args[cmd.args.indexOf("--sub-langs") + 1], "zh-Hans");
  assert.equal(cmd.args[cmd.args.indexOf("--convert-subs") + 1], "srt");

  // 纯音频档位同样支持片段截取（且不注入视频专用的 --force-keyframes-at-cuts）
  const audioClipCmd = await extractors.prepareDownloadCommand({
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    formatType: "mp3",
    formatArgs: extractors.resolveFormatArgs("mp3"),
    cookie: null,
    network: { cnDirect: true },
    clipRange: { start: "10", end: "25" },
  });
  assert.equal(
    audioClipCmd.args[audioClipCmd.args.indexOf("--download-sections") + 1],
    "*10-25"
  );
  assert.ok(!audioClipCmd.args.includes("--force-keyframes-at-cuts"));
});

test("Liquid Glass 主题预设完整且自定义取色动态计算三阶色阶与反色", () => {
  assert.equal(theme.THEME_PRESETS.length, 11);
  assert.equal(theme.DEFAULT_ACCENT, "apple");
  assert.equal(theme.isAccentId("apple"), true);
  assert.equal(theme.isAccentId("custom"), true);
  assert.equal(theme.isAccentId("unknown"), false);

  // 极浅/近白色自动切换深黑文字，鲜艳彩色保持白色文字更协调
  const bright = theme.computeCustomAccentTokens("#f4f4f5");
  assert.equal(bright.on, "#09090b");
  assert.equal(bright.rgb, "244, 244, 245");

  const vibrant = theme.computeCustomAccentTokens("#f472b6");
  assert.equal(vibrant.on, "#ffffff");

  // 深色自动使用纯白文字
  const deep = theme.computeCustomAccentTokens("#18181b");
  assert.equal(deep.on, "#ffffff");
  assert.equal(deep.rgb, "24, 24, 27");
});

test("下载前预览流挑选：兼容渐进式 MP4（acodec 未标注）与 DASH 双轨同步", () => {
  // 场景 1：Instagram / 小红书等渐进式 MP4 未显式标明 acodec
  const progressive = extractors.registerPlayablePreview(
    {},
    [
      {
        url: "https://cdn.example.com/reel.mp4",
        ext: "mp4",
        height: 1280,
        vcodec: "avc1",
        acodec: null,
      },
    ],
    false
  );
  assert.ok(progressive && progressive.kind === "video");
  assert.equal(progressive.audioToken, undefined);

  // 场景 2：B 站 / YouTube DASH 音视频分离流自动配对视频+伴音令牌
  const dash = extractors.registerPlayablePreview(
    {},
    [
      {
        url: "https://cdn.example.com/video.mp4",
        ext: "mp4",
        height: 720,
        vcodec: "avc1",
        acodec: "none",
      },
      {
        url: "https://cdn.example.com/audio.m4a",
        ext: "m4a",
        vcodec: "none",
        acodec: "mp4a",
        abr: 128,
      },
    ],
    false
  );
  assert.ok(dash && dash.kind === "video" && dash.audioToken);
});
