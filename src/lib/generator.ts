import {
  insertTask,
  updateTask,
  getTask,
  type TaskRow,
} from "./turso";
import {
  getKeyPool,
  markKeyUsage,
} from "./keys";
import {
  classifyProviderError,
  shouldSwitchKey,
  shouldDisableKey,
  shouldMarkExhausted,
  ProviderError,
} from "./errors";
import { findModel, type ModelDef, type ProviderId, type MediaType } from "./models";
import { kieProvider } from "./providers/kie";
import { cometapiProvider } from "./providers/cometapi";
import type { ProviderAdapter, ProviderInput } from "./providers";
import { sleep, nowIso } from "./utils";

/**
 * منسّق التوليد — يطبّق نظام التبديل التسلسلي الصارم:
 * 1) وحّد الموديل — غير معروف → خطأ معطيات.
 * 2) اجلب pool المفاتيح بالترتيب (created_at ASC, id ASC).
 * 3) سجّل المهمة في Turso قبل أي نداء خارجي.
 * 4) جرّب المفاتيح بالترتيب حتى نجاح createTask.
 * 5) أثناء نافذة الانتظار استعلم checkTask كل 3 ثوانٍ وأرسل تقدمًا.
 * 6) فشل مفتاح/رصيد → أعد الإنشاء على المفتاح التالي بنفس task_id.
 * 7) إذا فشل على كل المفاتيح → المهمة تبقى processing بانتظار مفتاح صالح.
 */

const PROVIDERS: Record<ProviderId, ProviderAdapter> = {
  kie: kieProvider,
  cometapi: cometapiProvider,
};

export interface GenerationInput {
  prompt: string;
  image_url?: string;
  aspect_ratio?: string;
  resolution?: string;
  background?: string;
  output_format?: string;
  enable_audio?: boolean;
  duration?: number;
}

export interface GenerationResult {
  task: TaskRow;
  status: "completed" | "processing" | "failed" | "no_keys";
  urls: string[];
  error?: string;
}

export interface ProgressCb {
  (info: { progress: number; message?: string }): void;
}

export interface RunOptions {
  waitSeconds?: number;
  onProgress?: ProgressCb;
}

const MAX_WAIT = 240;
const POLL_INTERVAL_MS = 3000;

function clampWait(v?: number): number {
  const n = Math.max(0, Math.min(MAX_WAIT, Number(v ?? 0)));
  return n;
}

/** اختيار المزود المناسب من قائمة الموديل */
function pickProviderForModel(model: ModelDef, currentProvider: ProviderId | null): ProviderId | null {
  if (currentProvider) {
    return model.providers.includes(currentProvider) ? currentProvider : null;
  }
  return model.providers[0] ?? null;
}

/** تحويل input إلى صيغة المزود */
function toProviderInput(model: ModelDef, provider: ProviderId, input: GenerationInput): { model: string; payload: ProviderInput } {
  const providerModel = model.providerModel[provider];
  if (model.type === "image") {
    return {
      model: providerModel,
      payload: {
        prompt: input.prompt,
        model: providerModel,
        aspect_ratio: input.aspect_ratio,
        resolution: input.resolution,
        background: input.background,
        output_format: input.output_format,
      },
    };
  }
  return {
    model: providerModel,
    payload: {
      prompt: input.prompt,
      model: providerModel,
      image_url: input.image_url,
      aspect_ratio: input.aspect_ratio,
      resolution: input.resolution,
      enable_audio: input.enable_audio,
      duration: input.duration,
    },
  };
}

/**
 * runGeneration — توليد صورة أو فيديو.
 * يعيد مهمة مكتملة (urls موجودة) أو مهمة جارية (task_id للعميل).
 */
