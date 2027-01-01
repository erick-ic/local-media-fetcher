import { execFile, spawn } from "node:child_process";
import type {
  ChildProcess,
  ChildProcessWithoutNullStreams,
} from "node:child_process";
import crypto from "node:crypto";
import {
  mkdir,
  open,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  TOOL_ENV,
  errorMessage,
  installCommandForPlatform,
  isHttpUrl,
  lastMeaningfulLine,
  normalizeCookieSource,
  normalizeDownloadSettings,
  normalizeNetworkSettings,
  platformErrorHint,
  resolveOrganizedDir,
  resolveSafeDownloadDir,
  sanitizeFileName,
  type CookieBrowser,
} from "@/lib/media";
import type { NetworkSettings } from "@/lib/platforms";
import type { DownloadSettings, TranscodeMode } from "@/lib/settings";
import {
  isAudioFormatType,
  prepareDownloadCommand,
  resolveFormatArgs,
} from "@/lib/extractors";
import type {
  ClipRange,
  DirectDownload,
  SubtitlePreference,
} from "@/lib/extractors/types";

const execFileAsync = promisify(execFile);

const DIRECT_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";

const MAX_STORED_TASKS = 150;

export type TaskStatus =
  | "queued"
  | "downloading"
  | "merging"
  | "done"
  | "error"
  | "canceled";

export interface ManagedTask {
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
  createdAt: number;
}

export interface EnqueueJobInput {
  sourceKey?: string;
  url: string;
  formatType: string;
  formatLabel?: string;
  title?: string;
  thumbnail?: string | null;
  platformLabel?: string | null;
  browserCookie?: unknown;
  network?: unknown;
  downloadSettings?: unknown;
  direct?: unknown;
  clipRange?: ClipRange | null;
  subtitle?: SubtitlePreference | null;
}

interface InternalJobConfig {
  cookie: CookieBrowser | null;
  network: NetworkSettings;
  downloadSettings: DownloadSettings;
  direct: DirectDownload | null;
  clipRange: ClipRange | null;
  subtitle: SubtitlePreference | null;
}

interface RunningHandle {
  child: ChildProcessWithoutNullStreams | null;
  mediaChild: ChildProcess | null;
  abortController: AbortController;
  canceled: boolean;
}

export type TaskStreamEvent =
  | { type: "snapshot"; tasks: ManagedTask[]; maxConcurrency: number }
  | { type: "upsert"; task: ManagedTask }
  | { type: "remove"; taskId: string }
  | { type: "clear"; tasks: ManagedTask[] };

type Subscriber = (event: TaskStreamEvent) => void;

function readDirectTarget(value: unknown): DirectDownload | null {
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

  return {
    url,
    filename: `${base}.${ext}`,
    ext,
    title: typeof raw.title === "string" ? raw.title.trim() : undefined,
    artist: typeof raw.artist === "string" ? raw.artist.trim() : null,
    cover:
      typeof raw.cover === "string" && isHttpUrl(raw.cover.trim())
        ? raw.cover.trim()
        : null,
    lyrics: typeof raw.lyrics === "string" ? raw.lyrics : null,
  };
}

function terminateProcess(proc: ChildProcess | null) {
  if (!proc || proc.exitCode !== null || proc.killed) return;
  try {
    proc.kill("SIGTERM");
  } catch {
    return;
  }
  const timer = setTimeout(() => {
    if (proc.exitCode === null && !proc.killed) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // 已退出
      }
    }
  }, 3000);
  timer.unref();
}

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

