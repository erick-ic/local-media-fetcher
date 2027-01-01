# Local Media Fetcher

基于 `Next.js`、`yt-dlp` 与 `ffmpeg` 的本地多平台视频 / 音频下载控制台，支持 macOS 与 Windows，默认落盘至 `~/Downloads`（可在设置中自定义目录与自动归档）。

![Local Media Fetcher 控制台预览](./public/preview-index.png)

## 核心特性

- **统一入口，智能提取与批量预览**：
  - 直接粘贴单条链接、多条链接或混合分享口令（含中英文文案、Emoji、标点），自动提取纯净 URL 并去重提示；国内平台短链（`b23.tv`、`xhslink.com`）自动展开并规范化；
  - 粘贴多条链接自动进入批量模式（支持继续粘贴追加、单条移除），后台自动并发 2 路解析封面、标题、时长与作者信息，并同步带入下载队列与历史；
  - 支持 B 站多 P、Instagram 轮播、YouTube 播放列表与歌单合集解析（上限 50 项），按需勾选下载。
- **后台任务调度器 + 全局单一 SSE 流**：
  - 下载任务由 Node 服务端 `TaskManager` 独立托管，**刷新或关闭页面不会中断下载**；
  - 支持最大同时下载数配置（1–4，默认 2），超出自动进入排队态，服务退出或取消时自动清理 `yt-dlp` / `ffmpeg` 子进程；
  - 默认开启断点续传（`--continue`）、HLS/DASH 分片并发下载（1/2/4/8）、自动重试与可选单任务限速。
- **视频/音频片段截取、在线试播与字幕**：
  - 支持填写起止时间（如 `00:30 - 01:45` 或纯秒数），实时回显截取时长并按比例估算各档位体积，仅拉取目标区间分片；支持同步下载 `.srt` 字幕或内嵌软字幕；
  - 支持**下载前在线预览**（经受限令牌代理转发，支持拖动进度条一键「设为起点 / 设为终点」并**循环试播截取片段**）以及**下载后本地播放核验**；
  - `/settings` 提供 3 档转码策略：`QuickTime 兼容`（macOS 下 HEVC `hev1` 秒级无损重封装 `hvc1`，VP9/AV1 优先 VideoToolbox 硬件加速）、`仅无损重封装`、`保留原始流（零转码）`；Windows / Linux 自动跳过不必要的软编码重压。
- **国内外自动网络分流 & 自定义代理**：
  - Bilibili、小红书、网易云、QQ音乐、汽水音乐等国内站点默认强制直连（`--proxy ""`），避免海外代理触发地区限制或限速；
  - 支持在 `/settings` 配置国际平台自定义代理地址（`http://` / `socks5://`），无需每次手动修改终端环境变量。
- **浏览器 Cookie 接力**：
  - 支持一键选用本机 Chrome / Safari（macOS）或 Edge / Chrome / Firefox（Windows）登录态，解锁 Instagram 受限内容、Bilibili 1080p/4K 高清流及音乐平台完整版；切换 Cookie 后提供一键重新解析提示。
- **音乐平台音频直出与元数据补全**：
  - 网易云音乐、QQ音乐复用 `yt-dlp` 解析器，汽水音乐走内置专用 SSR 解析器；
  - 默认下载平台原始音频流（零转码、零二次有损），开启元数据嵌入后自动写入歌名、歌手与封面标签（汽水音乐同步导出 `.lrc` 歌词）；
  - 「仅音频 MP3」直接拉取音频流再转码，并通过独立暂存目录落盘、统一校正扩展名大小写与文件存在性校验，杜绝幽灵成功。
- **自定义存储目录、归档与本地管理**：
  - 支持自定义下载根目录（安全限制在用户主目录 `~` 内）及按「不分类 / 音视频 (`Video`/`Audio`) / 平台名」自动建子目录；
  - 重启后自动巡检文件存在性，支持一键「清理失效」历史记录、查看失败任务原始错误日志，以及一键在 Finder / 资源管理器中高亮定位文件。
- **Liquid Glass 光学材质与明暗双模主题**：
  - 内置 11 款大厂双模调校主题色（默认 `apple`）+ 第 12 项自由取色（自动计算三阶色阶与对比度反色），支持浅色 / 深色 / 跟随系统无闪烁切换。

## 支持平台

| 区域 | 平台 | 说明 |
| :--- | :--- | :--- |
| **国际** | YouTube、TikTok、X、Facebook、Instagram | 公开内容免登录；Instagram 多数内容需开启浏览器 Cookie |
| **国内** | Bilibili、小红书 | 默认直连；Bilibili 未登录最高 480p，开启 Cookie 可解锁 1080p / 4K；小红书建议复制完整分享链接 |
| **国内音乐** | 网易云音乐、QQ音乐、汽水音乐 | 音乐链接默认只给音频档位（原始流直出）；网易云 / QQ音乐 需浏览器 Cookie 才能拿到完整版与高音质，汽水音乐单曲分享链接免登录 |

