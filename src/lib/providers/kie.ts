import { ProviderError } from "../errors";
import { safeJsonParse } from "../utils";
import type {
  ProviderAdapter,
  ProviderInput,
  CreateTaskResult,
  CheckTaskResult,
  ProviderImageInput,
} from "./index";

/**
 * مزود kie.ai — Jobs API الموحد.
 *
 * POST https://api.kie.ai/api/v1/jobs/createTask
 *   Authorization: Bearer <key>
 *   { "model": "<providerModel>", "input": { ... } }
 *   → { "code": 200, "data": { "taskId": "..." } }
 *
 * GET https://api.kie.ai/api/v1/jobs/recordInfo?taskId=<id>
 *   → { "code": 200, "data": {
 *        "state": "waiting|queuing|generating|success|fail",
 *        "resultJson": "{\"resultUrls\":[\"https://...\"]}",   // نص JSON داخل JSON
 *        "failMsg": "..."
 *      } }
 *
 * (انتبه: resultJson نص يحتاج JSON.parse ثانيًا.)
 */

const KIE_BASE = "https://api.kie.ai";

interface KieCreateResp {
  code?: number;
  msg?: string;
  message?: string;
  data?: { taskId?: string } | null;
}

interface KieRecordResp {
  code?: number;
  msg?: string;
  message?: string;
  data?: {
    state?: string;
    status?: string;
    resultJson?: string | object | null;
    failMsg?: string;
    errorMessage?: string;
    progress?: number;
  } | null;
}

export const kieProvider: ProviderAdapter = {
  id: "kie",

  async createTask(key: string, model: string, input: ProviderInput): Promise<CreateTaskResult> {
    const body = { model, input };
    const resp = await fetch(`${KIE_BASE}/api/v1/jobs/createTask`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });

    const text = await resp.text();
    let json: KieCreateResp | null = null;
    try {
      json = JSON.parse(text) as KieCreateResp;
    } catch {
      // استجابة غير JSON
    }

    if (!resp.ok) {
      const msg = json?.msg || json?.message || text || `HTTP ${resp.status}`;
      throw new ProviderError(resp.status, msg, text);
    }

    // حتى مع 200 يجب فحص code
    if (json && json.code !== undefined && json.code !== 200) {
      const msg = json.msg || json.message || `kie code ${json.code}`;
      // كثيرًا ما يرسلون نفاد الرصيد بـ code غير 200 لكن HTTP 200
      throw new ProviderError(resp.status, String(msg), text);
    }

    const taskId = json?.data?.taskId;
    if (!taskId) {
      throw new ProviderError(resp.status, "kie: missing taskId in response", text);
    }
    return { providerTaskId: taskId };
  },

  async checkTask(key: string, providerTaskId: string): Promise<CheckTaskResult> {
    const url = `${KIE_BASE}/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(providerTaskId)}`;
    const resp = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(20_000),
    });

    const text = await resp.text();
    let json: KieRecordResp | null = null;
    try {
      json = JSON.parse(text) as KieRecordResp;
    } catch {
      // non-JSON
    }

    if (!resp.ok) {
      const msg = json?.msg || json?.message || text || `HTTP ${resp.status}`;
      throw new ProviderError(resp.status, msg, text);
    }
    if (json && json.code !== undefined && json.code !== 200) {
      const msg = json.msg || json.message || `kie code ${json.code}`;
      throw new ProviderError(resp.status, String(msg), text);
    }

    const data = json?.data;
    const state = String(data?.state || data?.status || "").toLowerCase();
    const failMsg = data?.failMsg || data?.errorMessage || "";

    if (state === "success" || state === "completed" || state === "complete" || state === "succeeded") {
      // resultJson نص — نحلله مرتين
      const resultUrls = extractUrls(data?.resultJson);
      if (resultUrls.length === 0) {
        return { status: "failed", error: "kie: success state but no resultUrls" };
      }
      return { status: "completed", urls: resultUrls, progress: 100 };
    }

    if (state === "fail" || state === "failed" || state === "error") {
      // فشل — نميّز بين فشل مفتاح/رصيد وفشل حقيقي
      const msg = String(failMsg || "kie task failed");
      // رمي ProviderError ليُصنَّف لاحقًا: قد يكون exhausted أو params
      throw new ProviderError(500, msg, text);
    }

    // waiting | queuing | generating → processing
    const progress = data?.progress !== undefined ? Math.min(99, Math.max(0, Math.round(Number(data.progress)))) : undefined;
    return { status: "processing", progress };
  },
};

/** استخراج روابط النتائج من resultJson (نص JSON داخل JSON) */
function extractUrls(resultJson: string | object | null | undefined): string[] {
  if (!resultJson) return [];
  let parsed: unknown = resultJson;
  if (typeof resultJson === "string") {
    parsed = safeJsonParse<unknown>(resultJson, null);
    if (!parsed) return [];
  }
  // أشكال متوقعة:
  //  { "resultUrls": ["https://..."] }
  //  { "result_urls": [...] }
  //  { "urls": [...] }
  //  [ "https://..." ]  (مصفوفة مباشرة)
  //  { "result": { "urls": [...] } }
  if (Array.isArray(parsed)) {
    return parsed.filter((x) => typeof x === "string") as string[];
  }
  if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    for (const k of ["resultUrls", "result_urls", "urls", "images", "videos", "results"]) {
      const v = obj[k];
      if (Array.isArray(v)) {
        return v.filter((x) => typeof x === "string") as string[];
      }
      if (v && typeof v === "object") {
        const inner = (v as Record<string, unknown>).urls;
        if (Array.isArray(inner)) return inner.filter((x) => typeof x === "string") as string[];
      }
    }
    // قد يكون الناتج رابطًا مباشرًا
    for (const k of ["url", "videoUrl", "imageUrl", "downloadUrl"]) {
      const v = obj[k];
      if (typeof v === "string") return [v];
    }
  }
  return [];
}

export async function kieCreateImageSync(_key: string, _input: ProviderImageInput): Promise<{ urls: string[] }> {
  // kie.ai لا يدعم الصور المتزامنة — يجب استخدام createTask + checkTask
  throw new ProviderError(501, "kie.ai does not support synchronous image generation");
}
