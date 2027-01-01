import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { NextResponse } from "next/server";
import {
  TOOL_ENV,
  errorMessage,
  isInsideAllowedDownloadArea,
  resolveSafeDownloadDir,
} from "@/lib/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    filePath?: unknown;
    downloadDir?: unknown;
  } | null;

  const rawPath = typeof body?.filePath === "string" ? body.filePath.trim() : "";
  const customDownloadDir =
    typeof body?.downloadDir === "string" ? body.downloadDir.trim() : "";
  const targetDownloadsDir = resolveSafeDownloadDir(customDownloadDir);

  if (rawPath && !isInsideAllowedDownloadArea(rawPath, customDownloadDir)) {
    return NextResponse.json(
      { ok: false, message: "仅允许打开配置下载目录内的文件" },
      { status: 400 }
    );
  }

  if (rawPath) {
    let exists = false;
    try {
      exists = statSync(rawPath).isFile();
    } catch {
      exists = false;
    }
    if (!exists) {
      return NextResponse.json(
        { ok: false, missing: true, message: "文件已被删除或移动" },
        { status: 404 }
      );
    }
  }

  try {
    if (process.platform === "win32") {
      // Windows 下 explorer.exe 即使正常打开也常返回退出码 1，仅对真正的启动失败报错
      const args = rawPath ? [`/select,${rawPath}`] : [targetDownloadsDir];
      try {
        await execFileAsync("explorer.exe", args, {
          env: TOOL_ENV,
          windowsHide: true,
        });
      } catch (err) {
        const exitCode = (err as { code?: unknown }).code;
        if (exitCode !== 1) throw err;
      }
    } else if (process.platform === "darwin") {
      if (rawPath) {
        // open -R 在 Finder 中高亮定位具体文件
        await execFileAsync("open", ["-R", rawPath], { env: TOOL_ENV });
      } else {
        await execFileAsync("open", [targetDownloadsDir], { env: TOOL_ENV });
      }
    } else {
      const targetDir = rawPath ? path.dirname(rawPath) : targetDownloadsDir;
      await execFileAsync("xdg-open", [targetDir], { env: TOOL_ENV });
    }
  } catch (error) {
    return NextResponse.json(
      { ok: false, message: errorMessage(error, "打开文件管理器失败") },
      { status: 500 }
    );
  }

  return NextResponse.json({ ok: true });
}
