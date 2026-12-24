/**
 * طبقة خط الإنتاج — وسيط MCP (passthrough proxy) نحو endpoint أدوات خط الإنتاج.
 *
 * مبدأ التصميم الإلزامي: **لا نفترض شيئًا عن الأدوات**.
 * - القائمة والمخططات (الأسماء/البارامترات/الأوصاف) تُسحب حيًا من الـendpoint
 *   عبر tools/list وتُخدم للعميل كما هي حرفيًا.
 * - استدعاء الأدوات يُمرَّر كما هو (tools/call) وتُعاد النتيجة كما هي.
 * - التوكن إن وُجد يُقرأ من متغير البيئة PIPELINE_MCP_TOKEN فقط — لا أسرار في الكود.
 *
 * تسجيل الظل (shadow recording): عند رصد task_id في نتائج الأدوات تُسجَّل
 * مهمة ظل في Turso حتى تبقى لوحة المهام مفيدة محليًا (best-effort دفاعي).
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ensureSchema, insertTask, getTask, updateTask } from "./turso";

/** عنوان endpoint خط الإنتاج (قابل للتجاوز بمتغير بيئة — ليس سرًا) */
export const PIPELINE_MCP_URL =
  process.env.PIPELINE_MCP_URL?.trim() ||
  "https://mahmoud-team-room.alwaysdata.net/omahmoud/mcp";

/** توكن الـendpoint إن كان محميًا (من البيئة فقط — لا قيمة افتراضية ولا كتابة في الكود) */
function pipelineToken(): string | null {
  const t = process.env.PIPELINE_MCP_TOKEN?.trim();
  return t ? t : null;
}

/** مهلة كل نداء remote (ملّي ثانية) — خط الإنتاج الكامل قد يستغرق دقائق */
const REMOTE_CALL_TIMEOUT_MS = 240_000;
/** مهلة عمليات الإدارة (initialize/list) */
const REMOTE_ADMIN_TIMEOUT_MS = 30_000;
/** مدة تخزين قائمة الأدوات في الذاكرة */
const TOOLS_CACHE_TTL_MS = 60_000;

interface CachedTools {
  tools: Array<Record<string, unknown>>;
  fetchedAt: number;
}

let toolsCache: CachedTools | null = null;

/** فشل الـendpoint كرسالة عربية للموديل (بدون تسريب تفاصيل حساسة) */
export class PipelineError extends Error {
  readonly kind: "unauthorized" | "unreachable" | "remote_error" | "not_found";
  constructor(kind: PipelineError["kind"], message: string) {
    super(message);
    this.kind = kind;
  }
}

/**
 * اتصال قصير الأجل بالـendpoint: initialize → تنفيذ → close.
 * كل نداء يجلسة مستقلة — مناسب لبيئات serverless.
 */
async function withRemoteClient<T>(
  fn: (client: Client) => Promise<T>,
  timeoutMs: number
): Promise<T> {
  const token = pipelineToken();
  const transport = new StreamableHTTPClientTransport(new URL(PIPELINE_MCP_URL), {
    requestInit: {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    },
  });
  const client = new Client(
    { name: "omahmoud-proxy", version: "1.3.0" },
    { capabilities: {} }
  );
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    try {
      await client.close();
    } catch {
      // تجاهل أخطاء الإغلاق
    }
  }
}

/** جلب قائمة الأدوات الحقيقية من الـendpoint (مع تخزين مؤقت قصير) */
export async function remoteListTools(force = false): Promise<Array<Record<string, unknown>>> {
  if (!force && toolsCache && Date.now() - toolsCache.fetchedAt < TOOLS_CACHE_TTL_MS) {
    return toolsCache.tools;
  }
  try {
    const result = await withRemoteClient(
      (client) => client.listTools(undefined, { timeout: REMOTE_ADMIN_TIMEOUT_MS }),
      REMOTE_ADMIN_TIMEOUT_MS
    );
    const tools = (result.tools ?? []) as unknown as Array<Record<string, unknown>>;
    toolsCache = { tools, fetchedAt: Date.now() };
    return tools;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/401|unauthorized/i.test(msg)) {
      throw new PipelineError("unauthorized", "endpoint requires a token (PIPELINE_MCP_TOKEN)");
    }
    throw new PipelineError("unreachable", `pipeline endpoint unreachable: ${msg}`);
  }
}

export interface RemoteToolResult {
  text: string;
  isError: boolean;
  raw: Record<string, unknown>;
}

/** تمرير استدعاء أداة إلى الـendpoint وإرجاع النتيجة كما هي */
export async function remoteCallTool(
  name: string,
  args: Record<string, unknown> | undefined
): Promise<RemoteToolResult> {
  let result: Record<string, unknown>;
  try {
    result = (await withRemoteClient(
      (client) =>
        client.callTool(
          { name, arguments: (args ?? {}) as Record<string, unknown> },
          undefined,
          { timeout: REMOTE_CALL_TIMEOUT_MS }
        ),
      REMOTE_CALL_TIMEOUT_MS
    )) as Record<string, unknown>;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/401|unauthorized/i.test(msg)) {
      throw new PipelineError("unauthorized", "endpoint requires a token (PIPELINE_MCP_TOKEN)");
    }
    throw new PipelineError("unreachable", `pipeline endpoint error: ${msg}`);
  }

  // استخراج النص من content (صيغة MCP القياسية)
  const content = result.content as Array<{ type?: string; text?: string }> | undefined;
  const text = Array.isArray(content)
    ? content.filter((c) => c?.type === "text").map((c) => c.text ?? "").join("\n")
    : "";

  // تسجيل الظل في Turso (best-effort — لا يعطل النتيجة)
  try {
    await recordShadow(name, text);
  } catch (err) {
    console.error("[pipeline] shadow record failed:", err);
  }

  return {
    text,
    isError: result.isError === true,
    raw: result,
  };
}

