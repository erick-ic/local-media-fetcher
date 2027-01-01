import { NextResponse } from "next/server";
import { taskManager } from "@/lib/task-manager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: { id: string } }
) {
  const taskId = context.params.id;
  const body = (await request.json().catch(() => null)) as {
    action?: unknown;
  } | null;

  if (body?.action === "cancel") {
    const ok = taskManager.cancel(taskId);
    return NextResponse.json({ ok });
  }

  if (body?.action === "retry") {
    const task = taskManager.retry(taskId);
    if (!task) {
      return NextResponse.json(
        { ok: false, message: "任务不存在或无法重试（请重新解析链接）" },
        { status: 404 }
      );
    }
    return NextResponse.json({ ok: true, task });
  }

  return NextResponse.json(
    { ok: false, message: "不支持的操作类型" },
    { status: 400 }
  );
}

export async function DELETE(
  _request: Request,
  context: { params: { id: string } }
) {
  const ok = taskManager.remove(context.params.id);
  return NextResponse.json({ ok });
}
