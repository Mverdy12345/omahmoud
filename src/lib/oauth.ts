/**
 * طبقة OAuth 2.1 — مساعدات أساسية.
 * - PKCE (S256) verification
 * - توليد توكنات عشوائية آمنة
 * - تجزئة (SHA-256) للتوكنات قبل التخزين
 * - مقارنة زمنية ثابتة (constant-time) للمقارنات الحساسة
 * - استخراج origin من الطلب لميتاداتا OAuth
 * - حدود ومعدلات
 *
 * قاعدة ذهبية: لا تُسجَّل الأسرار أبدًا، ولا تُخزَّن التوكنات بصيغتها الخام في القاعدة.
 */

import { createHash } from "crypto";

/** مدة صلاحية كود التفويض (10 دقائق) */
export const AUTH_CODE_TTL_SECONDS = 600;
/** مدة صلاحية access token (ساعة) */
export const ACCESS_TOKEN_TTL_SECONDS = 3600;
/** مدة صلاحية refresh token (30 يومًا) */
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 3600;

/** حد محاولات تسجيل الدخول الفاشلة قبل الحظر */
export const LOGIN_MAX_ATTEMPTS = 5;
/** نافذة عدّ المحاولات (15 دقيقة) */
export const LOGIN_WINDOW_SECONDS = 15 * 60;
/** مدة الحظر بعد تجاوز الحد (15 دقيقة) */
export const LOGIN_BLOCK_SECONDS = 15 * 60;

/** يُرجع timestamp ISO بصيغة UTC بعدد الثواني المعطى من الآن */
export function expiresAt(secondsFromNow: number): string {
  return new Date(Date.now() + secondsFromNow * 1000).toISOString();
}

/** هل انتهت صلاحية timestamp ISO؟ */
export function isExpired(iso: string): boolean {
  if (!iso) return true;
  const t = new Date(iso).getTime();
  if (isNaN(t)) return true;
  return t <= Date.now();
}

/**
 * تجزئة SHA-256 بصيغة hex — لتخزين التوكنات/الأكواد/المفاتيح السرية.
 * لا تُخزَّن التوكنات الخام في القاعدة إطلاقًا، بل تجزئتها.
 */
export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/**
 * مقارنة زمنية ثابتة لسلسلتين — تمنع هجمات التوقيت.
 * تعيد true إذا كانتا متطابقتين.
 */
export function timingSafeEqualString(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  // crypto.timingSafeEqual يتطلب نفس الطول
  return cryptoTimingSafeEqual(bufA, bufB);
}

// فصل استدعاء timingSafeEqual لمعالجة الاستيراد
import { timingSafeEqual as cryptoTimingSafeEqual } from "crypto";

/**
 * توليد توكن عشوائي آمن (URL-safe base64).
 * يستخدم crypto.getRandomValues أو crypto.randomBytes.
 */
export function generateOpaqueToken(byteLength = 32): string {
  const bytes = secureRandomBytes(byteLength);
  return base64UrlEncode(bytes);
}

/** توليد client_id عشوائي */
export function generateClientId(): string {
  return "client_" + generateOpaqueToken(16);
}

/** توليد client_secret عشوائي (للعملاء السريين إن لزم) */
export function generateClientSecret(): string {
  return "secret_" + generateOpaqueToken(32);
}

/** توليد كود تفويض عشوائي */
export function generateAuthCode(): string {
  return generateOpaqueToken(24);
}

/** تحويل بايتات إلى base64url (بدون padding، آمن للروابط) */
export function base64UrlEncode(bytes: Uint8Array): string {
  const buf = Buffer.from(bytes);
  return buf.toString("base64url");
}

/** بايتات عشوائية آمنة (Node crypto) */
function secureRandomBytes(length: number): Uint8Array {
  const g = (globalThis as { crypto?: Crypto }).crypto;
  if (g && typeof g.getRandomValues === "function") {
    const arr = new Uint8Array(length);
    g.getRandomValues(arr);
    return arr;
  }
  // fallback
  const { randomBytes } = require("crypto") as { randomBytes: (n: number) => Buffer };
  return new Uint8Array(randomBytes(length));
}

/**
 * تحقق من PKCE code_verifier مقابل code_challenge المخزّن.
 * S256: base64url(sha256(code_verifier)) === code_challenge
 */
export function verifyPkceS256(
  codeVerifier: string,
  storedChallenge: string
): boolean {
  if (!codeVerifier || !storedChallenge) return false;
  const hash = createHash("sha256").update(codeVerifier, "utf8").digest();
  const computed = hash.toString("base64url");
  return timingSafeEqualString(computed, storedChallenge);
}

