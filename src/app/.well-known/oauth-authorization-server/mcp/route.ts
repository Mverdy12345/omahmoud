import { NextRequest } from "next/server";
import { getOrigin, buildAuthorizationServerMetadata, withCors, corsPreflightResponse } from "@/lib/oauth";

/**
 * GET /.well-known/oauth-authorization-server/mcp (path-suffixed form).
 * يخدم نفس ميتاداتا خادم التفويض.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function OPTIONS() {
  return corsPreflightResponse();
}

export async function GET(req: NextRequest) {
  const origin = getOrigin(req.headers);
  return withCors(
    new Response(JSON.stringify(buildAuthorizationServerMetadata(origin)), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=300",
      },
    })
  );
}
