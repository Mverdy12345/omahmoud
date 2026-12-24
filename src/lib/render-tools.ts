/**
 * أدوات MCP المحلية لخط إنتاج الرندر (بدون أي endpoint خارجي).
 *
 * الأدوات (المرحلة الأولى):
 *   make_video   — الخط الكامل: موضوع/سكريبت ← صوت مصري ← كابشن متزامن ← MP4 عمودي 1080×1920
 *   get_task     — متابعة حالة مهمة (المرحلة الحالية + التقدم + الروابط)
 *   list_media   — الملفات الجاهزة بأحدثها أولًا
 *   list_styles  — الستايلات المدعومة
 *
 * أدوات المراحل المنفصلة (generate_script/generate_voice/generate_captions/render_video)
 * خطة للمرحلة الثانية — مساحة الأسماء محفوظة.
 */

import {
  createRenderJob,
  getRenderJob,
  listRenderJobs,
  type RenderJobRow,
} from "./render-jobs";
import { dispatchRenderJob } from "./render-queue";
import { RENDER_STYLES, DEFAULT_STYLE_ID, isValidStyle } from "./styles";
import {
  parseScript,
  buildScriptGuidance,
  SCRIPT_TEMPLATE,
  MAX_SCRIPT_LENGTH,
  MAX_TOPIC_LENGTH,
} from "./script-format";
import { generateScriptFromTopic, llmConfigured } from "./llm";
import { truncate } from "./utils";

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolResult {
  text: string;
  isError: boolean;
}

const DEFAULT_VOICE = "ar-EG-ShakirNeural"; // رجالي مصري (edge-tts)