> 页面顶部平台徽章支持直接点击跳转至对应平台官网。

## 环境要求

- **操作系统**：macOS（Apple Silicon VideoToolbox 与 Finder 联动优化） / Windows（资源管理器与 Edge/Chrome/Firefox Cookie 支持）
- **Node.js**：推荐 v20+
- **本地 CLI 依赖**：`yt-dlp`、`ffmpeg`（含 `ffprobe`）

```bash
# macOS
brew install yt-dlp ffmpeg

# Windows
winget install yt-dlp.yt-dlp Gyan.FFmpeg
```

## 快速开始

```bash
# 1. 安装依赖
npm install

# 2. 启动本地控制台（默认端口 3001）
npm run dev
```

启动后在浏览器访问：http://localhost:3001

## 浏览器 Cookie 使用说明

- **浏览器接力**：在页面右上角「Cookies」切换即可；请确保目标平台已在所选浏览器的**普通窗口**（非无痕/访客模式）登录。
- **macOS 权限提示**：若提示无法读取浏览器 Cookie 数据库，请前往 **系统设置 → 隐私与安全性 → 完全磁盘访问权限**，为实际运行 `npm run dev` 的终端或 IDE 开启权限，完全退出（`Cmd + Q`）并重启服务后重试。

## 常用脚本

```bash
npm run dev     # 启动开发服务器（http://localhost:3001）
npm run build   # 生产构建与 TypeScript 类型校验
npm run start   # 启动生产服务
npm run lint    # ESLint 检查
npm test        # 离线回归测试（平台配置、URL 提取/去重、代理分流、安全边界、字幕/片段参数、主题色计算）
npm run smoke   # 真实链接冒烟巡检（仅解析不下载，需先启动 dev 服务）
```

> 使用 `npm run smoke` 前，可将 `scripts/smoke-urls.example.json` 复制为 `scripts/smoke-urls.local.json`（已被 `.gitignore` 忽略）并填入个人测试链接；如需附带 Cookie，可执行 `SMOKE_COOKIE=chrome npm run smoke`。

## 项目结构

```text
src/
├── app/
│   ├── page.tsx                  # 主控制台（统一输入、批量并发预览、合集勾选、片段/字幕、全局 SSE 队列与历史）
│   ├── settings/page.tsx         # 偏好设置（并发/分片/限速、转码策略、存储归档、网络代理、引擎诊断、Liquid Glass 主题）
│   ├── layout.tsx                # 全局布局与首屏无闪烁主题恢复脚本
│   ├── globals.css               # Liquid Glass 光学材质、11 套双模色阶与跑马灯样式
│   └── api/
│       ├── health/route.ts       # yt-dlp / ffmpeg / VideoToolbox 硬件能力自检
│       ├── parse/route.ts        # 链接规范化、字幕/合集/元数据解析
│       ├── tasks/route.ts        # 任务列表快照、单条/批量入队与清空历史
│       ├── tasks/stream/route.ts # 全局单一 SSE 任务状态推送流
│       ├── tasks/[id]/route.ts   # 单任务取消、重试与删除
│       ├── preview/remote/route.ts # 下载前受限令牌代理预览流（支持 Range 拖动）
│       ├── preview/local/route.ts  # 下载后本地文件 Range 流式预览（限制在允许目录内）
│       ├── file-status/route.ts  # 配置目录内文件存在性巡检
│       └── open-folder/route.ts  # Finder / 资源管理器高亮定位（限制在允许目录内）
└── lib/
    ├── task-manager.ts           # 单例后台任务调度器（并发控制、进程清理、转码与元数据封装）
    ├── preview-registry.ts       # 下载前预览流临时令牌注册表（防 SSRF，20 分钟 TTL）
    ├── settings.ts               # 下载、并发、转码与存储归档共享配置及边界校验
    ├── platforms.ts              # 统一平台注册表、多链接提取/去重与播放列表识别
    ├── url-normalizer.ts         # 国内短链展开与 URL 规范化（含 SSRF 防护）
    ├── media.ts                  # 安全路径边界、归档目录、代理参数与平台报错指引
    ├── theme.ts                  # Liquid Glass 11 款预设与自定义 HEX 动态三阶色阶计算
    └── extractors/               # 解析与下载命令统一封装
        ├── index.ts              # yt-dlp 解析、字幕/合集提取、片段与音画质下载参数
        ├── qishui.ts             # 汽水音乐专用解析器（含元数据与歌词提取）
        └── types.ts              # 解析与下载共享类型定义
```
