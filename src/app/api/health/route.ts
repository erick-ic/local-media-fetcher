import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { NextResponse } from "next/server";
import {
  DOWNLOADS_DIR,
  HOME_DIR,
  TOOL_ENV,
  installCommandForPlatform,
} from "@/lib/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);

let cachedVideoToolbox: boolean | null = null;

async function readVersion(
  command: string,
  args: string[]
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(command, args, {
      timeout: 8000,
      env: TOOL_ENV,
      windowsHide: true,
    });
    const firstLine = stdout.trim().split("\n")[0]?.trim();
    return firstLine || null;
  } catch {
    return null;
  }
}

async function detectVideoToolbox(): Promise<boolean> {
  if (process.platform !== "darwin") return false;
  if (cachedVideoToolbox !== null) return cachedVideoToolbox;
  try {
    const { stdout } = await execFileAsync(
      "ffmpeg",
      ["-hide_banner", "-encoders"],
      { timeout: 6000, env: TOOL_ENV, windowsHide: true }
    );
    cachedVideoToolbox = stdout.includes("h264_videotoolbox");
  } catch {
    cachedVideoToolbox = false;
  }
  return cachedVideoToolbox;
}

export async function GET() {
  const [ytdlpVersion, ffmpegVersion, videotoolbox] = await Promise.all([
    readVersion("yt-dlp", ["--version"]),
    readVersion("ffmpeg", ["-version"]),
    detectVideoToolbox(),
  ]);

  const ytdlp = Boolean(ytdlpVersion);
  const ffmpeg = Boolean(ffmpegVersion);

  return NextResponse.json(
    {
      ok: ytdlp && ffmpeg,
      ytdlp,
      ffmpeg,
      ytdlpVersion,
      ffmpegVersion,
      videotoolbox,
      downloadsDir: DOWNLOADS_DIR,
      homeDir: HOME_DIR,
      platform: process.platform,
      installCommand: installCommandForPlatform(),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
