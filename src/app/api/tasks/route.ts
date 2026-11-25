import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, listRecentTasks, taskStats } from "@/lib/turso";
import { safeJsonParse } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/tasks — قائمة أحدث المهام + إحصائيات (للواجهة).
 * ?limit=20 ?type=image|video|merge ?status=completed|failed|processing
 */
export async function GET(req: NextRequest) {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[tasks] ensureSchema failed:", err);
  }
  const sp = req.nextUrl.searchParams;
  const limit = Math.min(50, Math.max(1, parseInt(sp.get("limit") || "20", 10) || 20));
  const type = sp.get("type") || undefined;
  const status = sp.get("status") || undefined;

  const [tasks, stats] = await Promise.all([
    listRecentTasks(limit, { type: type || undefined, status: status || undefined }),
    taskStats(),
  ]);

  // أعد المهام بصيغة آمنة للواجهة (دون تسريب معطيات حساسة)
  const safe = tasks.map((t) => ({
    id: t.id,
    provider: t.provider,
    provider_task_id: t.provider_task_id,
    model: t.model,
    type: t.type,
    prompt: t.prompt,
    status: t.status,
    progress: t.progress,
    result_urls_json: t.result_urls_json,
    error_message: t.error_message,
    attempts_json: t.attempts_json,
    created_at: t.created_at,
    completed_at: t.completed_at,
  }));

  return NextResponse.json(
    { tasks: safe, stats },
    { headers: { "Cache-Control": "no-store" } }
  );
}

// استيراد صامت لتفادي تحذير
export const _safeJsonParse = safeJsonParse;