/** استخراج عنوان الأصل (origin) من طلب Next.js أو Headers */
export function getOrigin(headersOrUrl: Headers | string | URL): string {
  let host: string | null = null;
  let proto: string | null = null;

  if (typeof headersOrUrl === "string" || headersOrUrl instanceof URL) {
    const u = typeof headersOrUrl === "string" ? new URL(headersOrUrl) : headersOrUrl;
    host = u.host;
    proto = u.protocol.replace(":", "");
  } else {
    // Vercel يضع x-forwarded-host و x-forwarded-proto
    host = headersOrUrl.get("x-forwarded-host") || headersOrUrl.get("host");
    proto = headersOrUrl.get("x-forwarded-proto") || "https";
  }

  if (!host) {
    // fallback من متغير بيئة إن ضُبط
    const issuer = process.env.OAUTH_ISSUER;
    if (issuer) return issuer.replace(/\/$/, "");
    return "http://localhost:3000";
  }

  return `${proto}://${host}`;
}

/** بناء عنوان URL الكامل لمسار معين بناءً على origin */
export function buildUrl(origin: string, path: string): string {
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${origin.replace(/\/$/, "")}${p}`;
}

/** ميتاداتا مورد محمي (RFC 9729) */
export function buildProtectedResourceMetadata(resourceUrl: string, authServerUrl: string) {
  return {
    resource: resourceUrl,
    authorization_servers: [authServerUrl],
    bearer_methods_supported: ["header"],
    resource_documentation: `${authServerUrl}/api/health`,
  };
}

/** ميتاداتا خادم التفويض (RFC 8414) */
export function buildAuthorizationServerMetadata(issuer: string) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    response_modes_supported: ["query"],
    scopes_supported: ["mcp:tools"],
    service_documentation: `${issuer}/api/health`,
    code_challenge_methods_required: ["S256"],
    require_pushed_authorization_requests: false,
    introspection_endpoint: `${issuer}/oauth/revoke`,
  };
}

/** استخراج عنوان IP للعميل (للـrate limiting) */
export function getClientIp(headers: Headers): string {
  return (
    headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    headers.get("x-real-ip") ||
    "unknown"
  );
}

/** تنظيف redirect_uri: يجب أن يكون http(s) وexact match لما سجّله العميل */
export function isValidRedirectUri(uri: string): boolean {
  try {
    const u = new URL(uri);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * نطاقات redirect_uri المسموح بها مسبقًا (ChatGPT + Claude connectors).
 * هذه نطاقات الـconnector الرسمية — تُقبل دائمًا حتى لو لم تُسجّل صراحةً.
 */
export const ALLOWED_REDIRECT_ORIGIN_PREFIXES = [
  "https://chatgpt.com/",
  "https://claude.ai/",
];

/** هل redirect_uri من نطاق connector رسمي (ChatGPT/Claude)؟ */
export function isConnectorRedirectUri(uri: string): boolean {
  if (!isValidRedirectUri(uri)) return false;
  return ALLOWED_REDIRECT_ORIGIN_PREFIXES.some((p) => uri.startsWith(p));
}

/**
 * هل redirect_uri ضمن القائمة المسجّلة أو من نطاق connector رسمي؟
 * - exact match للمسجّلة
 * - prefix match لـchatgpt.com/claude.ai (شامل مسارات callback الديناميكية)
 */
export function isRedirectUriRegistered(uri: string, registered: string[]): boolean {
  if (!isValidRedirectUri(uri)) return false;
  if (isConnectorRedirectUri(uri)) return true;
  return registered.some((r) => timingSafeEqualString(r, uri));
}

// ============ CORS ============

/** رؤوس CORS القياسية لكل مسارات OAuth و .well-known */
export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

/** إضافة رؤوس CORS إلى استجابة موجودة */
export function withCors<T extends Response>(resp: T): T {
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    resp.headers.set(k, v);
  }
  return resp;
}

/** استجابة preflight جاهزة (204 No Content) */
export function corsPreflightResponse(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

/** تحويل تاريخ ISO إلى Unix seconds (number) — لميتاداتا RFC 7591 */
export function isoToUnixSeconds(iso: string): number {
  if (!iso) return 0;
  const t = new Date(iso).getTime();
  if (isNaN(t)) return 0;
  return Math.floor(t / 1000);
}
