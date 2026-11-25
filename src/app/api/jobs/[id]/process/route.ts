import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getJob, updateJob } from "@/lib/turso";
import { runMergeJob } from "@/lib/merge-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// قفل في الذاكرة لتفادي تنفيذ متزامن لنفس المهمة
const processInFlight = new Set<string>();

/**
 * POST /api/jobs/{id}/process — تنفيذ الدمج كاملًا (blocking ~10-15 ثانية).
 * - إن كانت قيد المعالجة → 202
 * - نجاح → 200 + {status:"done", ...}
 * - فشل → 500 + {error}
 */
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[jobs/[id]/process] ensureSchema failed:", err);
  }
  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: "id مطلوب" }, { status: 400 });
  }

  const job = await getJob(id);
  if (!job) {
    return NextResponse.json({ error: "المهمة غير موجودة" }, { status: 404 });
  }
  if (job.status === "done") {
    return NextResponse.json({
      status: "done",
      videoUrl: job.video_url,
      downloadUrl: job.download_url,
      size: job.size,
      duration: job.duration,
      resolution: job.resolution,
      expiresAt: job.expires_at,
    });
  }
  if (job.status === "processing") {
    // إن كانت فعلاً قيد المعالجة في هذه العملية → 202
    if (processInFlight.has(id)) {
      return NextResponse.json({ status: "processing", progress: job.progress }, { status: 202 });
    }
    // ربما انقطعت — أعد التنفيذ
  }
  if (job.status === "failed") {
    // إن فشلت سابقًا بسبب خطأ مؤقت — أعد المحاولة
    await updateJob(id, { status: "queued", error: null, progress: 0 });
  }

  // نفّذ الدمج
  processInFlight.add(id);
  try {
    const result = await runMergeJob(id);
    if (result.ok) {
      const updated = await getJob(id);
      return NextResponse.json({
        status: "done",
        videoUrl: result.videoUrl,
        downloadUrl: result.downloadUrl,
        size: result.size,
        duration: result.duration,
        resolution: result.resolution,
        expiresAt: updated?.expires_at,
      });
    }
    // فشل
    return NextResponse.json(
      { status: "failed", error: result.error || "فشل غير معروف" },
      { status: 500 }
    );
  } finally {
    processInFlight.delete(id);
  }
}
