import { z } from "zod";
import { createMergeJob, getMergeJob, processMergeJob } from "./merger";
import {
  insertTask,
  updateTask,
  getTask,
  type TaskRow,
} from "./turso";
import { listRecentTasks } from "./turso";
import { safeJsonParse, nowIso, isPublicUrl, sleep } from "./utils";

/**
 * أدوات MCP الخمس — مخططاتها بصيغة Zod (للـ SDK الرسمي) + معالجاتها.
 * كل رسائل النتائج بالعربية (المصطلحات التقنية وأسماء الأدوات بالإنجليزية).
 *
 * ملاحظة: مخططات JSON النهائية المُرسلة للعميل يولّدها الـ SDK من Zod،
 * وهي مطابقة لقسم 8 من المواصفة (properties/enum/defaults/required).
 */

// ===== Zod Schemas =====

export const GenerateImageSchema = {
  prompt: z.string().min(1).describe("What to draw. Detailed prompts give better results."),
  model: z
    .enum(["gpt-image-2-6/flare-text-to-image", "gpt-image-2.6/flare-text-to-image"])
    .default("gpt-image-2-6/flare-text-to-image"),
  aspect_ratio: z
    .enum(["auto", "1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5", "16:9", "9:16", "2:1", "1:2", "21:9", "9:21", "3:1", "1:3"])
    .default("auto"),
  resolution: z.enum(["1K", "2K", "4K"]).default("1K"),
  background: z.enum(["auto", "transparent", "opaque"]).default("auto").describe("Only applied at 1K."),
  output_format: z.enum(["png", "jpeg", "webp", "gif"]).default("png"),
  wait_seconds: z.number().int().min(0).max(240).default(90),
};

export const GenerateVideoSchema = {
  prompt: z.string().max(4096).describe("Scene description. Dialogue in the prompt is spoken in the video."),
  image_url: z.string().optional().describe("Optional public image URL as the first frame (image-to-video)."),
  model: z
    .enum(["grok-imagine-video-1-5-preview", "grok-imagine-video-1.5-preview"])
    .default("grok-imagine-video-1-5-preview"),
  aspect_ratio: z.enum(["auto", "1:1", "16:9", "9:16", "3:2", "2:3"]).default("auto"),
  resolution: z.enum(["480p", "720p", "1080p"]).default("480p"),
  enable_audio: z.boolean().default(true),
  duration: z.number().int().min(1).max(15).default(8).describe("Duration in seconds."),
  wait_seconds: z.number().int().min(0).max(240).default(25),
};

export const MergeVideosSchema = {
  urls: z
    .array(z.string())
    .min(2)
    .max(10)
    .optional()
    .describe(
      "Public direct video URLs (http/https) in merge order — the first clip starts the final video."
    ),
  task_ids: z
    .array(z.string())
    .min(2)
    .max(10)
    .optional()
    .describe(
      "Alternative to urls: task_ids of COMPLETED video generation tasks — their result URLs are merged in this order."
    ),
  wait_seconds: z.number().int().min(0).max(240).default(60),
};

export const GetTaskSchema = {
  task_id: z.string(),
};

export const ListMediaSchema = {
  type: z.enum(["image", "video", "merge"]).optional(),
  status: z.enum(["completed", "failed", "processing"]).optional(),
  limit: z.number().int().min(1).max(50).default(10),
};