export async function runGeneration(
  modelOrName: string | ModelDef,
  input: GenerationInput,
  opts: RunOptions = {}
): Promise<GenerationResult> {
  // 1) وحّد الموديل
  const model: ModelDef | null =
    typeof modelOrName === "string" ? findModel(modelOrName) : modelOrName;
  if (!model) {
    return {
      task: stubTask("", modelOrName as string, input, "failed", "model not found"),
      status: "failed",
      urls: [],
      error: "model not found",
    };
  }
  const type = model.type as MediaType;

  // 2) اجلب pool المفاتيح
  const pool = await getKeyPool(model.providers);
  if (pool.length === 0) {
    // لا مفاتيح — نعيد no_keys (المرسل يعالج الرسالة)
    return {
      task: stubTask("", model.canonical, input, "failed", "no_keys"),
      status: "no_keys",
      urls: [],
      error: "no_keys",
    };
  }

  // 3) سجّل المهمة في Turso قبل أي نداء خارجي
  const params_json = JSON.stringify({
    prompt: input.prompt,
    image_url: input.image_url,
    aspect_ratio: input.aspect_ratio,
    resolution: input.resolution,
    background: input.background,
    output_format: input.output_format,
    enable_audio: input.enable_audio,
    duration: input.duration,
    model: model.canonical,
  });
  const taskRow = await insertTask({
    model: model.canonical,
    type,
    prompt: input.prompt,
    params_json,
    status: "pending",
    progress: 0,
  });
  const taskId = taskRow.id;

  const waitSeconds = clampWait(opts.waitSeconds ?? (type === "image" ? 90 : 25));
  const deadline = Date.now() + waitSeconds * 1000;

  // 4) جرّب المفاتيح بالترتيب حتى نجاح createTask
  let activeProvider: ProviderId | null = null;
  let activeKey: { id: string; api_key: string; label: string } | null = null;
  let providerTaskId: string | null = null;
  let lastError: string | null = null;
  let attemptCount = 0;

  for (const key of pool) {
    const providerId = key.provider as ProviderId;
    if (!model.providers.includes(providerId)) continue;
    const provider = PROVIDERS[providerId];
    const { model: providerModel, payload } = toProviderInput(model, providerId, input);
    attemptCount++;
    try {
      const r = await provider.createTask(key.api_key, providerModel, payload);
      // نجاح الإنشاء
      await markKeyUsage(key.id, { success: true });
      activeProvider = providerId;
      activeKey = { id: key.id, api_key: key.api_key, label: key.label };
      providerTaskId = r.providerTaskId;
      await updateTask(taskId, {
        provider: providerId,
        provider_task_id: providerTaskId,
        key_id: key.id,
        status: "processing",
        progress: 5,
        addAttempt: {
          provider: providerId,
          keyId: key.id,
          keyLabel: key.label,
          ok: true,
          at: nowIso(),
        },
      });
      break;
    } catch (err) {
      const cls = classifyProviderError(err);
      const errMsg = err instanceof Error ? err.message : String(err);
      lastError = errMsg;
      await markKeyUsage(key.id, {
        failed: true,
        error: errMsg,
        exhausted: shouldMarkExhausted(cls),
        disabled: shouldDisableKey(cls),
      });
      await updateTask(taskId, {
        addAttempt: {
          provider: providerId,
          keyId: key.id,
          keyLabel: key.label,
          ok: false,
          errorClass: cls,
          error: errMsg,
          at: nowIso(),
        },
      });
      // params: توقف فوري (لا تبديل مفاتيح)
      if (!shouldSwitchKey(cls)) {
        await updateTask(taskId, { status: "failed", error_message: errMsg, progress: 0 });
        return {
          task: (await getTask(taskId))!,
          status: "failed",
          urls: [],
          error: errMsg,
        };
      }
      // متابعة للمفتاح التالي
      continue;
    }
  }

  // 5) لم ينجح الإنشاء على أي مفتاح → تبقى processing بانتظار توفر مفتاح
  if (!providerTaskId || !activeProvider || !activeKey) {
    await updateTask(taskId, {
      status: "processing",
      progress: 0,
      error_message: "بانتظار توفر مفتاح صالح…",
    });
    return {
      task: (await getTask(taskId))!,
      status: "processing",
      urls: [],
    };
  }

  // 6) نافذة الانتظار: استعلم كل POLL_INTERVAL_MS
  const provider = PROVIDERS[activeProvider];
  let currentProgress = 5;
  let switched = false;

  while (Date.now() < deadline) {
    try {
      const r = await provider.checkTask(activeKey.api_key, providerTaskId!);
      if (r.progress !== undefined) {
        currentProgress = Math.max(currentProgress, Math.min(99, r.progress));
      }
      if (r.status === "completed" && r.urls && r.urls.length > 0) {
        await updateTask(taskId, {
          status: "completed",
          progress: 100,
          result_urls_json: JSON.stringify(r.urls),
          error_message: null,
        });
        opts.onProgress?.({ progress: 100, message: "تم الاكتمال" });
        return { task: (await getTask(taskId))!, status: "completed", urls: r.urls };
      }
      if (r.status === "failed") {
        // فشل حقيقي — لكن قد يكون مفتاح/رصيد: نحاول إعادة الإنشاء على المفتاح التالي
        const msg = r.error || "task failed";
        // نمط فشل مفتاح/رصيد؟
        if (looksLikeKeyOrBalanceError(msg)) {
          // أعد الإنشاء على المفتاح التالي بنفس task_id
          const next = await tryRecreateOnNextKey(taskId, model, input, activeKey.id, pool);
          if (next.ok) {
            activeProvider = next.provider!;
            activeKey = next.key!;
            providerTaskId = next.providerTaskId;
            switched = true;
            continue;
          } else {
            // لا مفتاح تالي — تبقى processing
            await updateTask(taskId, {
              status: "processing",
              error_message: "بانتظار توفر مفتاح صالح…",
            });
            return { task: (await getTask(taskId))!, status: "processing", urls: [] };
          }
        }
        // فشل حقيقي
        await updateTask(taskId, {
          status: "failed",
          error_message: msg,
          progress: currentProgress,
        });
        return { task: (await getTask(taskId))!, status: "failed", urls: [], error: msg };
      }
      // processing
      await updateTask(taskId, { status: "processing", progress: currentProgress });
      opts.onProgress?.({ progress: currentProgress, message: `قيد التوليد… ${currentProgress}%` });
      await sleep(POLL_INTERVAL_MS);
    } catch (err) {
      // خطأ من checkTask — صنّفه
      const cls = classifyProviderError(err);
      const errMsg = err instanceof Error ? err.message : String(err);
      if (cls === "disabled" || cls === "exhausted" || cls === "provider") {
        // مفتاح/رصيد — أعد على المفتاح التالي
        await markKeyUsage(activeKey.id, {
          failed: true,
          error: errMsg,
          exhausted: shouldMarkExhausted(cls),
          disabled: shouldDisableKey(cls),
        });
        await updateTask(taskId, {
          addAttempt: {
            provider: activeProvider,
            keyId: activeKey.id,
            keyLabel: activeKey.label,
            ok: false,
            errorClass: cls,
            error: errMsg,
            at: nowIso(),
          },
        });
        const next = await tryRecreateOnNextKey(taskId, model, input, activeKey.id, pool);
        if (next.ok) {
          activeProvider = next.provider!;
          activeKey = next.key!;
          providerTaskId = next.providerTaskId;
          switched = true;
          continue;
        } else {
          await updateTask(taskId, {
            status: "processing",
            error_message: "بانتظار توفر مفتاح صالح…",
          });
          return { task: (await getTask(taskId))!, status: "processing", urls: [] };
        }
      }
      // temporary أو params — params توقف، temporary استمر بالاستعلام
      if (cls === "params") {
        await updateTask(taskId, { status: "failed", error_message: errMsg });
        return { task: (await getTask(taskId))!, status: "failed", urls: [], error: errMsg };
      }
      // temporary — انتظر قليلًا ثم استمر
      opts.onProgress?.({ progress: currentProgress, message: "محاولة أخرى قريبًا…" });
      await sleep(POLL_INTERVAL_MS);
    }
  }

  // انتهت النافذة دون اكتمال → تبقى processing
  await updateTask(taskId, { status: "processing", progress: currentProgress });
  return { task: (await getTask(taskId))!, status: "processing", urls: [] };
}

