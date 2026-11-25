import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getJob, deleteJob } from "@/lib/turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/jobs/{id} — الحالة + التقدم + الرابط عند الاكتمال */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[jobs/[id]] ensureSchema failed:", err);
  }
  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: "id مطلوب" }, { status: 400 });
  }
  const job = await getJob(id);
  if (!job) {
    return NextResponse.json({ error: "المهمة غير موجودة" }, { status: 404 });
  }
  // إن كان فيه error بدون status → عاملها failed
  if (job.error && job.status !== "done") {
    return NextResponse.json({
      status: "failed",
      progress: 0,
      error: job.error,
    });
  }
  return NextResponse.json({
    jobId: job.id,
    status: job.status,
    progress: job.progress,
    videoUrl: job.video_url,
    downloadUrl: job.download_url,
    size: job.size,
    duration: job.duration,
    resolution: job.resolution,
    error: job.error,
    expiresAt: job.expires_at,
  });
}

/** DELETE /api/jobs/{id} — حذف فوري شامل */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[jobs/[id]] ensureSchema failed:", err);
  }
  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: "id مطلوب" }, { status: 400 });
  }
  const existing = await getJob(id);
  if (!existing) {
    return NextResponse.json({ error: "المهمة غير موجودة" }, { status: 404 });
  }
  await deleteJob(id);
  return new NextResponse(null, { status: 204 });
}