export const TOOL_DESCRIPTIONS: Record<string, string> = {
  generate_image:
    "Generate an image with gpt-image-2-6/flare-text-to-image (automatic failover across all active keys). Returns the image URL when ready within the wait window, otherwise returns a task_id — call get_task every ~10 seconds until completed, then show the URL and stop.",
  generate_video:
    "Generate a video with grok-imagine-video-1-5-preview (native synchronized audio, optional image-to-video). Video takes minutes: short wait with progress then a task_id — track with get_task every ~10 seconds.",
  merge_videos:
    "Merge several clips into one final video in the given order. Pass 'urls' (public direct video URLs — like generate_video outputs) or 'task_ids' (of COMPLETED video generation tasks — their result URLs are merged in this order). Merging is usually fast: short wait with progress then a task_id — track it with get_task. Note: the merged file is stored on the merging service for ~24 hours only — tell the user to watch/download it promptly.",
  get_task:
    "Track any task by its id — image/video generation AND merge (reads the Turso DB and refreshes from the provider/service if still running). Poll every ~10 seconds; when status is completed you will find the result URLs — show them to the user and stop polling.",
  list_media:
    "Latest images/videos/merges stored in the database with their URLs (no re-generation) — to recall previous results.",
};

export interface ProgressSender {
  (info: { progress: number; total?: number; message?: string }): void;
}

export interface ToolHandlerArgs {
  args: Record<string, unknown>;
  onProgress?: ProgressSender;
}

export interface ToolHandlerResult {
  text: string;
  isError?: boolean;
}

/** تنسيق مكتملة صورة */
function fmtImageCompleted(urls: string[]): string {
  const url = urls[0] || "";
  return `✅ تم توليد الصورة بنجاح\n\n![image](${url})\n\nالرابط المباشر: ${url}`;
}

/** تنسيق مكتملة فيديو */
function fmtVideoCompleted(urls: string[]): string {
  const lines = urls.map((u) => `الرابط المباشر: ${u}`);
  return `✅ تم توليد الفيديو بنجاح\n\n${lines.join("\n")}`;
}

/** تنسيق مكتملة دمج — مع تحذير 24 ساعة */
function fmtMergeCompleted(urls: string[]): string {
  const lines = urls.map((u) => `الرابط المباشر: ${u}`);
  return `✅ تم دمج المقاطع بنجاح\n\n${lines.join("\n")}\n\n⚠️ ملف الدمج يُحذف من خدمة الدمج بعد ~24 ساعة — شاهده/نزّله سريعًا.`;
}

/** تنسيق جارية */
function fmtProcessing(taskId: string, progress?: number): string {
  const extra = progress !== undefined ? ` — التقدم: ${progress}%` : "";
  return `⏳ المهمة قيد المعالجة${extra} — task_id: ${taskId}\n\nتابع بـ get_task كل ~10 ثوانٍ حتى تكتمل.`;
}

/** تنسيق فاشلة */
function fmtFailed(reason: string): string {
  return `❌ فشلت المهمة: ${reason}`;
}

export async function handleTool(name: string, args: ToolHandlerArgs): Promise<ToolHandlerResult> {
  switch (name) {
    case "generate_image":
      return handleGenerateImage(args);
    case "generate_video":
      return handleGenerateVideo(args);
    case "merge_videos":
      return handleMergeVideos(args);
    case "get_task":
      return handleGetTask(args);
    case "list_media":
      return handleListMedia(args);
    default:
      return {
        text: `❌ أداة غير معروفة: ${name}. المتاح: generate_image, generate_video, merge_videos, get_task, list_media`,
        isError: true,
      };
  }
}

async function handleGenerateImage(args: ToolHandlerArgs): Promise<ToolHandlerResult> {
  const { runGeneration } = await import("./generator");
  const prompt = String(args.args.prompt || "");
  if (!prompt) return { text: "❌ معطى مفقود: prompt مطلوب.", isError: true };

  const model = String(args.args.model || "gpt-image-2-6/flare-text-to-image");
  const waitSeconds = Number(args.args.wait_seconds ?? 90);
  const result = await runGeneration(
    model,
    {
      prompt,
      aspect_ratio: String(args.args.aspect_ratio || "auto"),
      resolution: String(args.args.resolution || "1K"),
      background: String(args.args.background || "auto"),
      output_format: String(args.args.output_format || "png"),
    },
    {
      waitSeconds,
      onProgress: (p) => args.onProgress?.({ progress: p.progress, total: 100, message: p.message }),
    }
  );

  if (result.status === "no_keys") {
    return {
      text: "❌ لا توجد مفاتيح نشطة لخدمة gpt-image-2-6/flare-text-to-image. أضف مفتاحًا واحدًا على الأقل من واجهة الإدارة، ثم أعد المحاولة.",
      isError: true,
    };
  }
  if (result.status === "failed") {
    return { text: fmtFailed(result.error || "فشل غير معروف"), isError: true };
  }
  if (result.status === "completed" && result.urls.length > 0) {
    return { text: fmtImageCompleted(result.urls) };
  }
  return { text: fmtProcessing(result.task.id, result.task.progress) };
}