async function findCaseInsensitiveSibling(
  dir: string,
  baseName: string
): Promise<string | null> {
  try {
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

class TaskManager {
  private tasks: ManagedTask[] = [];
  private configs = new Map<string, InternalJobConfig>();
  private running = new Map<string, RunningHandle>();
  private subscribers = new Set<Subscriber>();
  private maxConcurrency = 2;

  constructor() {
    this.registerShutdownHooks();
  }

  private registerShutdownHooks() {
    const globalRef = globalThis as { __lmfCleanupRegistered?: boolean };
    if (globalRef.__lmfCleanupRegistered) return;
    globalRef.__lmfCleanupRegistered = true;

    const cleanupAll = () => {
      this.running.forEach((handle) => {
        handle.canceled = true;
        handle.abortController.abort();
        terminateProcess(handle.child);
        terminateProcess(handle.mediaChild);
      });
    };

    process.once("SIGINT", cleanupAll);
    process.once("SIGTERM", cleanupAll);
  }

  listTasks(): ManagedTask[] {
    return this.tasks.map((task) => ({ ...task }));
  }

  getMaxConcurrency(): number {
    return this.maxConcurrency;
  }

  subscribe(listener: Subscriber): () => void {
    this.subscribers.add(listener);
    listener({
      type: "snapshot",
      tasks: this.listTasks(),
      maxConcurrency: this.maxConcurrency,
    });
    return () => {
      this.subscribers.delete(listener);
    };
  }

  private emit(event: TaskStreamEvent) {
    this.subscribers.forEach((listener) => {
      try {
        listener(event);
      } catch {
        // 忽略单个订阅者异常
      }
    });
  }

  private updateTask(taskId: string, patch: Partial<ManagedTask>) {
    const idx = this.tasks.findIndex((item) => item.id === taskId);
    if (idx < 0) return;
    const updated = { ...this.tasks[idx], ...patch };
    this.tasks[idx] = updated;
    this.emit({ type: "upsert", task: { ...updated } });
  }

  private pruneOldTasks() {
    if (this.tasks.length <= MAX_STORED_TASKS) return;
    const keep: ManagedTask[] = [];
    for (const task of this.tasks) {
      if (
        keep.length < MAX_STORED_TASKS ||
        task.status === "queued" ||
        task.status === "downloading" ||
        task.status === "merging"
      ) {
        keep.push(task);
      } else {
        this.configs.delete(task.id);
      }
    }
    this.tasks = keep;
  }

  /** 将一个或多个下载任务加入调度队列 */
  enqueue(input: EnqueueJobInput): { ok: true; task: ManagedTask } | { ok: false; message: string } {
    const url = typeof input.url === "string" ? input.url.trim() : "";
    if (!isHttpUrl(url)) {
      return { ok: false, message: "请提供合法的 http/https 链接" };
    }

    const formatType =
      typeof input.formatType === "string" ? input.formatType.trim() : "";
    if (!resolveFormatArgs(formatType)) {
      return { ok: false, message: "不支持的画质或音质选项" };
    }

    const downloadSettings = normalizeDownloadSettings(input.downloadSettings);
    this.maxConcurrency = downloadSettings.maxConcurrency;

    const sourceKey =
      typeof input.sourceKey === "string" && input.sourceKey.trim()
        ? input.sourceKey.trim()
        : url;

    // 防止同一资源的同一档位重复排队/下载
    const duplicate = this.tasks.find(
      (task) =>
        task.sourceKey === sourceKey &&
        task.format === formatType &&
        !task.missing &&
        (task.status === "queued" ||
          task.status === "downloading" ||
          task.status === "merging")
    );
    if (duplicate) {
      return { ok: true, task: { ...duplicate } };
    }

    const task: ManagedTask = {
      id: crypto.randomUUID(),
      sourceKey,
      url,
      title:
        typeof input.title === "string" && input.title.trim()
          ? input.title.trim()
          : url,
      thumbnail:
        typeof input.thumbnail === "string" && input.thumbnail.trim()
          ? input.thumbnail.trim()
          : null,
      format: formatType,
      formatLabel:
        typeof input.formatLabel === "string" && input.formatLabel.trim()
          ? input.formatLabel.trim()
          : formatType,
      status: "queued",
      progress: 0,
      speed: "",
      eta: "",
      platformLabel: input.platformLabel ?? null,
      createdAt: Date.now(),
    };

    const config: InternalJobConfig = {
      cookie: normalizeCookieSource(input.browserCookie),
      network: normalizeNetworkSettings(input.network),
      downloadSettings,
      direct: readDirectTarget(input.direct),
      clipRange: input.clipRange ?? null,
      subtitle: input.subtitle ?? null,
    };

    this.tasks.unshift(task);
    this.configs.set(task.id, config);
    this.pruneOldTasks();
    this.emit({ type: "upsert", task: { ...task } });
    this.pump();

    return { ok: true, task: { ...task } };
  }

  cancel(taskId: string): boolean {
    const task = this.tasks.find((item) => item.id === taskId);
    if (!task) return false;

    if (task.status === "queued") {
      this.updateTask(taskId, { status: "canceled", speed: "", eta: "" });
      return true;
    }

    const handle = this.running.get(taskId);
    if (handle) {
      handle.canceled = true;
      handle.abortController.abort();
      terminateProcess(handle.child);
      terminateProcess(handle.mediaChild);
      this.running.delete(taskId);
      this.updateTask(taskId, { status: "canceled", speed: "", eta: "" });
      this.pump();
      return true;
    }

    return false;
  }

  retry(taskId: string): ManagedTask | null {
    const task = this.tasks.find((item) => item.id === taskId);
    const config = this.configs.get(taskId);
    if (!task || !config) return null;
    if (
      task.status === "queued" ||
      task.status === "downloading" ||
      task.status === "merging"
    ) {
      return { ...task };
    }

    this.updateTask(taskId, {
      status: "queued",
      progress: 0,
      speed: "",
      eta: "",
      error: undefined,
      errorLog: undefined,
      missing: false,
    });
    this.pump();
    return this.tasks.find((item) => item.id === taskId) ?? null;
  }

  remove(taskId: string): boolean {
    const idx = this.tasks.findIndex((item) => item.id === taskId);
    if (idx < 0) return false;

    const handle = this.running.get(taskId);
    if (handle) {
      handle.canceled = true;
      handle.abortController.abort();
      terminateProcess(handle.child);
      terminateProcess(handle.mediaChild);
      this.running.delete(taskId);
    }

    this.tasks.splice(idx, 1);
    this.configs.delete(taskId);
    this.emit({ type: "remove", taskId });
    this.pump();
    return true;
  }

  clearHistory(): ManagedTask[] {
    const kept: ManagedTask[] = [];
    for (const task of this.tasks) {
      if (
        task.status === "queued" ||
        task.status === "downloading" ||
        task.status === "merging"
      ) {
        kept.push(task);
      } else {
        this.configs.delete(task.id);
      }
    }
    this.tasks = kept;
    this.emit({ type: "clear", tasks: this.listTasks() });
    return this.listTasks();
  }

  /** 按 FIFO 顺序启动排队中的任务，严格不超过 maxConcurrency */
  private pump() {
    while (this.running.size < this.maxConcurrency) {
      // 最早入队的 queued 任务在数组末尾
      let nextTask: ManagedTask | undefined;
      for (let i = this.tasks.length - 1; i >= 0; i -= 1) {
        if (this.tasks[i].status === "queued") {
          nextTask = this.tasks[i];
          break;
        }
      }
      if (!nextTask) break;

      const config = this.configs.get(nextTask.id);
      if (!config) {
        this.updateTask(nextTask.id, {
          status: "error",
          error: "缺少任务配置，请重新提交",
        });
        continue;
      }

      const handle: RunningHandle = {
        child: null,
        mediaChild: null,
        abortController: new AbortController(),
        canceled: false,
      };
      this.running.set(nextTask.id, handle);
      this.updateTask(nextTask.id, { status: "downloading", progress: 0 });
      void this.executeTask(nextTask, config, handle);
    }
  }

  private async executeTask(
    task: ManagedTask,
    config: InternalJobConfig,
    handle: RunningHandle
  ) {
    let stagingDirToClean: string | null = null;

    const runFfmpeg = (ffmpegArgs: string[]): Promise<boolean> =>
      new Promise<boolean>((resolve) => {
        if (handle.canceled) {
          resolve(false);
          return;
        }
        const ffmpegProcess = spawn("ffmpeg", ffmpegArgs, {
          env: TOOL_ENV,
          stdio: "ignore",
          windowsHide: true,
        });
        handle.mediaChild = ffmpegProcess;
        ffmpegProcess.on("error", () => {
          handle.mediaChild = null;
          resolve(false);
        });
        ffmpegProcess.on("close", (exitCode) => {
          handle.mediaChild = null;
          resolve(exitCode === 0);
        });
      });

    try {
      // 1. 解析器直链通道（如汽水音乐）
      if (config.direct) {
        const filePath = await this.runDirectDownload(
          task,
          config,
          handle,
          runFfmpeg
        );
        if (!handle.canceled) {
          this.updateTask(task.id, {
            status: "done",
            progress: 100,
            speed: "",
            eta: "",
            filePath,
          });
        }
        return;
      }

      // 2. yt-dlp 通道
      const formatArgs = resolveFormatArgs(task.format);
      if (!formatArgs) {
        throw new Error("不支持的画质或音质选项");
      }

      const prepared = await prepareDownloadCommand({
        url: task.url,
        formatType: task.format,
        formatArgs,
        cookie: config.cookie,
        network: config.network,
        downloadSettings: config.downloadSettings,
        platformLabel: task.platformLabel,
        clipRange: config.clipRange,
        subtitle: config.subtitle,
      });

      if (handle.canceled) return;

      await mkdir(prepared.outputDir, { recursive: true });
      if (task.format === "mp3") {
        await mkdir(prepared.stagingDir, { recursive: true });
        stagingDirToClean = prepared.stagingDir;
      }

      const { finalPath, stderrBuffer, exitCode, spawnError } =
        await this.runYtDlp(task.id, prepared.args, handle);

      if (handle.canceled) return;

      if (spawnError) {
        const msg =
          spawnError.code === "ENOENT"
            ? `未找到 yt-dlp，请先执行 ${installCommandForPlatform()}`
            : spawnError.message;
        this.updateTask(task.id, {
          status: "error",
          speed: "",
          eta: "",
          error: msg,
          errorLog: stderrBuffer.slice(-1500) || undefined,
        });
        return;
      }

      if (exitCode !== 0) {
        const detail = lastMeaningfulLine(stderrBuffer).replace(
          /^ERROR:\s*/i,
          ""
        );
        const friendly =
          platformErrorHint(
            detail,
            prepared.platformId,
            Boolean(config.cookie)
          ) ||
          detail ||
          `yt-dlp 退出码 ${exitCode ?? "未知"}`;
        this.updateTask(task.id, {
          status: "error",
          speed: "",
          eta: "",
          error: friendly,
          errorLog: stderrBuffer.slice(-1500) || undefined,
        });
        return;
      }

      if (!finalPath) {
        this.updateTask(task.id, {
          status: "error",
          speed: "",
          eta: "",
          error: "下载结束但未能确认输出文件路径，请重试",
          errorLog: stderrBuffer.slice(-1500) || undefined,
        });
        return;
      }

      const finalized = await this.finalizeOutput(
        finalPath,
        prepared.outputDir,
        prepared.stagingDir
      );
      if (!finalized.ok) {
        this.updateTask(task.id, {
          status: "error",
          speed: "",
          eta: "",
          error: finalized.message,
        });
        return;
      }

      let outputPath = finalized.path;
      if (!isAudioFormatType(task.format)) {
        outputPath = await this.ensurePlayableVideo(
          task.id,
          outputPath,
          config.downloadSettings.transcodeMode,
          handle,
          runFfmpeg
        );
      }

      if (!handle.canceled) {
        this.updateTask(task.id, {
          status: "done",
          progress: 100,
          speed: "",
          eta: "",
          filePath: outputPath,
        });
      }
    } catch (error) {
      if (!handle.canceled) {
        this.updateTask(task.id, {
          status: "error",
          speed: "",
          eta: "",
          error: errorMessage(error, "下载失败，请稍后重试"),
        });
      }
    } finally {
      if (stagingDirToClean) {
        await rmdir(stagingDirToClean).catch(() => {});
      }
      this.running.delete(task.id);
      this.pump();
    }
  }

  private runYtDlp(
    taskId: string,
    args: string[],
    handle: RunningHandle
  ): Promise<{
    finalPath: string | undefined;
    stderrBuffer: string;
    exitCode: number | null;
    spawnError?: NodeJS.ErrnoException;
  }> {
    return new Promise((resolve) => {
      const child = spawn("yt-dlp", args, {
        env: TOOL_ENV,
        windowsHide: true,
      });
      handle.child = child;
      child.stdin.end();

      let stdoutBuffer = "";
      let stderrBuffer = "";
      let mergedPath = "";
      let audioPath = "";
      let lastDestination = "";
      let lastProgressEmit = 0;

      const handleLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line || handle.canceled) return;

        const progressMatch = line.match(/\[download\]\s+([\d.]+)%/);
        if (progressMatch) {
          const now = Date.now();
          const progress = Math.min(100, Number.parseFloat(progressMatch[1]));
          if (now - lastProgressEmit >= 200 || progress >= 100) {
            lastProgressEmit = now;
            const speedMatch = line.match(/at\s+([\d.]+\s*[KMGTP]?i?B\/s)/i);
            const etaMatch = line.match(/ETA\s+(\d+(?::\d+){1,2})/);
            this.updateTask(taskId, {
              status: "downloading",
              progress,
              speed: speedMatch ? speedMatch[1].replace(/\s+/g, "") : "",
              eta: etaMatch ? etaMatch[1] : "",
            });
          }
          return;
        }

        if (line.includes("[Merger]") || line.includes("Merging formats into")) {
          const mergeMatch = line.match(/Merging formats into "(.+)"/);
          if (mergeMatch) mergedPath = mergeMatch[1];
          this.updateTask(taskId, {
            status: "merging",
            progress: 100,
            speed: "",
            eta: "",
          });
          return;
        }

        if (line.includes("[ExtractAudio]") || line.includes("[Metadata]") || line.includes("[EmbedThumbnail]")) {
          this.updateTask(taskId, {
            status: "merging",
            progress: 100,
            speed: "",
            eta: "",
          });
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
        handle.child = null;
        resolve({
          finalPath: undefined,
          stderrBuffer,
          exitCode: null,
          spawnError: error,
        });
      });

      child.on("close", (code) => {
        handle.child = null;
        if (stdoutBuffer.trim()) {
          handleLine(stdoutBuffer);
        }
        resolve({
          finalPath: mergedPath || audioPath || lastDestination || undefined,
          stderrBuffer,
          exitCode: code,
        });
      });
    });
  }

  private async runDirectDownload(
    task: ManagedTask,
    config: InternalJobConfig,
    handle: RunningHandle,
    runFfmpeg: (args: string[]) => Promise<boolean>
  ): Promise<string> {
    const target = config.direct as DirectDownload;
    const baseDir = resolveSafeDownloadDir(config.downloadSettings.downloadDir);
    const outputDir = resolveOrganizedDir({
      baseDir,
      organizeBy: config.downloadSettings.organizeBy,
      isAudio: true,
      platformLabel: task.platformLabel || "汽水音乐",
    });
    await mkdir(outputDir, { recursive: true });

    const response = await fetch(target.url, {
      headers: {
        "User-Agent": DIRECT_UA,
        Referer: "https://qishui.douyin.com/",
      },
      signal: handle.abortController.signal,
    });

    if (!response.ok || !response.body) {
      throw new Error(`音频直链返回 ${response.status}，请重新复制分享链接`);
    }

    const totalHeader = Number(response.headers.get("content-length") ?? 0);
    const total = Number.isFinite(totalHeader) ? totalHeader : 0;
    const destination = path.join(outputDir, target.filename);

    const fileHandle = await open(destination, "w");
    const reader = response.body.getReader();
    const startedAt = Date.now();
    let received = 0;
    let lastEmit = 0;

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;

        await fileHandle.write(value);
        received += value.byteLength;

        const now = Date.now();
        if (now - lastEmit >= 200) {
          lastEmit = now;
          const elapsed = Math.max(1, now - startedAt) / 1000;
          const speed = received / elapsed;
          this.updateTask(task.id, {
            status: "downloading",
            progress: total ? Math.min(100, (received / total) * 100) : 0,
            speed: `${(speed / 1024 / 1024).toFixed(2)}MiB/s`,
            eta:
              total && speed > 0 ? formatEta((total - received) / speed) : "",
          });
        }
      }
    } finally {
      await fileHandle.close().catch(() => {});
    }

    if (received <= 0) {
      throw new Error("音频直链返回空内容，请重试");
    }

    // 若开启音频元数据嵌入，快速无损写入标题/歌手（并可选保存歌词 .lrc）
    if (
      !handle.canceled &&
      config.downloadSettings.embedMetadata &&
      (target.title || target.artist)
    ) {
      this.updateTask(task.id, {
        status: "merging",
        progress: 100,
        speed: "",
        eta: "",
      });
      const parsed = path.parse(destination);
      const taggedTemp = path.join(
        parsed.dir,
        `${parsed.name}.tagged${parsed.ext}`
      );
      const metaArgs = ["-y", "-v", "error", "-i", destination, "-c", "copy"];
      if (target.title) metaArgs.push("-metadata", `title=${target.title}`);
      if (target.artist) metaArgs.push("-metadata", `artist=${target.artist}`);
      metaArgs.push(taggedTemp);

      const tagged = await runFfmpeg(metaArgs);
      if (tagged) {
        try {
          await unlink(destination);
          await rename(taggedTemp, destination);
        } catch {
          await rm(taggedTemp, { force: true }).catch(() => {});
        }
      } else {
        await rm(taggedTemp, { force: true }).catch(() => {});
      }

      if (target.lyrics && target.lyrics.trim()) {
        const lrcPath = path.join(parsed.dir, `${parsed.name}.lrc`);
        await writeFile(lrcPath, target.lyrics.trim(), "utf8").catch(() => {});
      }
    }

    return destination;
  }

  private async finalizeOutput(
    filePath: string,
    outputDir: string,
    stagingDir: string
  ): Promise<{ ok: true; path: string } | { ok: false; message: string }> {
    const parsed = path.parse(filePath);
    const ext = parsed.ext;
    let target = filePath;

    if (target.startsWith(stagingDir + path.sep)) {
      const destination = path.join(outputDir, path.relative(stagingDir, target));
      try {
        await rename(target, destination);
        target = destination;
      } catch {
        // 搬运失败时保留暂存路径继续校验
      }
    }

    if (ext && ext !== ext.toLowerCase()) {
      const targetParsed = path.parse(target);
      const lowered = path.join(
        targetParsed.dir,
        `${targetParsed.name}${ext.toLowerCase()}`
      );
      try {
        await rename(target, lowered);
        target = lowered;
      } catch {
        // 重命名失败时保留原路径
      }
    }

    const stats = await stat(target).catch(() => null);
    if (stats?.isFile()) {
      if (stats.size <= 0) {
        return { ok: false, message: "下载结束但生成的文件为空，请重试" };
      }
      return { ok: true, path: target };
    }

    const sibling = await findCaseInsensitiveSibling(
      path.dirname(target),
      parsed.name
    );
    if (sibling) {
      return { ok: true, path: sibling };
    }

    return {
      ok: false,
      message: "下载流程已结束，但未能在目标目录找到输出文件，请重试或更换档位",
    };
  }

  /**
   * 按用户配置的转码策略与操作系统决定视频后处理：
   * - original：零转码，直接返回
   * - remux-only：仅对 HEVC hev1 做秒级无损重封装为 hvc1，绝不重编码
   * - mac-compat：macOS 上按需重封装或 VideoToolbox 硬编；Windows/Linux 自动降级为 remux-only，避免吃满 CPU
   */
  private async ensurePlayableVideo(
    taskId: string,
    input: string,
    transcodeMode: TranscodeMode,
    handle: RunningHandle,
    runFfmpeg: (args: string[]) => Promise<boolean>
  ): Promise<string> {
    if (handle.canceled || transcodeMode === "original") return input;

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
    if (handle.canceled) return input;

    // 非 macOS 或仅无损重封装模式：仅处理 HEVC hev1->hvc1，不触发有损重编码
    const allowReencode =
      transcodeMode === "mac-compat" && process.platform === "darwin";
    if (codec !== "hevc" && !allowReencode) {
      return input;
    }

    this.updateTask(taskId, {
      status: "merging",
      progress: 100,
      speed: "",
      eta: "",
    });

    const parsed = path.parse(input);
    const tempPath = path.join(parsed.dir, `${parsed.name}.compat.mp4`);

    let converted = false;
    if (codec === "hevc") {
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

    if (!converted && allowReencode && !handle.canceled) {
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

    if (!converted && allowReencode && !handle.canceled) {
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
  }
}

const globalForTaskManager = globalThis as {
  __lmfTaskManager?: TaskManager;
};

export const taskManager: TaskManager =
  globalForTaskManager.__lmfTaskManager ??
  (globalForTaskManager.__lmfTaskManager = new TaskManager());
