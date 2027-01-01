import { NextResponse } from "next/server";
import { getPreviewStream } from "@/lib/preview-registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const token = searchParams.get("token")?.trim() ?? "";
  const entry = getPreviewStream(token);

  if (!entry) {
    return NextResponse.json(
      { ok: false, message: "预览链接已过期，请重新解析" },
      { status: 404 }
    );
  }

  const upstreamHeaders: Record<string, string> = { ...entry.headers };
  const range = request.headers.get("range");
  if (range) {
    upstreamHeaders.Range = range;
  }

  try {
    const upstream = await fetch(entry.url, {
      headers: upstreamHeaders,
      redirect: "follow",
      signal: request.signal,
    });

    if (!upstream.ok && upstream.status !== 206) {
      return NextResponse.json(
        { ok: false, message: `远端流返回 ${upstream.status}` },
        { status: 502 }
      );
    }

    const responseHeaders = new Headers();
    responseHeaders.set(
      "Content-Type",
      upstream.headers.get("content-type") || entry.mimeType
    );
    responseHeaders.set("Accept-Ranges", "bytes");
    responseHeaders.set("Cache-Control", "no-store");

    const contentLength = upstream.headers.get("content-length");
    if (contentLength) responseHeaders.set("Content-Length", contentLength);

    const contentRange = upstream.headers.get("content-range");
    if (contentRange) responseHeaders.set("Content-Range", contentRange);

    return new Response(upstream.body, {
      status: upstream.status === 206 ? 206 : 200,
      headers: responseHeaders,
    });
  } catch {
    return NextResponse.json(
      { ok: false, message: "预览流读取失败或已中断" },
      { status: 502 }
    );
  }
}