async function handleGenerateVideo(args: ToolHandlerArgs): Promise<ToolHandlerResult> {
  const { runGeneration } = await import("./generator");
  const prompt = String(args.args.prompt || "");
  if (!prompt) return { text: "❌ معطى مفقود: prompt مطلوب.", isError: true };

  const model = String(args.args.model || "grok-imagine-video-1-5-preview");
  const waitSeconds = Number(args.args.wait_seconds ?? 25);
  const result = await runGeneration(
    model,
    {
      prompt,
      image_url: args.args.image_url ? String(args.args.image_url) : undefined,
      aspect_ratio: String(args.args.aspect_ratio || "auto"),
      resolution: String(args.args.resolution || "480p"),
      enable_audio: args.args.enable_audio !== undefined ? Boolean(args.args.enable_audio) : true,
      duration: args.args.duration !== undefined ? Number(args.args.duration) : 8,
    },
    {
      waitSeconds,
      onProgress: (p) => args.onProgress?.({ progress: p.progress, total: 100, message: p.message }),
    }
  );

  if (result.status === "no_keys") {
    return {
      text: "❌ لا توجد مفاتيح نشطة لخدمة grok-imagine-video-1-5-preview. أضف مفتاحًا واحدًا على الأقل من واجهة الإدارة، ثم أعد المحاولة.",
      isError: true,
    };
  }
  if (result.status === "failed") {
    return { text: fmtFailed(result.error || "فشل غير معروف"), isError: true };
  }
  if (result.status === "completed" && result.urls.length > 0) {
    return { text: fmtVideoCompleted(result.urls) };
  }
  return { text: fmtProcessing(result.task.id, result.task.progress) };
}

