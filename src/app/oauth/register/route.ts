import { NextRequest, NextResponse } from "next/server";
import { ensureSchema } from "@/lib/turso";
import {
  insertClient,
  getClient,
} from "@/lib/oauth-store";
import {
  generateClientId,
  generateClientSecret,
  sha256Hex,
  isValidRedirectUri,
} from "@/lib/oauth";

/**
 * POST /oauth/register — Dynamic Client Registration (RFC 7591).
 * يقبل: redirect_uris (مصفوفة)، client_name، token_endpoint_auth_method، grant_types.
 * يعيد: client_id، client_secret (إن كان سريًا)، client_id_issued_at، redirect_uris.
 *
 * للعملاء العامة (PKCE-only): token_endpoint_auth_method = "none" ولا client_secret.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RegisterBody {
  redirect_uris?: string[];
  client_name?: string;
  token_endpoint_auth_method?: string;
  grant_types?: string[];
  scope?: string;
  client_uri?: string;
}

export async function POST(req: NextRequest) {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[oauth/register] ensureSchema failed:", err);
    return NextResponse.json({ error: "server_error" }, { status: 500 });
  }

  let body: RegisterBody;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_request", error_description: "Body must be JSON" }, { status: 400 });
  }

  // التحقق من redirect_uris
  const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  if (redirectUris.length === 0) {
    return NextResponse.json(
      { error: "invalid_request", error_description: "redirect_uris is required" },
      { status: 400 }
    );
  }
  for (const uri of redirectUris) {
    if (!isValidRedirectUri(uri)) {
      return NextResponse.json(
        { error: "invalid_request", error_description: `Invalid redirect_uri: ${uri}` },
        { status: 400 }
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
  const response: Record<string, unknown> = {
    client_id: client.client_id,
    client_id_issued_at: client.created_at,
    redirect_uris: client.redirect_uris,
    grant_types: client.grant_types,
    token_endpoint_auth_method: client.token_endpoint_auth_method,
    client_name: client.client_name,
    scope: client.scope,
  };

  // client_secret يُعاد مرة واحدة فقط عند الإنشاء
  if (clientSecret) {
    response.client_secret = clientSecret;
    response.client_secret_expires_at = 0; // لا انتهاء صلاحية
  }

  return NextResponse.json(response, { status: 201 });
}

/** GET — قائمة العملاء (بدون أسرار) — للتصحيح */
export async function GET() {
  return NextResponse.json(
    { error: "method_not_allowed", error_description: "Use POST to register a client" },
    { status: 405 }
  );
}
