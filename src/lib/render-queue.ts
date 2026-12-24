/**
 * طابور الرندر — إطلاق GitHub Actions workflow عبر repository_dispatch.
 *
 * آلية التشغيل:
 *   POST https://api.github.com/repos/{owner}/{repo}/dispatches
 *   { "event_type": "render_job", "client_payload": { "job_id": "..." } }
 *
 * مبدأ إلزامي: الـpayload يحمل معرف المهمة فقط — كل تفاصيل المهمة (نصوص/خيارات)
 * يقرأها الـworker من Turso بنفسه. لا أسرار في الكود — التوكن من البيئة:
 * - GH_DISPATCH_TOKEN: GitHub PAT بصلاحية contents:write على هذا الريبو
 * - GITHUB_REPO:       "owner/repo" (افتراضي Mverdy12345/omahmoud)
 */

const DEFAULT_REPO = "Mverdy12345/omahmoud";
const DISPATCH_TIMEOUT_MS = 15_000;

export interface DispatchResult {
  ok: boolean;
  /** رسالة عربية واضحة عند الفشل (تظهر للعميل عبر الأداة) */
  error?: string;
}

export function githubRepo(): string {
  return process.env.GITHUB_REPO?.trim() || DEFAULT_REPO;
}

export function dispatchConfigured(): boolean {
  return Boolean(process.env.GH_DISPATCH_TOKEN?.trim());
}

/** إطلاق الوركفلو لمهمة موجودة مسبقًا في Turso */
export async function dispatchRenderJob(jobId: string): Promise<DispatchResult> {
  const token = process.env.GH_DISPATCH_TOKEN?.trim();
  if (!token) {
    return {
      ok: false,
      error:
        "GH_DISPATCH_TOKEN غير مُهيأ على الخادم — المهمة مسجلة في قائمة الانتظار لكن لن تبدأ حتى إضافة التوكن في Vercel. " +
        "أضف GitHub PAT بصلاحية contents:write على الريبو كمتغير بيئة GH_DISPATCH_TOKEN ثم أعد النداء أو أعد إطلاق المهمة.",
    };
  }

  const repo = githubRepo();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISPATCH_TIMEOUT_MS);

  try {
    const resp = await fetch(`https://api.github.com/repos/${repo}/dispatches`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "omahmoud-pipeline",
      },
      signal: controller.signal,
      body: JSON.stringify({
        event_type: "render_job",
        client_payload: { job_id: jobId },
      }),
    });

    if (resp.status === 204) return { ok: true };

    // 422 = لا وركفلو مطابق على الفرع الافتراضي (غالبًا الوركفلو لم يُدفع بعد)
    const detail = await resp.text().catch(() => "");
    return {
      ok: false,
      error:
        `فشل إطلاق الوركفلو (HTTP ${resp.status}). ` +
        (resp.status === 422
          ? "تأكد أن .github/workflows/render.yml مرفوع على الفرع الافتراضي للريبو."
          : detail.slice(0, 300) || "راجع صلاحية GH_DISPATCH_TOKEN."),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `تعذر الاتصال بـGitHub API: ${msg}` };
  } finally {
    clearTimeout(timer);
  }
}
