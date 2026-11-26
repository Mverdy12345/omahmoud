import { NextRequest, NextResponse } from "next/server";
import { ensureSchema } from "@/lib/turso";
import { revokeToken } from "@/lib/oauth-store";
import { withCors, corsPreflightResponse } from "@/lib/oauth";

/**
 * POST /oauth/revoke — إبطال التوكن (RFC 7009).
 * يقبل: token (إلزامي)، token_type_hint (اختياري)، client_id (اختياري).
 * يعيد دائمًا 200 (حتى لو لم يُعثر على التوكن — متطلب RFC 7009).
 *
 * CORS: مفتوح + OPTIONS preflight.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function OPTIONS() {
  return corsPreflightResponse();
}

export async function POST(req: NextRequest) {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[oauth/revoke] ensureSchema failed:", err);
    return corsJson({ error: "server_error" }, 500);
  }

  const contentType = req.headers.get("content-type") || "";
  let token: string | null = null;
  let tokenTypeHint: string | null = null;

  try {
    if (contentType.includes("application/json")) {
      const body = await req.json();
      token = body.token || null;
      tokenTypeHint = body.token_type_hint || null;
    } else {
      const form = new URLSearchParams(await req.text());
      token = form.get("token");
      tokenTypeHint = form.get("token_type_hint");
    }
  } catch {
    return corsJson({ error: "invalid_request", error_description: "Could not parse body" }, 400);
  }

  if (!token) {
    return corsJson({ error: "invalid_request", error_description: "token is required" }, 400);
  }

  // إبطال التوكن (access أو refresh — نحذف بالـhash بصرف النظر عن النوع)
  await revokeToken(token);

  // RFC 7009: always return 200, even if token not found
  return withCors(new Response(null, { status: 200 }));
}

export async function GET() {
  return corsJson(
    { error: "method_not_allowed", error_description: "Use POST to revoke a token" },
    405
  );
}

function corsJson(body: unknown, status: number): NextResponse {
  return withCors(NextResponse.json(body, { status }));
}
