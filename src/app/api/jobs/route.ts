import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, insertJob, listSources, insertSource, getJob } from "@/lib/turso";
import { shortId, addHours, isPublicUrl } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_SOURCES = Number(process.env.MAX_SOURCES || 10);
const SOURCE_MAX_MB = Number(process.env.SOURCE_MAX_MB || 200);

/**
 * POST /api/jobs — إنشاء مهمة دمج.
 * يقبل {"videos":["url1","url2"]} أو {"sources":[{kind:"url"|"file",...}]}.
 */
export async function POST(req: NextRequest) {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[jobs] ensureSchema failed:", err);
  }

  let body: { videos?: string[]; sources?: Array<{ kind?: string; url?: string; name?: string; size?: number; mime?: string }> };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "JSON غير صالح" }, { status: 400 });
  }

  // اجمع المصادر
  const sourcesInput: Array<{ kind: string; url?: string; name?: string; size?: number; mime?: string }> = [];
  if (Array.isArray(body.videos)) {
    for (const v of body.videos) {
      if (typeof v === "string") sourcesInput.push({ kind: "url", url: v });
    }
  }
  if (Array.isArray(body.sources)) {
    for (const s of body.sources) {
      if (s && typeof s === "object") {
        sourcesInput.push({
          kind: s.kind || "url",
          url: s.url,
          name: s.name,
          size: s.size,
          mime: s.mime,
        });
      }
    }
  }

  // التحقق
  if (sourcesInput.length < 2) {
    return NextResponse.json(
      { error: "الدمج يحتاج مقطعين على الأقل" },
      { status: 400 }
    );
  }
  if (sourcesInput.length > MAX_SOURCES) {
    return NextResponse.json(
      { error: `أقصى عدد مقاطع للدمج هو ${MAX_SOURCES}` },
      { status: 400 }
    );
  }
  // كل المصادر URL يجب أن تكون http/https عامة
  for (let i = 0; i < sourcesInput.length; i++) {
    const s = sourcesInput[i];
    if (s.kind === "url") {
      if (!s.url || !isPublicUrl(s.url)) {
        return NextResponse.json(
          { error: `المصدر ${i + 1}: يجب أن يكون رابط http/https مباشر` },
          { status: 400 }
        );
      }
    }
    if (s.size && s.size > SOURCE_MAX_MB * 1024 * 1024) {
      return NextResponse.json(
        { error: `المصدر ${i + 1}: يتجاوز الحد الأقصى ${SOURCE_MAX_MB}MB` },
        { status: 413 }
      );
    }
  }

  const jobId = shortId(12);
  const expiresAt = addHours(new Date(), 24).toISOString();
  const sourcesJson = JSON.stringify(sourcesInput.map((s, i) => ({ seq: i, ...s })));

  try {
    await insertJob({
      id: jobId,
      status: "queued",
      progress: 0,
      sources_json: sourcesJson,
      expires_at: expiresAt,
    });
    // أدخل المصادر في جدول sources
    for (let i = 0; i < sourcesInput.length; i++) {
      const s = sourcesInput[i];
      await insertSource({
        job_id: jobId,
        kind: s.kind,
        url: s.url ?? null,
        name: s.name ?? null,
        size: s.size ?? null,
        mime: s.mime ?? null,
        seq: i,
      });
    }
  } catch (err) {
    console.error("[jobs] insert failed:", err);
    return NextResponse.json({ error: "فشل إنشاء المهمة" }, { status: 500 });
  }

  const base = (process.env.MERGER_API_BASE || "").replace(/\/$/, "");
  return NextResponse.json(
    {
      jobId,
      status: "queued",
      statusUrl: `${base}/api/jobs/${jobId}`,
      processUrl: `${base}/api/jobs/${jobId}/process`,
      expiresAt,
    },
    { status: 201 }
  );
}

/** GET /api/jobs — قائمة بسيطة (للأداة list_media فقط) */
export async function GET() {
  try {
    await ensureSchema();
  } catch {
    // ignore
  }
  // غير مطلوب للعميل — نرد 405
  return NextResponse.json({ error: "Method not allowed" }, { status: 405 });
}

// لتفادي تحذيرات unused
export const _listSources = listSources;
export const _getJob = getJob;
