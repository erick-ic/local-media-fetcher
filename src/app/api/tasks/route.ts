import { NextResponse } from "next/server";
import { taskManager, type EnqueueJobInput } from "@/lib/task-manager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(
    {
      ok: true,
      tasks: taskManager.listTasks(),
      maxConcurrency: taskManager.getMaxConcurrency(),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as
    | { jobs?: unknown }
    | EnqueueJobInput
    | null;

  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { ok: false, message: "无效的请求参数" },
      { status: 400 }
    );
  }

  // 批量入队（最多 30 条，保护系统稳定性）
  if ("jobs" in body && Array.isArray(body.jobs)) {
    const rawJobs = body.jobs.slice(0, 30) as EnqueueJobInput[];
    if (rawJobs.length === 0) {
      return NextResponse.json(
        { ok: false, message: "请至少提供一个下载任务" },
        { status: 400 }
      );
    }

    const created = [];
    const errors: string[] = [];
    for (const item of rawJobs) {
      const res = taskManager.enqueue(item);
      if (res.ok) created.push(res.task);
      else errors.push(res.message);
    }

    if (created.length === 0) {
      return NextResponse.json(
        { ok: false, message: errors[0] || "未能创建下载任务" },
        { status: 400 }
      );
    }

    return NextResponse.json({
      ok: true,
      tasks: created,
      skipped: errors.length,
    });
  }

  const res = taskManager.enqueue(body as EnqueueJobInput);
  if (!res.ok) {
    return NextResponse.json(
      { ok: false, message: res.message },
      { status: 400 }
    );
  }

  return NextResponse.json({ ok: true, task: res.task });
}

export async function DELETE() {
  const tasks = taskManager.clearHistory();
  return NextResponse.json({ ok: true, tasks });
}
