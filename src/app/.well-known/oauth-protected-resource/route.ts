import { NextRequest, NextResponse } from "next/server";
import { getOrigin, buildProtectedResourceMetadata, withCors, corsPreflightResponse } from "@/lib/oauth";

/**
 * GET /.well-known/oauth-protected-resource (RFC 9729)
 * يخبر عميل MCP بأن هذا المورد محمي بـ OAuth وأين يجد خادم التفويض.
 * كما يُخدم عند /.well-known/oauth-protected-resource/mcp (path-suffixed form).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function OPTIONS() {
  return corsPreflightResponse();
}

export async function GET(req: NextRequest) {
  const origin = getOrigin(req.headers);
  const resourceUrl = `${origin}/mcp`;
  const authServerUrl = origin;

  return withCors(
    NextResponse.json(
      buildProtectedResourceMetadata(resourceUrl, authServerUrl),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=300",
        },
      }
    )
  );
}