async function handleMergeVideos(args: ToolHandlerArgs): Promise<ToolHandlerResult> {
  const taskIds = Array.isArray(args.args.task_ids) ? (args.args.task_ids as string[]) : [];
  const urlsArg = Array.isArray(args.args.urls) ? (args.args.urls as string[]) : [];
  const waitSeconds = Number(args.args.wait_seconds ?? 60);

  // حل task_ids إلى روابط من قاعدة البيانات بالترتيب
  const resolvedUrls: string[] = [];
  const failedIds: string[] = [];
  for (const tid of taskIds) {
    const t = await getTask(tid);
    if (!t || t.type !== "video" || t.status !== "completed") {
      failedIds.push(tid);
      continue;
    }
    const u = safeJsonParse<string[]>(t.result_urls_json, []);
    if (u.length === 0) {
      failedIds.push(tid);
      continue;
    }
    resolvedUrls.push(u[0]);
  }

  // الترتيب: task_ids أولاً ثم urls المباشرة بنفس ترتيبها
  const finalUrls = [...resolvedUrls, ...urlsArg];

  if (finalUrls.length < 2) {
    return {
      text:
        "❌ الدمج يحتاج مقطعَين على الأقل. مرّر urls (روابط مباشرة) أو task_ids لمهام مكتملة." +
        (failedIds.length > 0 ? `\n\nمعرّفات فاشلة: ${failedIds.join("، ")}` : ""),
      isError: true,
    };
  }
  if (finalUrls.length > 10) {
    return {
      text: "❌ أقصى عدد مقاطع للدمج هو 10 (خدمة الدمج تقبل 10 مقاطع كحد أقصى).",
      isError: true,
    };
  }
  // تحقق أن كلها روابط http/https عامة
  const invalid = finalUrls.filter((u) => !isPublicUrl(u));
  if (invalid.length > 0) {
    return {
      text: `❌ الروابط يجب أن تكون http/https مباشرة وعامة. روابط غير صالحة: ${invalid.join("، ")}`,
      isError: true,
    };
  }

  // سجّل مهمة الدمج في Turso
  const task = await insertTask({
    model: "video-merger",
    type: "merge",
    prompt: "",
    params_json: JSON.stringify({ urls: finalUrls, task_ids: taskIds, urlsArg }),
    status: "pending",
    progress: 0,
  });

  // إنشاء مهمة دمج في خدمة الدمج
  let jobId: string;
  try {
    const j = await createMergeJob(finalUrls);
    jobId = j.jobId;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await updateTask(task.id, { status: "failed", error_message: msg });
    return { text: fmtFailed(`فشل إنشاء مهمة الدمج: ${msg}`), isError: true };
  }

  // أطلق process خلفيًا (fire-and-forget لكن مع متابعة حالة في النافذة)
  const processPromise = processMergeJob(jobId).catch((err) => {
    return {
      status: "failed" as const,
      progress: 0,
      videoUrl: null,
      downloadUrl: null,
      size: null,
      duration: null,
      resolution: null,
      expiresAt: null,
      error: err instanceof Error ? err.message : String(err),
      raw: null,
    };
  });

  // ربط provider_task_id
  await updateTask(task.id, {
    provider: "merger",
    provider_task_id: jobId,
    status: "processing",
    progress: 5,
  });

  // نافذة الانتظار: استعلم كل 3 ثوانٍ
  const deadline = Date.now() + waitSeconds * 1000;
  while (Date.now() < deadline) {
    const status = await getMergeJob(jobId).catch((err) => ({
      status: "failed" as const,
      progress: 0,
      videoUrl: null,
      downloadUrl: null,
      size: null,
      duration: null,
      resolution: null,
      expiresAt: null,
      error: err instanceof Error ? err.message : String(err),
      raw: null,
    }));
    if (status.status === "failed") {
      await updateTask(task.id, { status: "failed", error_message: status.error || "فشل الدمج" });
      return { text: fmtFailed(status.error || "فشل الدمج"), isError: true };
    }
    if (status.status === "done" && (status.videoUrl || status.downloadUrl)) {
      const urls = [status.videoUrl || status.downloadUrl || ""].filter(Boolean);
      await updateTask(task.id, {
        status: "completed",
        progress: 100,
        result_urls_json: JSON.stringify(urls),
      });
      return { text: fmtMergeCompleted(urls) };
    }
    const progress = Math.max(5, Math.min(99, status.progress || 5));
    await updateTask(task.id, { status: "processing", progress });
    args.onProgress?.({ progress, total: 100, message: `قيد الدمج… ${progress}%` });
    await sleep(3000);
  }

  // انتهت النافذة دون اكتمال → تبقى processing
  await processPromise;
  const final = await getMergeJob(jobId).catch((err) => ({
    status: "failed" as const,
    progress: 0,
    videoUrl: null,
    downloadUrl: null,
    size: null,
    duration: null,
    resolution: null,
    expiresAt: null,
    error: err instanceof Error ? err.message : String(err),
    raw: null,
  }));
  if (final.status === "done" && (final.videoUrl || final.downloadUrl)) {
    const urls = [final.videoUrl || final.downloadUrl || ""].filter(Boolean);
    await updateTask(task.id, {
      status: "completed",
      progress: 100,
      result_urls_json: JSON.stringify(urls),
    });
    return { text: fmtMergeCompleted(urls) };
  }
  if (final.status === "failed") {
    await updateTask(task.id, { status: "failed", error_message: final.error || "فشل الدمج" });
    return { text: fmtFailed(final.error || "فشل الدمج"), isError: true };
  }
  await updateTask(task.id, { status: "processing", progress: final.progress || 10 });
  return { text: fmtProcessing(task.id, final.progress || 10) };
}