/** صياغة خطأ الوسيط كمحتوى MCP عربي */
export function pipelineErrorContent(err: unknown): { text: string; isError: true } {
  if (err instanceof PipelineError) {
    if (err.kind === "unauthorized") {
      return {
        text: "❌ endpoint خط الإنتاج محمي بتوكن — اضبط PIPELINE_MCP_TOKEN في متغيرات البيئة ثم أعد المحاولة.",
        isError: true,
      };
    }
    if (err.kind === "unreachable") {
      return {
        text: "❌ تعذّر الوصول إلى endpoint خط الإنتاج. تحقق من PIPELINE_MCP_URL وجاهزية الخدمة ثم أعد المحاولة.",
        isError: true,
      };
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return { text: `❌ فشل استدعاء الأداة: ${msg}`, isError: true };
}

// ============ تسجيل الظل (Shadow Recording) ============

/** أدوات التوليد التي تُنتج مهامًا قابلة للتتبع */
const GENERATING_TOOLS = new Set([
  "make_video",
  "generate_script",
  "generate_voice",
  "generate_captions",
  "render_video",
]);

/** نوع المهمة المحلية بحسب الأداة */
function taskTypeFor(tool: string): string {
  switch (tool) {
    case "make_video":
    case "render_video":
      return "video";
    case "generate_script":
      return "script";
    case "generate_voice":
      return "voice";
    case "generate_captions":
      return "captions";
    default:
      return "video";
  }
}

/** استخراج task_id من نص النتيجة (دفاعي — صيغ متعددة) */
function extractTaskId(text: string): string | null {
  if (!text) return null;
  // 1) لو النص JSON كامل
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    for (const key of ["task_id", "taskId", "id"]) {
      const v = (j as Record<string, unknown>)[key];
      if (typeof v === "string" && v.length >= 6) return v;
      const data = (j as Record<string, unknown>).data as Record<string, unknown> | undefined;
      if (data && typeof data[key] === "string") return data[key] as string;
    }
  } catch {
    // ليس JSON كامل — نكمل بالأنماط
  }
  // 2) أنماط نصية شائعة
  const patterns = [
    /"task_id"\s*:\s*"([^"\s]{6,})"/,
    /"taskId"\s*:\s*"([^"\s]{6,})"/,
    /task_id\s*[:=]\s*([A-Za-z0-9_-]{6,})/,
    /task_id\s*`?\s*:\s*`?([A-Za-z0-9_-]{6,})/,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m && m[1]) return m[1];
  }
  return null;
}

/** استخراج حالة مهمة من نص get_task (دفاعي) */
function extractStatus(text: string): string | null {
  if (!text) return null;
  const t = text.toLowerCase();
  if (/"status"\s*:\s*"completed"|حالة\s*:?\s*مكتملة|تم بنجاح|completed|success|done/.test(t)) {
    // احرص ألا يكون النص فاشلًا في نفس الوقت
    if (!/"status"\s*:\s*"failed"|فشلت|failed|error/.test(t)) return "completed";
  }
  if (/"status"\s*:\s*"failed"|فشلت المهمة|failed/.test(t)) return "failed";
  if (/"status"\s*:\s*"processing"|قيد المعالجة|processing|جارية/.test(t)) return "processing";
  return null;
}

/** استخراج روابط نتائج من نص get_task (دفاعي) */
function extractUrls(text: string): string[] {
  const urls: string[] = [];
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const candidates = [
      (j as Record<string, unknown>).result_urls,
      (j as Record<string, unknown>).urls,
      ((j as Record<string, unknown>).data as Record<string, unknown> | undefined)?.result_urls,
      ((j as Record<string, unknown>).data as Record<string, unknown> | undefined)?.urls,
    ];
    for (const c of candidates) {
      if (Array.isArray(c)) {
        for (const u of c) if (typeof u === "string" && /^https?:\/\//.test(u)) urls.push(u);
      }
    }
  } catch {
    // استخراج نصي
  }
  if (urls.length === 0) {
    const md = text.match(/https?:\/\/[^\s"'()<>]+\.(?:mp4|mp3|wav|srt|vtt|png|jpg|jpeg|webp)/gi);
    if (md) urls.push(...md);
  }
  return urls;
}

/** تسجيل/تحديث مهمة الظل في Turso */
async function recordShadow(tool: string, text: string): Promise<void> {
  if (tool === "list_media" || tool === "list_styles") return; // لا معنى للتسجيل
  const taskId = extractTaskId(text);
  if (!taskId) return;

  await ensureSchema();
  const existing = await getTask(taskId);
  const status = extractStatus(text);

  if (!existing) {
    if (GENERATING_TOOLS.has(tool)) {
      await insertTask({
        id: taskId,
        provider: "pipeline",
        model: tool,
        type: taskTypeFor(tool),
        prompt: text.slice(0, 300),
        status: status || "processing",
        progress: status === "completed" ? 100 : 0,
      });
    }
    return;
  }

  // مهمة موجودة → حدّث الحالة والروابط
  const patch: Record<string, unknown> = { provider: "pipeline" };
  if (status) patch.status = status;
  const urls = extractUrls(text);
  if (urls.length > 0) {
    patch.result_urls_json = JSON.stringify(urls);
    patch.status = "completed";
    patch.progress = 100;
  } else if (status === "completed") {
    patch.progress = 100;
  }
  await updateTask(taskId, patch);
}