export const RENDER_TOOLS: ToolDef[] = [
  {
    name: "make_video",
    title: "إنتاج فيديو شورت كامل",
    description:
      "الخط الكامل: موضوع/سكريبت ← تعليق صوتي مصري رجالي (edge-tts) ← كابشن متزامن كلمة-كلمة (faster-whisper) ← رندر عمودي 1080×1920 بـRemotion ← MP4 على رابط تحميل. " +
      "الأفضل: اكتب السكريبت بنفسك بالصيغة (HOOK:/BODY:-/CTA:) ومرّره في script. إن مرّرت topic فقط سيحاول الخادم توليد السكريبت بمفتاح LLM إن كان مُهيأً، وإلا سيُعاد إليك قالب لتعبئته ثم تعيد النداء. " +
      "الرندر يبدأ على GitHub Actions ويستغرق ~8-15 دقيقة: الأداة تعيد task_id فورًا — تابع بـget_task كل ~15 ثانية حتى status=done (اعرض رابط MP4 للمستخدم) أو failed (اشرح السبب).",
    inputSchema: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          maxLength: MAX_TOPIC_LENGTH,
          description: "موضوع الفيديو (مطلوب إن لم يُرسل script)",
        },
        script: {
          type: "string",
          maxLength: MAX_SCRIPT_LENGTH,
          description:
            "السكريبت النهائي بصيغة: HOOK: <افتتاحية> ثم BODY: ثم - نقاط، ثم CTA: <ختام> — اكتبه بالعربية المصرية الدارجة (80-150 كلمة)",
        },
        style: {
          type: "string",
          enum: RENDER_STYLES.map((s) => s.id),
          description: `ستايل الرندر (افتراضي ${DEFAULT_STYLE_ID}) — استخدم list_styles للتفاصيل`,
        },
        voice: {
          type: "string",
          description: `صوت edge-tts (افتراضي ${DEFAULT_VOICE} — رجالي مصري)`,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_task",
    title: "متابعة حالة مهمة رندر",
    description:
      "حالة مهمة رندر بالكامل: الحالة والمرحلة الحالية (queue/voice/captions/render/upload...) ونسبة التقدم والروابط عند الاكتمال. استدعها دوريًا كل ~15 ثانية بعد make_video حتى done أو failed.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "معرف المهمة المُعاد من make_video" },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "list_media",
    title: "قائمة الملفات الناتجة",
    description: "أحدث الفيديوهات الجاهزة (MP4 عمودي 1080×1920 + SRT) مع روابط التحميل المباشرة.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", maximum: 50, minimum: 1, description: "أقصى عدد (افتراضي 10)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_styles",
    title: "الستايلات المتاحة",
    description: "قائمة ستايلات الرندر المدعومة بأسمائها ووصفها بالعربية — مرّر المُعرّف في make_video.style.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

/** نص حالة مهمة مفصّل — مشترك بين get_task وlist_media */
function formatJob(row: RenderJobRow, verbose: boolean): string {
  const statusAr: Record<string, string> = {
    queued: "في الانتظار (لم يبدأ الرندر بعد)",
    running: "قيد التنفيذ",
    done: "اكتمل — الفيديو جاهز",
    failed: "فشل",
  };
  const stageAr: Record<string, string> = {
    queued: "في الطابور",
    script: "تجهيز السكريبت",
    voice: "توليد الصوت (edge-tts)",
    cut: "تشذيب الصمت (auto-editor)",
    captions: "التفريغ والتوقيتات (faster-whisper)",
    timeline: "حساب الخط الزمني",
    render: "رندر الفيديو (Remotion)",
    upload: "رفع الملفات (GitHub Releases)",
    done: "منتهية",
  };
  const lines: string[] = [
    `task_id: ${row.id}`,
    `الحالة: ${statusAr[row.status] || row.status}`,
    `المرحلة: ${stageAr[row.stage] || row.stage} — ${row.progress}%`,
  ];
  if (row.topic) lines.push(`الموضوع: ${truncate(row.topic, 120)}`);
  if (row.style) lines.push(`الستايل: ${row.style}`);
  if (row.status === "done") {
    lines.push(`رابط MP4: ${row.video_url}`);
    if (row.srt_url) lines.push(`رابط SRT: ${row.srt_url}`);
    if (row.duration) lines.push(`المدة: ${Math.round(row.duration)} ثانية`);
    if (row.size) lines.push(`الحجم: ${(row.size / 1024 / 1024).toFixed(1)} MB`);
    if (row.resolution) lines.push(`الدقة: ${row.resolution}`);
  }
  if (row.status === "failed" && row.error) lines.push(`الخطأ: ${row.error}`);
  if (verbose && row.status !== "done" && row.status !== "failed") {
    lines.push("تابع بـget_task كل ~15 ثانية حتى تكتمل المهمة.");
  }
  if (row.gh_run_id && verbose) lines.push(`(gh run: ${row.gh_run_id})`);
  return lines.join("\n");
}

async function callMakeVideo(args: Record<string, unknown>): Promise<ToolResult> {
  const topic = typeof args.topic === "string" ? args.topic.trim().slice(0, MAX_TOPIC_LENGTH) : "";
  const scriptRaw =
    typeof args.script === "string" ? args.script.trim().slice(0, MAX_SCRIPT_LENGTH) : "";
  const styleInput = typeof args.style === "string" ? args.style.trim() : "";
  const voiceInput = typeof args.voice === "string" ? args.voice.trim() : "";

  if (!topic && !scriptRaw) {
    return {
      isError: true,
      text:
        "أرسل topic (موضوع الفيديو) أو script (السكريبت الجاهز). " +
        "للنتيجة الأفضل اكتب السكريبت بنفسك بالصيغة:\n" +
        SCRIPT_TEMPLATE,
    };
  }
  if (styleInput && !isValidStyle(styleInput)) {
    return {
      isError: true,
      text: `ستايل غير مدعوم: ${styleInput}. الستايلات المتاحة: ${RENDER_STYLES.map((s) => s.id).join(", ")}`,
    };
  }

  let script = scriptRaw;
  if (!script) {
    // قرار التصميم: الوكيل يكتب السكريبت — والمفتاح الاختياري للداشبورد فقط.
    const generated = await generateScriptFromTopic(topic);
    if (generated) {
      script = generated;
    } else {
      return {
        isError: true,
        text: buildScriptGuidance(topic) +
          (llmConfigured()
            ? "\n(المفتاح مُهيأ لكن التوليد فشل — اكتب السكريبت يدويًا بالصيغة أعلاه.)"
            : ""),
      };
    }
  }

  const jobId = crypto.randomUUID();
  const style = styleInput || DEFAULT_STYLE_ID;
  const voice = voiceInput || DEFAULT_VOICE;

  try {
    await createRenderJob({ id: jobId, topic, script, style, voice });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { isError: true, text: `تعذر تسجيل المهمة في قاعدة البيانات: ${msg}` };
  }

  // dispatch فوري — المهمة مسجلة في أي الحال
  const dispatch = await dispatchRenderJob(jobId);

  const lines = [
    `task_id: ${jobId}`,
    `الستايل: ${style} | الصوت: ${voice}`,
    `طول السكريبت: ${script.length} حرف (${parseScript(script).body.length + 1} أقسام)`,
  ];
  if (dispatch.ok) {
    lines.push("بدأ الرندر على GitHub Actions — يستغرق ~8-15 دقيقة.", "تابع بـget_task كل ~15 ثانية حتى status=done ثم اعرض رابط MP4.");
  } else {
    lines.push("تنبيه: المهمة مسجلة لكن لم يُطلق الوركفلو:", dispatch.error || "");
  }
  return { isError: !dispatch.ok, text: lines.join("\n") };
}

async function callGetTask(args: Record<string, unknown>): Promise<ToolResult> {
  const taskId = typeof args.task_id === "string" ? args.task_id.trim() : "";
  if (!taskId) return { isError: true, text: "أرسل task_id." };

  const row = await getRenderJob(taskId);
  if (!row) return { isError: true, text: `لا توجد مهمة بالمعرف: ${taskId}` };
  return { isError: false, text: formatJob(row, true) };
}

async function callListMedia(args: Record<string, unknown>): Promise<ToolResult> {
  const limit = typeof args.limit === "number" ? Math.floor(args.limit) : 10;
  const rows = await listRenderJobs(Number.isFinite(limit) ? limit : 10);
  const done = rows.filter((r) => r.status === "done");
  if (done.length === 0) {
    return {
      isError: false,
      text: rows.length === 0
        ? "لا توجد مهام بعد — ابدأ بـmake_video."
        : `لا توجد ملفات جاهزة بعد. المهام الحالية:\n${rows.map((r) => formatJob(r, false)).join("\n---\n")}`,
    };
  }
  return { isError: false, text: done.map((r) => formatJob(r, false)).join("\n---\n") };
}

function callListStyles(): ToolResult {
  const lines = RENDER_STYLES.map(
    (s) => `${s.id} — ${s.nameAr}: ${s.descAr}`
  );
  return {
    isError: false,
    text: `الستايلات المدعومة (${RENDER_STYLES.length}):\n${lines.join("\n")}\nالافتراضي: ${DEFAULT_STYLE_ID}`,
  };
}

/** نقطة الدخول الموحدة لاستدعاء الأدوات */
export async function callRenderTool(
  name: string,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const safeArgs = args && typeof args === "object" ? args : {};
  try {
    switch (name) {
      case "make_video":
        return await callMakeVideo(safeArgs);
      case "get_task":
        return await callGetTask(safeArgs);
      case "list_media":
        return await callListMedia(safeArgs);
      case "list_styles":
        return callListStyles();
      default:
        return {
          isError: true,
          text: `أداة غير معروفة: ${name}. الأدوات المتاحة: ${RENDER_TOOLS.map((t) => t.name).join(", ")}`,
        };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[render-tools] ${name} failed:`, err);
    return { isError: true, text: `خطأ داخلي أثناء تنفيذ ${name}: ${msg.slice(0, 500)}` };
  }
}
