import { NextRequest, NextResponse } from "next/server";
import { ensureSchema } from "@/lib/turso";
import {
  getClient,
  consumeAuthCode,
  insertAccessToken,
  insertRefreshToken,
  consumeRefreshToken,
} from "@/lib/oauth-store";
import {
  sha256Hex,
  timingSafeEqualString,
  verifyPkceS256,
  generateOpaqueToken,
  withCors,
  corsPreflightResponse,
} from "@/lib/oauth";

/**
 * POST /oauth/token — نقطة إصدار التوكن.
 * يدعم:
 *  - grant_type=authorization_code: تبادل كود تفويض مقابل access+refresh tokens
 *  - grant_type=refresh_token: تجديد access token باستخدام refresh token
 *
 * المتطلبات:
 *  - Content-Type: application/x-www-form-urlencoded
 *  - token_type: "Bearer" في الاستجابة
 *  - expires_in: JSON number (ثوانٍ)
 *  - Cache-Control: no-store
 *
 * CORS: مفتوح + OPTIONS preflight.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface TokenForm {
  grant_type: string;
  code?: string;
  code_verifier?: string;
  redirect_uri?: string;
  client_id?: string;
  client_secret?: string;
  refresh_token?: string;
  scope?: string;
}

export async function OPTIONS() {
  return corsPreflightResponse();
}

export async function POST(req: NextRequest) {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[oauth/token] ensureSchema failed:", err);
    return tokenError("server_error", "database unavailable", 500);
  }

  const contentType = req.headers.get("content-type") || "";
  if (!contentType.includes("application/x-www-form-urlencoded")) {
    return tokenError("invalid_request", "Content-Type must be application/x-www-form-urlencoded", 400);
  }

  const form = new URLSearchParams(await req.text());
  const f: TokenForm = {
    grant_type: form.get("grant_type") || "",
    code: form.get("code") || undefined,
    code_verifier: form.get("code_verifier") || undefined,
    redirect_uri: form.get("redirect_uri") || undefined,
    client_id: form.get("client_id") || undefined,
    client_secret: form.get("client_secret") || undefined,
    refresh_token: form.get("refresh_token") || undefined,
    scope: form.get("scope") || undefined,
  };

  if (!f.grant_type) {
    return tokenError("invalid_request", "grant_type is required", 400);
  }

  // التحقق من العميل
  if (!f.client_id) {
    return tokenError("invalid_client", "client_id is required", 400);
  }
  const client = await getClient(f.client_id);
  if (!client) {
    return tokenError("invalid_client", "unknown client", 400);
  }

  // إن كان العميل سريًا، تحقق من client_secret
  if (client.token_endpoint_auth_method === "client_secret_post") {
    if (!f.client_secret) {
      return tokenError("invalid_client", "client_secret required", 401);
    }
    const storedHash = client.client_secret_hash;
    if (!storedHash) {
      return tokenError("invalid_client", "server misconfiguration", 500);
    }
    const providedHash = sha256Hex(f.client_secret);
    if (!timingSafeEqualString(providedHash, storedHash)) {
      return tokenError("invalid_client", "invalid client_secret", 401);
    }
  }

  if (f.grant_type === "authorization_code") {
    return handleAuthorizationCodeGrant(f, client.client_id);
  } else if (f.grant_type === "refresh_token") {
    return handleRefreshTokenGrant(f, client.client_id);
  } else {
    return tokenError("unsupported_grant_type", `grant_type '${f.grant_type}' not supported`, 400);
  }
}

/** تبادل كود تفويض مقابل توكنات */
async function handleAuthorizationCodeGrant(f: TokenForm, clientId: string): Promise<Response> {
  if (!f.code || !f.code_verifier || !f.redirect_uri) {
    return tokenError("invalid_request", "code, code_verifier, and redirect_uri are required", 400);
  }

  // استهلاك الكود (يُحذف من القاعدة)
  const codeRow = await consumeAuthCode(f.code);
  if (!codeRow) {
    return tokenError("invalid_grant", "invalid or expired authorization code", 400);
  }

  // تحقق من أن الكود يخص هذا العميل
  if (codeRow.client_id !== clientId) {
    return tokenError("invalid_grant", "code was issued to a different client", 400);
  }

  // تحقق من redirect_uri يطابق ما في الكود
  if (!timingSafeEqualString(codeRow.redirect_uri, f.redirect_uri)) {
    return tokenError("invalid_grant", "redirect_uri mismatch", 400);
  }

  // تحقق من PKCE
  if (!verifyPkceS256(f.code_verifier, codeRow.code_challenge)) {
    return tokenError("invalid_grant", "PKCE verification failed", 400);
  }

  const scope = codeRow.scope || "mcp:tools";

  // إصدار زوج توكنات
  const accessTokenRaw = generateOpaqueToken(32);
  const refreshTokenRaw = generateOpaqueToken(32);
  await insertAccessToken({ token: accessTokenRaw, client_id: clientId, scope });
  await insertRefreshToken({ token: refreshTokenRaw, client_id: clientId, scope });

  return withCors(
    NextResponse.json({
      access_token: accessTokenRaw,
      token_type: "Bearer",
      expires_in: 3600,
      refresh_token: refreshTokenRaw,
      scope,
    }, { status: 200, headers: { "Cache-Control": "no-store", "Pragma": "no-cache" } })
  );
}

/** تجديد access token باستخدام refresh token */
async function handleRefreshTokenGrant(f: TokenForm, clientId: string): Promise<Response> {
  if (!f.refresh_token) {
    return tokenError("invalid_request", "refresh_token is required", 400);
  }

  // استهلاك الـrefresh token (rotation — يُحذف ويُصدر جديد)
  const refreshRow = await consumeRefreshToken(f.refresh_token);
  if (!refreshRow) {
    return tokenError("invalid_grant", "invalid or expired refresh token", 400);
  }

  if (refreshRow.client_id !== clientId) {
    return tokenError("invalid_grant", "refresh token issued to a different client", 400);
  }

  const scope = f.scope || refreshRow.scope || "mcp:tools";

  // إصدار زوج جديد (rotation)
  const accessTokenRaw = generateOpaqueToken(32);
  const refreshTokenRaw = generateOpaqueToken(32);
  await insertAccessToken({ token: accessTokenRaw, client_id: clientId, scope });
  await insertRefreshToken({ token: refreshTokenRaw, client_id: clientId, scope });

  return withCors(
    NextResponse.json({
      access_token: accessTokenRaw,
      token_type: "Bearer",
      expires_in: 3600,
      refresh_token: refreshTokenRaw,
      scope,
    }, { status: 200, headers: { "Cache-Control": "no-store", "Pragma": "no-cache" } })
  );
}

function tokenError(error: string, desc: string, status: number): NextResponse {
  return withCors(
    NextResponse.json(
      { error, error_description: desc },
      { status, headers: { "Cache-Control": "no-store", "Pragma": "no-cache" } }
    )
  );
}
