import { NextRequest, NextResponse } from "next/server";
import {
  createRenderJob,
  getRenderJob,
  listRenderJobs,
  renderJobStats,
} from "@/lib/render-jobs";
import { dispatchRenderJob } from "@/lib/render-queue";
import { DEFAULT_STYLE_ID, isValidStyle } from "@/lib/styles";
import { generateScriptFromTopic } from "@/lib/llm";
import {
  MAX_SCRIPT_LENGTH,
  MAX_TOPIC_LENGTH,
  buildScriptGuidance,
} from "@/lib/script-format";
import { timingSafeEqualString } from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * API لوحة التحكم لمهام الرندر.
 *
 * GET  /api/render?limit=10      — قائمة المهام + إحصائيات
 * GET  /api/render?id=<task_id>  — مهمة واحدة
 * POST /api/render               — إنشاء مهمة + إطلاق الوركفلو
 *
 * حماية اختيارية: إن ضُبط RENDER_DASHBOARD_PASSWORD فإن كل الطلبات تتطلب
 * رأس x-dashboard-password المطابق (مقارنة زمنية ثابتة).
 */

function checkDashboardPassword(req: NextRequest): NextResponse | null {
  const secret = process.env.RENDER_DASHBOARD_PASSWORD?.trim();
  if (!secret) return null; // الحماية غير مفعلة
  const provided = req.headers.get("x-dashboard-password") || "";
  if (provided && timingSafeEqualString(provided, secret)) return null;
  return NextResponse.json(
    { error: "كلمة مرور الداشبورد مطلوبة (رأس x-dashboard-password)" },
    { status: 401, headers: { "Cache-Control": "no-store" } }
  );
}

export async function GET(req: NextRequest) {
  const denied = checkDashboardPassword(req);
  if (denied) return denied;

  try {
    const url = new URL(req.url);
    const id = url.searchParams.get("id");
    if (id) {
      const row = await getRenderJob(id);
      if (!row) {
        return NextResponse.json({ error: "المهمة غير موجودة" }, { status: 404 });
      }
      return NextResponse.json({ job: row }, { headers: { "Cache-Control": "no-store" } });
    }
    const limit = Number(url.searchParams.get("limit") || "20");
    const [jobs, stats] = await Promise.all([listRenderJobs(limit), renderJobStats()]);
    return NextResponse.json(
      { jobs, stats },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[render api] GET failed:", err);
    return NextResponse.json({ error: `خطأ: ${msg}` }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const denied = checkDashboardPassword(req);
  if (denied) return denied;

  let body: { topic?: unknown; script?: unknown; style?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "JSON غير صالح" }, { status: 400 });
  }

  const topic =
    typeof body.topic === "string" ? body.topic.trim().slice(0, MAX_TOPIC_LENGTH) : "";
  const scriptRaw =
    typeof body.script === "string" ? body.script.trim().slice(0, MAX_SCRIPT_LENGTH) : "";
  const style = typeof body.style === "string" ? body.style.trim() : "";

  if (!topic && !scriptRaw) {
    return NextResponse.json(
      { error: "أدخل موضوع الفيديو أو السكريبت الجاهز" },
      { status: 400 }
    );
  }
  if (style && !isValidStyle(style)) {
    return NextResponse.json({ error: `ستايل غير مدعوم: ${style}` }, { status: 400 });
  }

  // من الداشبورد لا يوجد وكيل LLM — التوليد هنا يتطلب مفتاح LLM مُهيأ
  let script = scriptRaw;
  if (!script) {
    const generated = await generateScriptFromTopic(topic);
    if (!generated) {
      return NextResponse.json(
        {
          error:
            "السكريبت مطلوب: أضف السكريبت يدويًا، أو أعد LLM_API_KEY في Vercel ليتولد من الموضوع تلقائيًا.",
          guidance: buildScriptGuidance(topic),
        },
        { status: 422 }
      );
    }
    script = generated;
  }

  const jobId = crypto.randomUUID();
  try {
    await createRenderJob({
      id: jobId,
      topic,
      script,
      style: style || DEFAULT_STYLE_ID,
      voice: "ar-EG-ShakirNeural",
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `تعذر تسجيل المهمة: ${msg}` }, { status: 500 });
  }

  const dispatch = await dispatchRenderJob(jobId);
  const status = dispatch.ok ? 201 : 202; // 202: مسجلة لكن الوركفلو لم يُطلق (إعداد ناقص)
  return NextResponse.json(
    {
      job_id: jobId,
      dispatched: dispatch.ok,
      dispatch_error: dispatch.error ?? null,
      script_length: script.length,
    },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}
