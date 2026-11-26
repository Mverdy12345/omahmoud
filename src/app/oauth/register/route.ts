import { NextRequest, NextResponse } from "next/server";
import { ensureSchema } from "@/lib/turso";
import {
  insertClient,
} from "@/lib/oauth-store";
import {
  generateClientId,
  generateClientSecret,
  sha256Hex,
  isValidRedirectUri,
  withCors,
  corsPreflightResponse,
  isoToUnixSeconds,
} from "@/lib/oauth";

/**
 * POST /oauth/register — Dynamic Client Registration (RFC 7591).
 *
 * الاستجابة:
 *  - client_id_issued_at: JSON number (Unix seconds) — NOT a string
 *  - response_types: ["code"] (echoed back)
 *  - client_secret_expires_at: 0 — فقط إن صُدر client_secret
 *  - redirect_uris, grant_types, token_endpoint_auth_method, client_name, scope
 *
 * CORS: مفتوح لكل الأصول (OPTIONS preflight مدعوم).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RegisterBody {
  redirect_uris?: string[];
  client_name?: string;
  token_endpoint_auth_method?: string;
  grant_types?: string[];
  response_types?: string[];
  scope?: string;
  client_uri?: string;
}

export async function OPTIONS() {
  return corsPreflightResponse();
}

export async function POST(req: NextRequest) {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[oauth/register] ensureSchema failed:", err);
    return corsJson({ error: "server_error" }, 500);
  }

  // اقبل JSON أو form-urlencoded
  let body: RegisterBody;
  const contentType = req.headers.get("content-type") || "";
  try {
    if (contentType.includes("application/json")) {
      body = await req.json();
    } else if (contentType.includes("application/x-www-form-urlencoded")) {
      const form = new URLSearchParams(await req.text());
      body = {
        redirect_uris: form.get("redirect_uris") ? JSON.parse(form.get("redirect_uris")!) : undefined,
        client_name: form.get("client_name") || undefined,
        token_endpoint_auth_method: form.get("token_endpoint_auth_method") || undefined,
        grant_types: form.get("grant_types") ? JSON.parse(form.get("grant_types")!) : undefined,
        scope: form.get("scope") || undefined,
      };
    } else {
      // حاول JSON كحل أخير
      body = await req.json();
    }
  } catch {
    return corsJson({ error: "invalid_request", error_description: "Body must be JSON or form-urlencoded" }, 400);
  }

  // التحقق من redirect_uris
  const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  if (redirectUris.length === 0) {
    return corsJson(
      { error: "invalid_request", error_description: "redirect_uris is required" },
      400
    );
  }
  for (const uri of redirectUris) {
    if (!isValidRedirectUri(uri)) {
      return corsJson(
        { error: "invalid_request", error_description: `Invalid redirect_uri: ${uri}` },
        400
      );
    }
  }

  // طريقة المصادقة: none (عام/PKCE) أو client_secret_post
  const authMethod = body.token_endpoint_auth_method === "client_secret_post" ? "client_secret_post" : "none";

  const clientId = generateClientId();
  let clientSecret: string | null = null;
  let clientSecretHash: string | null = null;

  if (authMethod === "client_secret_post") {
    clientSecret = generateClientSecret();
    clientSecretHash = sha256Hex(clientSecret);
  }

  const client = await insertClient({
    client_id: clientId,
    client_secret_hash: clientSecretHash,
    redirect_uris: redirectUris,
    client_name: body.client_name || "MCP Client",
    grant_types: body.grant_types || ["authorization_code", "refresh_token"],
    token_endpoint_auth_method: authMethod,
    scope: body.scope || "mcp:tools",
  });

  // الاستجابة (RFC 7591 §3.2)
  // client_id_issued_at يجب أن يكون JSON number (Unix seconds) لا string
  const response: Record<string, unknown> = {
    client_id: client.client_id,
    client_id_issued_at: isoToUnixSeconds(client.created_at),
    redirect_uris: client.redirect_uris,
    response_types: ["code"],
    grant_types: client.grant_types,
    token_endpoint_auth_method: client.token_endpoint_auth_method,
    client_name: client.client_name,
    scope: client.scope,
  };

  // client_secret و client_secret_expires_at يظهران فقط إن صُدر secret
  if (clientSecret) {
    response.client_secret = clientSecret;
    response.client_secret_expires_at = 0; // لا انتهاء صلاحية (RFC 7591: 0 = لا انتهاء)
  }

  return corsJson(response, 201);
}

/** GET — قائمة العملاء (بدون أسرار) — للتصحيح */
export async function GET() {
  return corsJson(
    { error: "method_not_allowed", error_description: "Use POST to register a client" },
    405
  );
}

function corsJson(body: unknown, status: number): NextResponse {
  return withCors(NextResponse.json(body, { status }));
}
