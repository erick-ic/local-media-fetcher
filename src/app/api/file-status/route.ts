import { statSync } from "node:fs";
import { NextResponse } from "next/server";
import { isInsideAllowedDownloadArea } from "@/lib/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    paths?: unknown;
    downloadDir?: unknown;
  } | null;

  const customDownloadDir =
    typeof body?.downloadDir === "string" ? body.downloadDir.trim() : "";

  const paths = Array.isArray(body?.paths)
    ? body.paths
        .filter(
          (item): item is string =>
            typeof item === "string" &&
            isInsideAllowedDownloadArea(item, customDownloadDir)
        )
        .slice(0, 100)
    : [];

  const missing = paths.filter((filePath) => {
    try {
      return !statSync(filePath).isFile();
    } catch {
      return true;
    }
  });

  return NextResponse.json({ ok: true, missing });
}
