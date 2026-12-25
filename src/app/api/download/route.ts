import { execFile, spawn } from "node:child_process";
import type {
  ChildProcess,
  ChildProcessWithoutNullStreams,
} from "node:child_process";
import { open, rename, rmdir, rm, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { NextResponse } from "next/server";
import {
  DOWNLOADS_DIR,
  TOOL_ENV,
  errorMessage,
  installCommandForPlatform,
  isHttpUrl,
  lastMeaningfulLine,
  normalizeCookieSource,
  normalizeNetworkSettings,
  platformErrorHint,
  sanitizeFileName,
} from "@/lib/media";
import {
  STAGING_DIR,
  isAudioFormatType,
  prepareDownloadCommand,
  resolveFormatArgs,
} from "@/lib/extractors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);

const DIRECT_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";

interface DirectTarget {
  url: string;
  filename: string;
  ext: string;
}

/** 校验解析器给出的直链下载参数，避免任意地址或越权路径写入 */
function readDirectTarget(value: unknown): DirectTarget | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;

  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  const filename = typeof raw.filename === "string" ? raw.filename.trim() : "";
  const ext = typeof raw.ext === "string" ? raw.ext.trim().toLowerCase() : "";

  if (!isHttpUrl(url)) return null;
  if (!filename || !ext) return null;
  if (!/^[a-z0-9]{1,8}$/.test(ext)) return null;

  const base = sanitizeFileName(filename.replace(/\.[a-z0-9]{1,8}$/i, ""));
  if (!base) return null;

  return { url, filename: `${base}.${ext}`, ext };
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    url?: unknown;
    formatType?: unknown;
    browserCookie?: unknown;
    network?: unknown;
    direct?: unknown;
  } | null;

  const url = typeof body?.url === "string" ? body.url.trim() : "";
  if (!isHttpUrl(url)) {
    return NextResponse.json(
      { ok: false, message: "请提供合法的 http/https 链接" },
      { status: 400 }
    );
  }

  const formatType = typeof body?.formatType === "string" ? body.formatType : "";
  const formatArgs = resolveFormatArgs(formatType);
  if (!formatArgs) {
    return NextResponse.json(
      { ok: false, message: "不支持的画质选项" },
      { status: 400 }
    );
  }
  const cookie = normalizeCookieSource(body?.browserCookie);
  const network = normalizeNetworkSettings(body?.network);

  // 解析器直出音频地址（汽水音乐等）时绕过 yt-dlp，直接下载 CDN 资源
  const direct = readDirectTarget(body?.direct);

  let prepared: { args: string[]; platformId: string | undefined };
  try {
    prepared = await prepareDownloadCommand({
      url,
      formatType,
      formatArgs,
      cookie,
      network,
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, message: errorMessage(error, "准备下载参数失败") },
      { status: 422 }
    );
  }

  const { args, platformId } = prepared;
  const encoder = new TextEncoder();
  let child: ChildProcessWithoutNullStreams | null = null;
  let mediaChild: ChildProcess | null = null;
  let closed = false;

  // SSE 断开 / 前端取消时终止子进程，避免残留下载
  const stopChild = () => {
    closed = true;
    for (const proc of [child, mediaChild]) {
      if (proc && proc.exitCode === null && !proc.killed) {
        try {
          proc.kill("SIGTERM");
        } catch {
          // 进程可能已退出，忽略
        }
      }
    }
  };

  const runFfmpeg = (ffmpegArgs: string[]): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      const ffmpegProcess = spawn("ffmpeg", ffmpegArgs, {
        env: TOOL_ENV,
        stdio: "ignore",
        windowsHide: true,
      });
      mediaChild = ffmpegProcess;
      ffmpegProcess.on("error", () => {
        mediaChild = null;
        resolve(false);
      });
      ffmpegProcess.on("close", (exitCode) => {
        mediaChild = null;
        resolve(exitCode === 0);
      });
    });

  /**
   * 落盘兜底：统一扩展名大小写并校验文件真实存在。
   *
   * 网易云等平台返回的 ext 是大写 MP3，macOS 大小写不敏感的 APFS 会把
   * `x.mp3` 与 `x.MP3` 视为同一个文件；若此时仍走 ExtractAudio 转码，
   * yt-dlp 会把刚写好的目标当作「原始文件」删除，导致进度 100% 但本地无文件。
   * 这里在下载结束后统一小写化并做存在性校验，杜绝「幽灵成功」。
   */
  const finalizeOutput = async (
    filePath: string
  ): Promise<{ ok: true; path: string } | { ok: false; message: string }> => {
    const parsed = path.parse(filePath);
    const ext = parsed.ext;
    let target = filePath;

    // 转码档位先落在暂存目录，这里搬回 ~/Downloads
    if (target.startsWith(STAGING_DIR + path.sep)) {
      const destination = path.join(
        DOWNLOADS_DIR,
        path.relative(STAGING_DIR, target)
      );
      try {
        await rename(target, destination);
        target = destination;
      } catch {
        // 搬运失败时保留暂存路径继续校验
      }
    }

    if (ext && ext !== ext.toLowerCase()) {
      const lowered = path.join(parsed.dir, `${parsed.name}${ext.toLowerCase()}`);
      try {
        await rename(filePath, lowered);
        target = lowered;
      } catch {
        // 重命名失败时保留原路径继续校验
      }
    }

    const stats = await stat(target).catch(() => null);
    if (stats?.isFile()) {
      if (stats.size <= 0) {
        return { ok: false, message: "下载结束但生成的文件为空，请重试" };
      }
      return { ok: true, path: target };
    }

    // 兜底：按大小写不敏感的方式在同一目录找回文件
    const sibling = await findCaseInsensitiveSibling(parsed.dir, parsed.name);
    if (sibling) {
      return { ok: true, path: sibling };
    }

    return {
      ok: false,
      message:
        "下载流程已结束，但未能在 ~/Downloads 找到输出文件，请重试或更换画质档位",
    };
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (payload: Record<string, unknown>) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)
          );
        } catch {
          closed = true;
        }
      };

      const complete = (filePath?: string) => {
        if (closed) return;
        send({ status: "done", filePath });
        closed = true;
        void cleanupStaging();
        try {
          controller.close();
        } catch {
          // 已关闭
        }
      };

      const fail = (message: string) => {
        if (closed) return;
        send({ status: "error", message });
        closed = true;
        void cleanupStaging();
        try {
          controller.close();
        } catch {
          // 已关闭
        }
      };

      /** 解析器直链下载：直接流式写入 ~/Downloads */
      const runDirectDownload = async (target: DirectTarget): Promise<string> => {
        const response = await fetch(target.url, {
          headers: {
            "User-Agent": DIRECT_UA,
            Referer: "https://qishui.douyin.com/",
          },
          signal: request.signal,
        });

        if (!response.ok || !response.body) {
          throw new Error(`音频直链返回 ${response.status}，请重新复制分享链接`);
        }

        const totalHeader = Number(response.headers.get("content-length") ?? 0);
        const total = Number.isFinite(totalHeader) ? totalHeader : 0;
        const destination = path.join(DOWNLOADS_DIR, target.filename);

        const handle = await open(destination, "w");
        const reader = response.body.getReader();
        const startedAt = Date.now();
        let received = 0;
        let lastEmit = 0;

        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;

            await handle.write(value);
            received += value.byteLength;

            const now = Date.now();
            if (now - lastEmit >= 200) {
              lastEmit = now;
              const elapsed = Math.max(1, now - startedAt) / 1000;
              const speed = received / elapsed;
              send({
                status: "downloading",
                progress: total
                  ? Math.min(100, (received / total) * 100)
                  : 0,
                speed: `${(speed / 1024 / 1024).toFixed(2)}MiB/s`,
                eta:
                  total && speed > 0
                    ? formatEta((total - received) / speed)
                    : "",
              });
            }
          }
        } finally {
          await handle.close().catch(() => {});
        }

        if (received <= 0) {
          throw new Error("音频直链返回空内容，请重试");
        }

        return destination;
      };

      if (direct) {
        runDirectDownload(direct)
          .then((filePath) => complete(filePath))
          .catch((error) => fail(errorMessage(error, "音频下载失败，请重试")));
        return;
      }

      /**
       * 确保下载完成的视频可被 macOS QuickTime / 访达预览直接打开：
       * - H.264 直接放行
       * - HEVC 若封装标签为 hev1（常见于 B 站），无损秒级重封装为 hvc1
       * - VP9 / AV1 等优先使用 Apple Silicon VideoToolbox 硬件加速转 H.264，失败回退 libx264
       */
      const ensureMacPlayable = async (input: string): Promise<string> => {
        if (closed) return input;

        let codec = "";
        let codecTag = "";
        try {
          const { stdout } = await execFileAsync(
            "ffprobe",
            [
              "-v",
              "error",
              "-select_streams",
              "v:0",
              "-show_entries",
              "stream=codec_name,codec_tag_string",
              "-of",
              "csv=p=0",
              input,
            ],
            { env: TOOL_ENV, timeout: 15000, windowsHide: true }
          );
          const [name = "", tag = ""] = stdout.trim().split(",");
          codec = name.trim().toLowerCase();
          codecTag = tag.trim().toLowerCase();
        } catch {
          return input;
        }

        if (!codec || codec === "h264") return input;
        if (codec === "hevc" && codecTag === "hvc1") return input;
        if (closed) return input;

        send({ status: "merging" });

        const parsed = path.parse(input);
        const tempPath = path.join(parsed.dir, `${parsed.name}.compat.mp4`);

        let converted = false;
        if (codec === "hevc") {
          // 无损重封装 hev1 -> hvc1，耗时通常 <1 秒且零画质损失
          converted = await runFfmpeg([
            "-y",
            "-v",
            "error",
            "-i",
            input,
            "-c",
            "copy",
            "-tag:v",
            "hvc1",
            "-movflags",
            "+faststart",
            tempPath,
          ]);
        }

        if (!converted && !closed) {
          // 优先使用 macOS VideoToolbox 硬件编码加速
          converted = await runFfmpeg([
            "-y",
            "-v",
            "error",
            "-i",
            input,
            "-c:v",
            "h264_videotoolbox",
            "-q:v",
            "65",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            tempPath,
          ]);
        }

        if (!converted && !closed) {
          // 硬件编码不可用时自动回退 libx264 软编码
          converted = await runFfmpeg([
            "-y",
            "-v",
            "error",
            "-i",
            input,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            tempPath,
          ]);
        }

        if (!converted) {
          await rm(tempPath, { force: true }).catch(() => {});
          return input;
        }

        const outputPath =
          parsed.ext.toLowerCase() === ".mp4"
            ? input
            : path.join(parsed.dir, `${parsed.name}.mp4`);

        try {
          await unlink(input);
          await rename(tempPath, outputPath);
          return outputPath;
        } catch {
          await rm(tempPath, { force: true }).catch(() => {});
          return input;
        }
      };

      child = spawn("yt-dlp", args, { env: TOOL_ENV, windowsHide: true });
      child.stdin.end();

      let stdoutBuffer = "";
      let stderrBuffer = "";
      let mergedPath = "";
      let audioPath = "";
      let lastDestination = "";

      const handleLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line) return;

        // [download]  45.3% of  10.00MiB at  3.21MiB/s ETA 00:07
        const progressMatch = line.match(/\[download\]\s+([\d.]+)%/);
        if (progressMatch) {
          const speedMatch = line.match(/at\s+([\d.]+\s*[KMGTP]?i?B\/s)/i);
          const etaMatch = line.match(/ETA\s+(\d+(?::\d+){1,2})/);
          send({
            status: "downloading",
            progress: Math.min(100, Number.parseFloat(progressMatch[1])),
            speed: speedMatch ? speedMatch[1].replace(/\s+/g, "") : "",
            eta: etaMatch ? etaMatch[1] : "",
          });
          return;
        }

        if (line.includes("[Merger]") || line.includes("Merging formats into")) {
          const mergeMatch = line.match(/Merging formats into "(.+)"/);
          if (mergeMatch) mergedPath = mergeMatch[1];
          send({ status: "merging" });
          return;
        }

        if (line.includes("[ExtractAudio]")) {
          send({ status: "merging" });
          const audioMatch = line.match(/Destination:\s+(.+)$/);
          if (audioMatch) audioPath = audioMatch[1].trim();
          return;
        }

        const destinationMatch = line.match(/\[download\]\s+Destination:\s+(.+)$/);
        if (destinationMatch) {
          lastDestination = destinationMatch[1].trim();
          return;
        }

        const alreadyMatch = line.match(
          /\[download\]\s+(.+?)\s+has already been downloaded/
        );
        if (alreadyMatch) lastDestination = alreadyMatch[1].trim();
      };

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdoutBuffer += chunk;
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = lines.pop() ?? "";
        lines.forEach(handleLine);
      });

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderrBuffer = (stderrBuffer + chunk).slice(-4000);
      });

      child.on("error", (error: NodeJS.ErrnoException) => {
        request.signal.removeEventListener("abort", stopChild);
        if (closed) return;
        send({
          status: "error",
          message:
            error.code === "ENOENT"
              ? `未找到 yt-dlp，请先执行 ${installCommandForPlatform()}`
              : error.message,
        });
        closed = true;
        try {
          controller.close();
        } catch {
          // 已关闭
        }
      });

      child.on("close", (code) => {
        request.signal.removeEventListener("abort", stopChild);
        if (closed) return;

        if (stdoutBuffer.trim()) {
          handleLine(stdoutBuffer);
          stdoutBuffer = "";
        }

        if (code === 0) {
          const finalPath =
            mergedPath || audioPath || lastDestination || undefined;

          if (!finalPath) {
            fail("下载结束但未能确认输出文件路径，请重试");
            return;
          }

          void finalizeOutput(finalPath)
            .then(async (result) => {
              if (!result.ok) {
                fail(result.message);
                return;
              }

              // 纯音频无需走 macOS 视频兼容转码链路
              if (isAudioFormatType(formatType)) {
                complete(result.path);
                return;
              }

              const output = await ensureMacPlayable(result.path);
              complete(output);
            })
            .catch(() => complete(finalPath));
          return;
        }

        const detail = lastMeaningfulLine(stderrBuffer).replace(
          /^ERROR:\s*/i,
          ""
        );
        send({
          status: "error",
          message:
            platformErrorHint(detail, platformId, Boolean(cookie)) ||
            detail ||
            `yt-dlp 退出码 ${code ?? "未知"}`,
        });

        closed = true;
        try {
          controller.close();
        } catch {
          // 已关闭
        }
      });

      request.signal.addEventListener("abort", stopChild);
    },
    cancel() {
      stopChild();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

/** 清理暂存目录：仅在目录为空时删除，避免影响并发中的转码任务 */
async function cleanupStaging(): Promise<void> {
  await rmdir(STAGING_DIR).catch(() => {});
}

/** 在同一目录中按大小写不敏感的方式找回目标文件 */
async function findCaseInsensitiveSibling(
  dir: string,
  baseName: string
): Promise<string | null> {
  try {
    const { readdir } = await import("node:fs/promises");
    const entries = await readdir(dir);
    const target = baseName.toLowerCase();
    const hit = entries.find((name) => {
      const parsed = path.parse(name);
      return parsed.name.toLowerCase() === target;
    });
    return hit ? path.join(dir, hit) : null;
  } catch {
    return null;
  }
}

/** 秒数格式化为 ETA 文本 */
function formatEta(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes > 59) {
    const hours = Math.floor(minutes / 60);
    return `${hours}:${String(minutes % 60).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  }
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}
