import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { isInsideAllowedDownloadArea } from "@/lib/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MIME_MAP: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".opus": "audio/opus",
};

function nodeStreamToWeb(
  nodeStream: ReturnType<typeof createReadStream>,
  signal: AbortSignal
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const onAbort = () => {
        nodeStream.destroy();
        try {
          controller.close();
        } catch {
          // 已关闭
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });

      nodeStream.on("data", (chunk: string | Buffer) => {
        try {
          const buf =
            typeof chunk === "string" ? Buffer.from(chunk) : chunk;
          controller.enqueue(new Uint8Array(buf));
        } catch {
          nodeStream.destroy();
        }
      });
      nodeStream.on("end", () => {
        signal.removeEventListener("abort", onAbort);
        try {
          controller.close();
        } catch {
          // 已关闭
        }
      });
      nodeStream.on("error", (err) => {
        signal.removeEventListener("abort", onAbort);
        try {
          controller.error(err);
        } catch {
          // 已关闭
        }
      });
    },
    cancel() {
      nodeStream.destroy();
    },
  });
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const filePath = searchParams.get("path")?.trim() ?? "";
  const downloadDir = searchParams.get("downloadDir")?.trim() ?? "";

  if (!filePath || !isInsideAllowedDownloadArea(filePath, downloadDir)) {
    return NextResponse.json(
      { ok: false, message: "仅允许预览配置下载目录内的媒体文件" },
      { status: 403 }
    );
  }

  const ext = path.extname(filePath).toLowerCase();
  const mimeType = MIME_MAP[ext];
  if (!mimeType) {
    return NextResponse.json(
      { ok: false, message: "不支持预览该文件格式" },
      { status: 415 }
    );
  }

  const fileStats = await stat(filePath).catch(() => null);
  if (!fileStats?.isFile() || fileStats.size <= 0) {
    return NextResponse.json(
      { ok: false, message: "文件不存在或为空" },
      { status: 404 }
    );
  }

  const totalSize = fileStats.size;
  const rangeHeader = request.headers.get("range");

  if (rangeHeader) {
    const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
    if (!match) {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${totalSize}` },
      });
    }

    const start = match[1] ? Number.parseInt(match[1], 10) : 0;
    const end = match[2]
      ? Math.min(Number.parseInt(match[2], 10), totalSize - 1)
      : totalSize - 1;

    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start > end ||
      start >= totalSize
    ) {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${totalSize}` },
      });
    }

    const chunkSize = end - start + 1;
    const stream = nodeStreamToWeb(
      createReadStream(filePath, { start, end }),
      request.signal
    );

    return new Response(stream, {
      status: 206,
      headers: {
        "Content-Type": mimeType,
        "Content-Range": `bytes ${start}-${end}/${totalSize}`,
        "Accept-Ranges": "bytes",
        "Content-Length": String(chunkSize),
        "Cache-Control": "no-store",
      },
    });
  }

  const stream = nodeStreamToWeb(createReadStream(filePath), request.signal);
  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": mimeType,
      "Accept-Ranges": "bytes",
      "Content-Length": String(totalSize),
      "Cache-Control": "no-store",
    },
  });
}
