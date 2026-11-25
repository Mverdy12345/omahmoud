import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getJob, appendSourceChunk, getDb } from "@/lib/turso";
import { uuid } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CHUNK_BYTES = 4 * 1024 * 1024; // 4MB لكل جزء (حد Vercel ~4.5MB)

/**
 * POST /api/upload?job=<id>&seq=<n>&chunk=<k>
 * رفع أجزاء الملفات (ثنائي ≤ 4MB) لتخزينها في source_chunks.
 */
export async function POST(req: NextRequest) {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[upload] ensureSchema failed:", err);
  }
  const sp = req.nextUrl.searchParams;
  const jobId = sp.get("job");
  const seqStr = sp.get("seq");
  const chunkStr = sp.get("chunk");

  if (!jobId || seqStr === null || chunkStr === null) {
    return NextResponse.json(
      { error: "job, seq, chunk مطلوبة في query string" },
      { status: 400 }
    );
  }
  const seq = parseInt(seqStr, 10);
  const chunkIdx = parseInt(chunkStr, 10);
  if (isNaN(seq) || isNaN(chunkIdx)) {
    return NextResponse.json({ error: "seq و chunk يجب أن تكون أرقامًا" }, { status: 400 });
  }

  const job = await getJob(jobId);
  if (!job) {
    return NextResponse.json({ error: "المهمة غير موجودة" }, { status: 404 });
  }

  // اقرأ الجسم الثنائي
  const ab = await req.arrayBuffer();
  if (ab.byteLength === 0) {
    return NextResponse.json({ error: "الجسم فارغ" }, { status: 400 });
  }
  if (ab.byteLength > CHUNK_BYTES) {
    return NextResponse.json({ error: `الجزء يتجاوز الحد ${CHUNK_BYTES} بايت` }, { status: 413 });
  }

  // ابحث عن source_id من job+seq
  // نستخدم جدول sources: job_id + seq
  const db = getDb();
  const r = await db.execute({
    sql: "SELECT id FROM sources WHERE job_id = ? AND seq = ? LIMIT 1",
    args: [jobId, seq],
  });
  if (r.rows.length === 0) {
    // أنشئ source فارغ لهذا التسلسل
    const { insertSource } = await import("@/lib/turso");
    const src = await insertSource({
      job_id: jobId,
      kind: "file",
      name: `upload-${seq}`,
      seq,
    });
    await appendSourceChunk(jobId, src.id, chunkIdx, new Uint8Array(ab));
    return NextResponse.json({ ok: true, sourceId: src.id, chunk: chunkIdx, bytes: ab.byteLength });
  }
  const sourceId = String((r.rows[0] as Record<string, unknown>).id);
  await appendSourceChunk(jobId, sourceId, chunkIdx, new Uint8Array(ab));
  return NextResponse.json({ ok: true, sourceId, chunk: chunkIdx, bytes: ab.byteLength });
}

// لتفادي تحذيرات unused
export const _uuid = uuid;
