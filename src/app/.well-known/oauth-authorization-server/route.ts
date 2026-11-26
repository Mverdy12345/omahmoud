import { NextRequest, NextResponse } from "next/server";
import { getOrigin, buildAuthorizationServerMetadata, withCors, corsPreflightResponse } from "@/lib/oauth";

/**
 * GET /.well-known/oauth-authorization-server (RFC 8414)
 * ميتاداتا خادم التفويض: نقاط النهاية، أنواع المنح المدعومة، طرق PKCE.
 * كما يُخدم عند /.well-known/oauth-authorization-server/mcp و /.well-known/openid-configuration.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function OPTIONS() {
  return corsPreflightResponse();
}

export async function GET(req: NextRequest) {
  const origin = getOrigin(req.headers);

  return withCors(
    NextResponse.json(
      buildAuthorizationServerMetadata(origin),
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
