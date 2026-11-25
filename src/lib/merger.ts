import { shortId, nowIso } from "./utils";

/**
 * عميل خدمة الدمج v2.
 * العنوان من MERGER_API_BASE (الافتراضي نفس التطبيق http://localhost:3000).
 * بلا مفاتيح أو توثيق. المخرجات MP4 (H.264 + AAC) حتى 1080p CRF 18.
 *
 * القيود: 10 مقاطع كحد أقصى، 200MB لكل مصدر، 150MB للناتج، 600 ثانية مجموع مدد.
 */

export interface MergeJobCreate {
  jobId: string;
  status: string;
  statusUrl: string;
  processUrl: string;
  expiresAt?: string;
}

export interface MergeJobStatus {
  status: string;
  progress: number;
  videoUrl?: string | null;
  downloadUrl?: string | null;
  error?: string | null;
  size?: number | null;
  duration?: number | null;
  resolution?: string | null;
  expiresAt?: string | null;
}

const DEFAULT_TIMEOUT = 300_000; // 5 دقائق — تنفيذ الدمج قد يستغرق وقتًا

function baseUrl(): string {
  return (process.env.MERGER_API_BASE || "http://localhost:3000").replace(/\/$/, "");
}

/** إنشاء مهمة دمج جديدة — POST /api/jobs */
export async function createMergeJob(videos: string[]): Promise<MergeJobCreate & { raw: unknown }> {
  const url = `${baseUrl()}/api/jobs`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ videos }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await resp.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON
  }
  if (!resp.ok) {
    throw new Error(`createMergeJob HTTP ${resp.status}: ${typeof json === "object" ? json?.error || text : text}`);
  }
  const jobId = String(json?.jobId || json?.jobId || shortId());
  return {
    jobId,
    status: String(json?.status || "queued"),
    statusUrl: json?.statusUrl || `${baseUrl()}/api/jobs/${jobId}`,
    processUrl: json?.processUrl || `${baseUrl()}/api/jobs/${jobId}/process`,
    expiresAt: json?.expiresAt,
    raw: json,
  };
}

/** استعلام حالة — GET /api/jobs/{id} */
export async function getMergeJob(jobId: string): Promise<MergeJobStatus & { raw: unknown }> {
  const url = `${baseUrl()}/api/jobs/${encodeURIComponent(jobId)}`;
  const resp = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await resp.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON
  }
  // 404 = فشل نهائي (الحذف أو انتهاء الصلاحية)
  if (resp.status === 404) {
    return {
      status: "failed",
      progress: 0,
      error: "مهمة الدمج غير موجودة في الخدمة (حُذفت أو انتهت صلاحيتها بعد 24 ساعة)",
      raw: null,
    };
  }
  if (!resp.ok) {
    // 4xx/5xx مع جسم error = فشل حتمي
    const err = typeof json === "object" ? json?.error || text : text;
    return {
      status: "failed",
      progress: 0,
      error: String(err || `HTTP ${resp.status}`),
      raw: json,
    };
  }
  // قد يرد الجسم فيه error بدون status → عاملها failed فورًا
  if (json && json.error && !json.status) {
    return { status: "failed", progress: 0, error: String(json.error), raw: json };
  }
  const status = normalizeStatus(String(json?.status || ""));
  let progress = Number(json?.progress ?? 0);
  if (!isNaN(progress) && progress > 0 && progress < 1) progress = Math.round(progress * 100);
  const jobIdFromJson = String(json?.jobId || jobId);
  const videoUrl = json?.videoUrl || (status === "done" ? `${baseUrl()}/api/jobs/${jobIdFromJson}/video` : null);
  const downloadUrl = json?.downloadUrl || (status === "done" ? `${baseUrl()}/api/jobs/${jobIdFromJson}/video?download=1` : null);
  return {
    status,
    progress,
    videoUrl: videoUrl || null,
    downloadUrl: downloadUrl || null,
    error: json?.error || null,
    size: json?.size ?? null,
    duration: json?.duration ?? null,
    resolution: json?.resolution || null,
    expiresAt: json?.expiresAt || null,
    raw: json,
  };
}

/** تنفيذ الدمج — POST /api/jobs/{id}/process (blocking ~10-15 ثانية) */
export async function processMergeJob(jobId: string): Promise<MergeJobStatus & { raw: unknown }> {
  const url = `${baseUrl()}/api/jobs/${encodeURIComponent(jobId)}/process`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT),
  });
  const text = await resp.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON
  }
  if (!resp.ok) {
    const err = typeof json === "object" ? json?.error || text : text;
    return {
      status: "failed",
      progress: 0,
      error: String(err || `HTTP ${resp.status}`),
      raw: json,
    };
  }
  if (json && json.error && !json.status) {
    return { status: "failed", progress: 0, error: String(json.error), raw: json };
  }
  const status = normalizeStatus(String(json?.status || ""));
  let progress = Number(json?.progress ?? 0);
  if (!isNaN(progress) && progress > 0 && progress < 1) progress = Math.round(progress * 100);
  const jobIdFromJson = String(json?.jobId || jobId);
  const videoUrl = json?.videoUrl || (status === "done" ? `${baseUrl()}/api/jobs/${jobIdFromJson}/video` : null);
  const downloadUrl = json?.downloadUrl || (status === "done" ? `${baseUrl()}/api/jobs/${jobIdFromJson}/video?download=1` : null);
  return {
    status,
    progress,
    videoUrl: videoUrl || null,
    downloadUrl: downloadUrl || null,
    error: json?.error || null,
    size: json?.size ?? null,
    duration: json?.duration ?? null,
    resolution: json?.resolution || null,
    expiresAt: json?.expiresAt || null,
    raw: json,
  };
}

/** حذف مهمة دمج — DELETE /api/jobs/{id} */
export async function deleteMergeJob(jobId: string): Promise<void> {
  const url = `${baseUrl()}/api/jobs/${encodeURIComponent(jobId)}`;
  try {
    await fetch(url, { method: "DELETE", signal: AbortSignal.timeout(10_000) });
  } catch {
    // تجاهل أخطاء الحذف
  }
}

/** فحص جهوزية خدمة الدمج — GET /api/config بمهلة 4 ثوانٍ */
export async function mergerHealth(): Promise<{ healthy: boolean; base: string; raw?: unknown }> {
  const base = baseUrl();
  try {
    const resp = await fetch(`${base}/api/config`, {
      method: "GET",
      signal: AbortSignal.timeout(4000),
    });
    if (!resp.ok) return { healthy: false, base };
    const json = await resp.json().catch(() => null);
    return { healthy: true, base, raw: json };
  } catch {
    return { healthy: false, base };
  }
}

function normalizeStatus(s: string): string {
  const lower = (s || "").toLowerCase();
  if (["done", "completed", "complete", "success", "succeeded", "finished"].includes(lower)) return "done";
  if (["error", "failed", "failure", "cancelled", "canceled"].includes(lower)) return "failed";
  if (["processing", "generating"].includes(lower)) return "processing";
  if (["queued", "waiting", "queuing", "uploading", "pending"].includes(lower)) return "queued";
  return lower || "queued";
}

export { nowIso };