/** إنشاء مهمة وهمية فقط لإرجاع نوع موحد */
function stubTask(id: string, model: string, input: GenerationInput, status: string, error: string): TaskRow {
  return {
    id,
    provider: null,
    provider_task_id: null,
    key_id: null,
    model,
    type: "image",
    prompt: input.prompt,
    params_json: JSON.stringify(input),
    status,
    progress: 0,
    result_urls_json: null,
    error_message: error,
    attempts_json: "[]",
    created_at: nowIso(),
    updated_at: nowIso(),
    completed_at: status === "completed" || status === "failed" ? nowIso() : null,
  };
}

/** هل رسالة الفشل تشير لمشكلة مفتاح/رصيد؟ */
function looksLikeKeyOrBalanceError(msg: string): boolean {
  const m = (msg || "").toLowerCase();
  return [
    "insufficient",
    "quota",
    "balance",
    "credit",
    "exhausted",
    "402",
    "401",
    "unauthorized",
    "forbidden",
    "invalid api key",
    "authentication",
  ].some((p) => m.includes(p));
}

/** محاولة إعادة إنشاء المهمة على المفتاح التالي بعد فشل المفتاح الحالي */
async function tryRecreateOnNextKey(
  taskId: string,
  model: ModelDef,
  input: GenerationInput,
  failedKeyId: string,
  pool: { id: string; api_key: string; label: string; provider: string }[]
): Promise<{ ok: false } | { ok: true; provider: ProviderId; key: { id: string; api_key: string; label: string }; providerTaskId: string }> {
  // اجلب pool جديد (لأن المفتاح قد يكون تعطل للتو)
  const fresh = await getKeyPool(model.providers);
  // ابدأ من بعد المفتاح الفاشل في الترتيب
  const failedIdx = fresh.findIndex((k) => k.id === failedKeyId);
  const candidates = failedIdx >= 0 ? fresh.slice(failedIdx + 1) : fresh;
  for (const key of candidates) {
    const providerId = key.provider as ProviderId;
    if (!model.providers.includes(providerId)) continue;
    const provider = PROVIDERS[providerId];
    const { model: providerModel, payload } = toProviderInput(model, providerId, input);
    try {
      const r = await provider.createTask(key.api_key, providerModel, payload);
      await markKeyUsage(key.id, { success: true });
      await updateTask(taskId, {
        provider: providerId,
        provider_task_id: r.providerTaskId,
        key_id: key.id,
        status: "processing",
        addAttempt: {
          provider: providerId,
          keyId: key.id,
          keyLabel: key.label,
          ok: true,
          recreate: true,
          at: nowIso(),
        },
      });
      return {
        ok: true,
        provider: providerId,
        key: { id: key.id, api_key: key.api_key, label: key.label },
        providerTaskId: r.providerTaskId,
      };
    } catch (err) {
      const cls = classifyProviderError(err);
      const errMsg = err instanceof Error ? err.message : String(err);
      await markKeyUsage(key.id, {
        failed: true,
        error: errMsg,
        exhausted: shouldMarkExhausted(cls),
        disabled: shouldDisableKey(cls),
      });
      await updateTask(taskId, {
        addAttempt: {
          provider: providerId,
          keyId: key.id,
          keyLabel: key.label,
          ok: false,
          recreate: true,
          errorClass: cls,
          error: errMsg,
          at: nowIso(),
        },
      });
      if (!shouldSwitchKey(cls)) break;
      continue;
    }
  }
  return { ok: false };
}

