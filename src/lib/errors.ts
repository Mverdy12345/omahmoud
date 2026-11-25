/** أخطاء المزود الموحدة + تصنيفها وفقًا للجدول 4.2 */

export type ErrorClass =
  | "disabled" // 401/403 — مفتاح مرفوض → تعطيل تلقائي
  | "exhausted" // 402 أو رسالة نفاد رصيد (حتى لو بحالة 400) → تبقى في القاعدة
  | "provider" // موديل غير مدعوم → انتقل للتالي
  | "params" // 400/422 معطيات الطلب → توقف فوري (لا تبديل مفاتيح)
  | "temporary"; // 429، 5xx، شبكة، timeout → التالي الآن

export class ProviderError extends Error {
  status: number;
  body?: unknown;
  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.body = body;
  }
}

/** أنماط رسائل نفاد الرصيد (افحصها قبل 400 — بعض المزودين يرسلونها بـ 400) */
const EXHAUSTED_PATTERNS = [
  "insufficient",
  "quota",
  "balance",
  "credit",
  "out of credits",
  "exhausted",
  "充值",
  "no credit",
  "billing",
  "payment required",
];

const DISABLED_PATTERNS = [
  "invalid api key",
  "invalid_api_key",
  "unauthorized",
  "forbidden",
  "authentication",
  "auth failed",
  "bad api key",
  "wrong api key",
];

const PROVIDER_PATTERNS = [
  "model not found",
  "unsupported model",
  "unknown model",
  "no such model",
];

const TEMPORARY_PATTERNS = [
  "rate limit",
  "rate_limit",
  "too many requests",
  "timeout",
  "timed out",
  "service unavailable",
  "internal server error",
  "bad gateway",
  "upstream",
];

function matchesAny(text: string, patterns: string[]): boolean {
  const lower = (text || "").toLowerCase();
  return patterns.some((p) => lower.includes(p));
}

/**
 * تصنيف خطأ المزود إلى إحدى الفئات الخمس.
 * الترتيب مهم: exhausted قبل params لأن بعض المزودين يرسلون نفاد الرصيد بـ 400.
 */
export function classifyProviderError(err: unknown): ErrorClass {
  // خطأ شبكة/timeout
  if (err instanceof Error) {
    const name = err.name || "";
    const msg = err.message || "";
    if (
      name === "AbortError" ||
      name === "TimeoutError" ||
      name === "FetchError" ||
      name === "TypeError" ||
      /fetch failed|network|econnreset|enotfound|etimedout|socket hang up/i.test(msg)
    ) {
      return "temporary";
    }
  }

  let status = 0;
  let message = "";
  if (err instanceof ProviderError) {
    status = err.status || 0;
    message = err.message || "";
  } else if (err instanceof Error) {
    message = err.message;
  } else if (typeof err === "string") {
    message = err;
  }

  // 1) نفاد رصيد (افحص النمط أولًا حتى لو الحالة 400)
  if (matchesAny(message, EXHAUSTED_PATTERNS) || status === 402) {
    return "exhausted";
  }
  // 2) مفتاح غير صالح
  if (status === 401 || status === 403 || matchesAny(message, DISABLED_PATTERNS)) {
    return "disabled";
  }
  // 3) موديل غير مدعوم
  if (matchesAny(message, PROVIDER_PATTERNS)) {
    return "provider";
  }
  // 4) مؤقت
  if (status === 429 || status >= 500 || matchesAny(message, TEMPORARY_PATTERNS)) {
    return "temporary";
  }
  // 5) معطيات الطلب (400/422)
  if (status === 400 || status === 422 || status === 404) {
    return "params";
  }

  // افتراضيًا: معطيات (لا تبديل)
  return "params";
}

/** هل هذا الفئة تستدعي التبديل للمفتاح التالي؟ */
export function shouldSwitchKey(cls: ErrorClass): boolean {
  return cls === "disabled" || cls === "exhausted" || cls === "provider" || cls === "temporary";
}

/** هل الفئة تستدعي تعطيل المفتاح في القاعدة؟ */
export function shouldDisableKey(cls: ErrorClass): boolean {
  return cls === "disabled";
}

/** هل الفئة تستدعي تعليم المفتاح مستنزفًا في القاعدة؟ */
export function shouldMarkExhausted(cls: ErrorClass): boolean {
  return cls === "exhausted";
}
