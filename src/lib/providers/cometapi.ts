import { ProviderError } from "../errors";
import { safeJsonParse } from "../utils";
import type {
  ProviderAdapter,
  ProviderInput,
  ProviderImageInput,
  CreateTaskResult,
  CheckTaskResult,
} from "./index";

/**
 * مزود CometAPI (stub أساسي).
 * صور متزامنة عبر نقطة images المتوافقة مع OpenAI، والفيديو عبر نقطة المهام غير المتزامنة.
 *
 * ملاحظة: هذا تنفيذ مبدئي — يتبع نفس نمط kie.ai تقريبًا لكن قد يختلف الشكل.
 * عند تفعيل مفاتيح CometAPI حقيقية يجب التحقق من توثيق api.cometapi.com.
 */

const COMET_BASE = process.env.COMETAPI_BASE || "https://api.cometapi.com";

interface CometImageResp {
  data?: Array<{ url?: string; b64_json?: string }>;
  error?: { message?: string } | string;
}

interface CometTaskResp {
  id?: string;
  task_id?: string;
  taskId?: string;
  error?: { message?: string } | string;
}

interface CometStatusResp {
  status?: string;
  state?: string;
  output?: string | string[] | { url?: string; urls?: string[] };
  result?: string | string[] | { url?: string; urls?: string[] };
  error?: { message?: string } | string;
  progress?: number;
}

export const cometapiProvider: ProviderAdapter = {
  id: "cometapi",

  async createTask(key: string, model: string, input: ProviderInput): Promise<CreateTaskResult> {
    const body = { model, input };
    const resp = await fetch(`${COMET_BASE}/v1/tasks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await resp.text();
    let json: CometTaskResp | null = null;
    try {
      json = JSON.parse(text) as CometTaskResp;
    } catch {
      // ignore
    }
    if (!resp.ok) {
      const err = json?.error;
      const msg = typeof err === "string" ? err : err?.message || `HTTP ${resp.status}`;
      throw new ProviderError(resp.status, msg, text);
    }
    const id = json?.id || json?.task_id || json?.taskId;
    if (!id) {
      throw new ProviderError(resp.status, "cometapi: missing task id", text);
    }
    return { providerTaskId: id };
  },

  async createImageSync(key: string, input: ProviderImageInput): Promise<{ urls: string[] }> {
    const body = {
      model: input.model,
      prompt: input.prompt,
      n: 1,
      size: resolutionToSize(input.resolution),
    };
    const resp = await fetch(`${COMET_BASE}/v1/images/generations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await resp.text();
    let json: CometImageResp | null = null;
    try {
      json = JSON.parse(text) as CometImageResp;
    } catch {
      // ignore
    }
    if (!resp.ok) {
      const err = json?.error;
      const msg = typeof err === "string" ? err : err?.message || `HTTP ${resp.status}`;
      throw new ProviderError(resp.status, msg, text);
    }
    const urls: string[] = [];
    for (const d of json?.data || []) {
      if (d.url) urls.push(d.url);
    }
    if (urls.length === 0) {
      throw new ProviderError(resp.status, "cometapi: no image url in response", text);
    }
    return { urls };
  },

  async checkTask(key: string, providerTaskId: string): Promise<CheckTaskResult> {
    const url = `${COMET_BASE}/v1/tasks/${encodeURIComponent(providerTaskId)}`;
    const resp = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(20_000),
    });
    const text = await resp.text();
    let json: CometStatusResp | null = null;
    try {
      json = JSON.parse(text) as CometStatusResp;
    } catch {
      // ignore
    }
    if (!resp.ok) {
      const err = json?.error;
      const msg = typeof err === "string" ? err : err?.message || `HTTP ${resp.status}`;
      throw new ProviderError(resp.status, msg, text);
    }
    const state = String(json?.status || json?.state || "").toLowerCase();
    if (["succeeded", "success", "completed", "complete", "done"].includes(state)) {
      const urls = extractUrls(json?.output || json?.result);
      if (urls.length === 0) return { status: "failed", error: "cometapi: completed but no urls" };
      return { status: "completed", urls, progress: 100 };
    }
    if (["failed", "fail", "error", "cancelled", "canceled"].includes(state)) {
      const err = json?.error;
      const msg = typeof err === "string" ? err : err?.message || "cometapi task failed";
      throw new ProviderError(500, msg, text);
    }
    const progress = json?.progress !== undefined ? Math.min(99, Math.max(0, Math.round(Number(json.progress)))) : undefined;
    return { status: "processing", progress };
  },
};

function resolutionToSize(res?: string): string {
  if (!res) return "1024x1024";
  const r = res.toLowerCase();
  if (r === "1k") return "1024x1024";
  if (r === "2k") return "2048x2048";
  if (r === "4k") return "4096x4096";
  return "1024x1024";
}

function extractUrls(raw: string | string[] | { url?: string; urls?: string[] } | undefined): string[] {
  if (!raw) return [];
  if (typeof raw === "string") {
    // قد يكون رابطًا مباشرًا أو JSON
    const parsed = safeJsonParse<any>(raw, null);
    if (parsed && typeof parsed === "object") {
      return extractUrls(parsed);
    }
    if (/^https?:\/\//i.test(raw)) return [raw];
    return [];
  }
  if (Array.isArray(raw)) return raw.filter((x) => typeof x === "string") as string[];
  if (typeof raw === "object") {
    const obj = raw as { url?: string; urls?: string[] };
    if (obj.url) return [obj.url];
    if (Array.isArray(obj.urls)) return obj.urls.filter((x) => typeof x === "string") as string[];
  }
  return [];
}