/**
 * refreshTask — تحديث مهمة جارية من المزود.
 * يُستدعى من get_task. منطق التبديل مُضمّن أيضًا.
 */
export async function refreshTask(taskId: string, opts: RunOptions = {}): Promise<GenerationResult> {
  const task = await getTask(taskId);
  if (!task) {
    return {
      task: stubTask(taskId, "", { prompt: "" }, "failed", "task not found"),
      status: "failed",
      urls: [],
      error: "task not found",
    };
  }
  if (task.status === "completed") {
    const urls = task.result_urls_json ? JSON.parse(task.result_urls_json) as string[] : [];
    return { task, status: "completed", urls };
  }
  if (task.status === "failed") {
    return { task, status: "failed", urls: [], error: task.error_message || "" };
  }
  // processing أو pending — حاول تحديثها
  if (!task.provider || !task.provider_task_id) {
    // لم يُربط بمزود بعد — حاول إعادة الإنشاء
    const model = findModel(task.model);
    if (!model) {
      return { task, status: "failed", urls: [], error: "model not found" };
    }
    const params = JSON.parse(task.params_json || "{}") as GenerationInput;
    // تهدئة ~45 ثانية — لكن get_task لا يملك توقيتًا مستمرًا، نكتفي بمحاولة واحدة
    return await runGeneration(model, params, { ...opts, waitSeconds: opts.waitSeconds ?? 30 });
  }
  // مهمة جارية مرتبطة بمزود — استعلم checkTask
  const providerId = task.provider as ProviderId;
  const provider = PROVIDERS[providerId];
  if (!provider) {
    return { task, status: "failed", urls: [], error: "unknown provider" };
  }
  // اجلب المفتاح الحالي
  const pool = await getKeyPool([providerId]);
  const currentKey = task.key_id ? pool.find((k) => k.id === task.key_id) : null;
  if (!currentKey) {
    // المفتاح تعطل — جرّب التالي في pool
    if (pool.length > 0) {
      const model = findModel(task.model);
      if (model) {
        const params = JSON.parse(task.params_json || "{}") as GenerationInput;
        return await runGeneration(model, params, { ...opts, waitSeconds: opts.waitSeconds ?? 30 });
      }
    }
    return { task, status: "processing", urls: [] };
  }
  try {
    const r = await provider.checkTask(currentKey.api_key, task.provider_task_id);
    if (r.status === "completed" && r.urls && r.urls.length > 0) {
      await updateTask(taskId, {
        status: "completed",
        progress: 100,
        result_urls_json: JSON.stringify(r.urls),
        error_message: null,
      });
      return { task: (await getTask(taskId))!, status: "completed", urls: r.urls };
    }
    if (r.status === "failed") {
      const msg = r.error || "task failed";
      if (looksLikeKeyOrBalanceError(msg)) {
        // أعد على مفتاح آخر
        const model = findModel(task.model);
        if (model) {
          const params = JSON.parse(task.params_json || "{}") as GenerationInput;
          return await runGeneration(model, params, { ...opts, waitSeconds: opts.waitSeconds ?? 30 });
        }
      }
      await updateTask(taskId, { status: "failed", error_message: msg });
      return { task: (await getTask(taskId))!, status: "failed", urls: [], error: msg };
    }
    // processing
    const progress = r.progress !== undefined ? Math.max(task.progress, r.progress) : task.progress;
    await updateTask(taskId, { status: "processing", progress });
    return { task: (await getTask(taskId))!, status: "processing", urls: [] };
  } catch (err) {
    const cls = classifyProviderError(err);
    const errMsg = err instanceof Error ? err.message : String(err);
    if (cls === "disabled" || cls === "exhausted" || cls === "provider") {
      // أعد على مفتاح آخر
      const model = findModel(task.model);
      if (model) {
        const params = JSON.parse(task.params_json || "{}") as GenerationInput;
        return await runGeneration(model, params, { ...opts, waitSeconds: opts.waitSeconds ?? 30 });
      }
    }
    if (cls === "params") {
      await updateTask(taskId, { status: "failed", error_message: errMsg });
      return { task: (await getTask(taskId))!, status: "failed", urls: [], error: errMsg };
    }
    // temporary — ابقِ processing
    return { task, status: "processing", urls: [] };
  }
}
