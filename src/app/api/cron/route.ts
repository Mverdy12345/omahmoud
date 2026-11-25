import { NextResponse } from "next/server";
import { ensureSchema, cleanupExpiredJobs } from "@/lib/turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/cron — حذف المهام المنتهية (تُجدول يوميًا في vercel.json).
 * يمكن استدعاؤه يدويًا أيضًا.
 */
export async function GET() {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[cron] ensureSchema failed:", err);
    return NextResponse.json({ ok: false, error: "schema init failed" }, { status: 500 });
  }
  const count = await cleanupExpiredJobs();
  return NextResponse.json({ ok: true, deleted: count });
}

export const POST = GET;
