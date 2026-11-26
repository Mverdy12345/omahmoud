import { NextRequest } from "next/server";
import { getClientIp, isRedirectUriRegistered, withCors, corsPreflightResponse } from "@/lib/oauth";
import { getClient, insertAuthCode, recordLoginAttempt, isLoginBlocked } from "@/lib/oauth-store";
import { ensureSchema } from "@/lib/turso";
import { generateAuthCode } from "@/lib/oauth";

/**
 * GET /oauth/authorize — نقطة التفويض (OAuth 2.1 Authorization Code + PKCE).
 * تعرض صفحة HTML فيها:
 *  - اسم العميل والـredirect_uri
 *  - نموذج إدخال كلمة مرور المالك (OWNER_PASSWORD)
 *  - حقول مخفية بكل معطيات الطلب (client_id, redirect_uri, code_challenge, state, scope)
 *
 * القيود:
 *  - client_id يجب أن يكون مسجّلًا عبر /oauth/register
 *  - redirect_uri يجب أن يكون exact match لأحد المسجّلين
 *  - code_challenge و code_challenge_method=S256 إلزاميان
 *
 * POST يعالج تسجيل الدخول وإصدار الكود.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function OPTIONS() {
  return corsPreflightResponse();
}

function errRedirect(redirectUri: string, state: string | null, error: string, desc: string): Response {
  const u = new URL(redirectUri);
  u.searchParams.set("error", error);
  if (desc) u.searchParams.set("error_description", desc);
  if (state) u.searchParams.set("state", state);
  return new Response(null, { status: 302, headers: { Location: u.toString() } });
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const response_type = url.searchParams.get("response_type");
  const client_id = url.searchParams.get("client_id") || "";
  const redirect_uri = url.searchParams.get("redirect_uri") || "";
  const code_challenge = url.searchParams.get("code_challenge") || "";
  const code_challenge_method = url.searchParams.get("code_challenge_method") || "";
  const state = url.searchParams.get("state");
  const scope = url.searchParams.get("scope") || "mcp:tools";

  // تحقق من المعطيات
  if (response_type !== "code") {
    return new Response("invalid_request: response_type must be 'code'", { status: 400 });
  }
  if (!client_id || !redirect_uri || !code_challenge) {
    return new Response("invalid_request: missing client_id, redirect_uri, or code_challenge", { status: 400 });
  }
  if (code_challenge_method !== "S256") {
    return new Response("invalid_request: code_challenge_method must be S256", { status: 400 });
  }

  try {
    await ensureSchema();
  } catch (err) {
    console.error("[oauth/authorize] ensureSchema failed:", err);
    return new Response("server_error", { status: 500 });
  }

  // تحقق من العميل
  const client = await getClient(client_id);
  if (!client) {
    return new Response("invalid_client: unknown client_id", { status: 400 });
  }
  if (!isRedirectUriRegistered(redirect_uri, client.redirect_uris)) {
    return new Response("invalid_request: redirect_uri not registered", { status: 400 });
  }

  // اعرض صفحة تسجيل الدخول
  const html = renderLoginPage({
    clientName: client.client_name || client_id,
    redirectUri: redirect_uri,
    clientId: client_id,
    codeChallenge: code_challenge,
    codeChallengeMethod: code_challenge_method,
    state: state || "",
    scope,
  });

  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function POST(req: NextRequest) {
  const contentType = req.headers.get("content-type") || "";
  if (!contentType.includes("application/x-www-form-urlencoded")) {
    return new Response("unsupported_media_type", { status: 415 });
  }

  const form = new URLSearchParams(await req.text());
  const password = form.get("password") || "";
  const client_id = form.get("client_id") || "";
  const redirect_uri = form.get("redirect_uri") || "";
  const code_challenge = form.get("code_challenge") || "";
  const code_challenge_method = form.get("code_challenge_method") || "";
  const state = form.get("state") || "";
  const scope = form.get("scope") || "mcp:tools";

  // التحقق من العميل و redirect_uri مرة أخرى
  const client = await getClient(client_id);
  if (!client || !isRedirectUriRegistered(redirect_uri, client.redirect_uris)) {
    return new Response("invalid_client or redirect_uri", { status: 400 });
  }

  // معدل التحميل
  const ip = getClientIp(req.headers);
  const { blocked, remaining } = await isLoginBlocked(ip);
  if (blocked) {
    await recordLoginAttempt(ip, false);
    return new Response(renderLoginPage({
      clientName: client.client_name || client_id,
      redirectUri: redirect_uri,
      clientId: client_id,
      codeChallenge: code_challenge,
      codeChallengeMethod: code_challenge_method,
      state,
      scope,
      error: "تم تجاوز عدد محاولات الدخول المسموح. حاول بعد 15 دقيقة.",
      blockRemaining: 0,
    }), { status: 429, headers: { "Content-Type": "text/html; charset=utf-8" } });
  }

  // تحقق من كلمة المرور بمقارنة زمنية ثابتة
  const ownerPassword = process.env.OWNER_PASSWORD;
  if (!ownerPassword) {
    // إن لم يُضبط OWNER_PASSWORD، ارفض بأمان
    await recordLoginAttempt(ip, false);
    return new Response("server_error: owner password not configured", { status: 500 });
  }

  const { timingSafeEqualString } = await import("@/lib/oauth");
  const ok = timingSafeEqualString(password, ownerPassword);

  if (!ok) {
    await recordLoginAttempt(ip, false);
    return new Response(renderLoginPage({
      clientName: client.client_name || client_id,
      redirectUri: redirect_uri,
      clientId: client_id,
      codeChallenge: code_challenge,
      codeChallengeMethod: code_challenge_method,
      state,
      scope,
      error: "كلمة المرور غير صحيحة.",
      blockRemaining: remaining - 1,
    }), { status: 401, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }

  // نجح الدخول
  await recordLoginAttempt(ip, true);

  // إصدار كود تفويض
  const code = generateAuthCode();
  await insertAuthCode({
    code,
    client_id,
    redirect_uri: redirect_uri,
    scope,
    code_challenge,
    code_challenge_method,
  });

  // إعادة توجيه إلى redirect_uri مع code و state
  const u = new URL(redirect_uri);
  u.searchParams.set("code", code);
  if (state) u.searchParams.set("state", state);
  return new Response(null, {
    status: 302,
    headers: { Location: u.toString(), "Cache-Control": "no-store" },
  });
}

/** صفحة تسجيل الدخول HTML — RTL عربية */
function renderLoginPage(opts: {
  clientName: string;
  redirectUri: string;
  clientId: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  state: string;
  scope: string;
  error?: string;
  blockRemaining?: number;
}): string {
  const { clientName, redirectUri, clientId, codeChallenge, codeChallengeMethod, state, scope, error, blockRemaining } = opts;
  const warn = blockRemaining !== undefined && blockRemaining <= 2 && blockRemaining > 0
    ? `<div class="warn">⚠️ متبقّي ${blockRemaining} محاولة قبل الحظر.</div>`
    : "";
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>تفويض عميل MCP</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: "Segoe UI", "Cairo", system-ui, sans-serif;
    background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%);
    min-height: 100vh; display: flex; align-items: center; justify-content: center;
    padding: 1rem;
  }
  .card {
    background: #fff; border-radius: 12px; padding: 2rem; max-width: 420px; width: 100%;
    box-shadow: 0 20px 60px rgba(0,0,0,0.3);
  }
  h1 { font-size: 1.25rem; color: #0f172a; margin-bottom: 0.25rem; }
  .sub { color: #64748b; font-size: 0.85rem; margin-bottom: 1.5rem; }
  .info { background: #f1f5f9; border-radius: 8px; padding: 0.75rem; margin-bottom: 1.25rem; font-size: 0.8rem; }
  .info div { margin: 0.25rem 0; }
  .info strong { color: #334155; }
  label { display: block; font-size: 0.85rem; color: #334155; margin-bottom: 0.4rem; font-weight: 600; }
  input[type="password"] {
    width: 100%; padding: 0.7rem 0.9rem; border: 1px solid #cbd5e1; border-radius: 8px;
    font-size: 1rem; outline: none; transition: border-color 0.15s;
  }
  input[type="password"]:focus { border-color: #6366f1; }
  button {
    width: 100%; margin-top: 1rem; padding: 0.75rem; background: #6366f1; color: #fff;
    border: none; border-radius: 8px; font-size: 1rem; font-weight: 600; cursor: pointer;
    transition: background 0.15s;
  }
  button:hover { background: #4f46e5; }
  .err { background: #fef2f2; color: #dc2626; border: 1px solid #fecaca; border-radius: 8px; padding: 0.6rem; font-size: 0.8rem; margin-bottom: 1rem; }
  .warn { background: #fffbeb; color: #b45309; border: 1px solid #fde68a; border-radius: 8px; padding: 0.5rem; font-size: 0.75rem; margin-top: 0.75rem; }
  .url { word-break: break-all; direction: ltr; text-align: left; font-family: monospace; font-size: 0.75rem; color: #64748b; }
</style>
</head>
<body>
  <form class="card" method="POST" action="/oauth/authorize">
    <h1>تفويض «${escapeHtml(clientName)}»</h1>
    <p class="sub">هذا العميل يطلب الوصول إلى خادم MCP لتوليد الوسائط.</p>

    <div class="info">
      <div><strong>العميل:</strong> <span class="url">${escapeHtml(clientId)}</span></div>
      <div><strong>إعادة التوجيه:</strong> <span class="url">${escapeHtml(redirectUri)}</span></div>
      <div><strong>الصلاحيات:</strong> ${escapeHtml(scope)}</div>
    </div>

    ${error ? `<div class="err">${escapeHtml(error)}</div>` : ""}
    ${warn}

    <label for="password">كلمة مرور المالك</label>
    <input type="password" id="password" name="password" required autofocus autocomplete="current-password">

    <!-- حقول مخفية بمعطيات OAuth -->
    <input type="hidden" name="client_id" value="${escapeHtml(clientId)}">
    <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}">
    <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}">
    <input type="hidden" name="code_challenge_method" value="${escapeHtml(codeChallengeMethod)}">
    <input type="hidden" name="state" value="${escapeHtml(state)}">
    <input type="hidden" name="scope" value="${escapeHtml(scope)}">

    <button type="submit">تسجيل الدخول والتفويض</button>
  </form>
</body>
</html>`;
}

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