async function handleGetTask(args: ToolHandlerArgs): Promise<ToolHandlerResult> {
  const taskId = String(args.args.task_id || "");
  if (!taskId) return { text: "❌ معطى مفقود: task_id مطلوب.", isError: true };

  const task = await getTask(taskId);
  if (!task) return { text: fmtFailed("المهمة غير موجودة"), isError: true };

  // إن كانت جارية، حدّث من المزود/الخدمة
  if (task.status === "processing" || task.status === "pending") {
    if (task.type === "merge" && task.provider === "merger" && task.provider_task_id) {
      const status = await getMergeJob(task.provider_task_id).catch((err) => ({
        status: "failed" as const,
        progress: 0,
        videoUrl: null,
        downloadUrl: null,
        size: null,
        duration: null,
        resolution: null,
        expiresAt: null,
        error: err instanceof Error ? err.message : String(err),
        raw: null,
      }));
      if (status.status === "done" && (status.videoUrl || status.downloadUrl)) {
        const urls = [status.videoUrl || status.downloadUrl || ""].filter(Boolean);
        await updateTask(taskId, {
          status: "completed",
          progress: 100,
          result_urls_json: JSON.stringify(urls),
        });
        return { text: fmtMergeCompleted(urls) };
      }
      if (status.status === "failed") {
        await updateTask(taskId, { status: "failed", error_message: status.error || "فشل الدمج" });
        return { text: fmtFailed(status.error || "فشل الدمج"), isError: true };
      }
      await updateTask(taskId, { status: "processing", progress: status.progress || task.progress });
      return { text: fmtProcessing(taskId, status.progress || task.progress) };
    } else {
      // مهمة توليد — استدعِ refreshTask
      const { refreshTask } = await import("./generator");
      const result = await refreshTask(taskId, { waitSeconds: 5 });
      if (result.status === "completed" && result.urls.length > 0) {
        if (result.task.type === "image") return { text: fmtImageCompleted(result.urls) };
        if (result.task.type === "video") return { text: fmtVideoCompleted(result.urls) };
        return { text: fmtMergeCompleted(result.urls) };
      }
      if (result.status === "failed") {
        return { text: fmtFailed(result.error || "فشل غير معروف"), isError: true };
      }
      return { text: fmtProcessing(taskId, result.task.progress) };
    }
  }

  if (task.status === "failed") {
    return { text: fmtFailed(task.error_message || "فشل غير معروف"), isError: true };
  }

  // completed
  const urls = safeJsonParse<string[]>(task.result_urls_json, []);
  if (task.type === "image") return { text: fmtImageCompleted(urls) };
  if (task.type === "video") return { text: fmtVideoCompleted(urls) };
  return { text: fmtMergeCompleted(urls) };
}

async function handleListMedia(args: ToolHandlerArgs): Promise<ToolHandlerResult> {
  const type = args.args.type ? String(args.args.type) : undefined;
  const status = args.args.status ? String(args.args.status) : undefined;
  const limit = Math.min(50, Math.max(1, Number(args.args.limit ?? 10)));
  const tasks = await listRecentTasks(limit, { type, status });
  if (tasks.length === 0) {
    return { text: "لا توجد مهام مطابقة في قاعدة البيانات." };
  }
  const lines: string[] = [];
  for (const t of tasks) {
    const urls = safeJsonParse<string[]>(t.result_urls_json, []);
    const urlPart = t.status === "completed" && urls.length > 0 ? ` — ${urls.join(" | ")}` : "";
    lines.push(`- [${t.type}] ${t.id} | ${t.status} | ${t.model}${urlPart} | ${t.created_at}`);
  }
  return { text: `أحدث الوسائط المخزنة (${tasks.length}):\n${lines.join("\n")}` };
}

export { nowIso };
export type { TaskRow };
