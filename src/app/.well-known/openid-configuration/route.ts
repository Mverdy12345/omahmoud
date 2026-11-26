import { NextRequest } from "next/server";
import { getOrigin, buildAuthorizationServerMetadata, withCors, corsPreflightResponse } from "@/lib/oauth";

/**
 * GET /.well-known/openid-configuration
 * بعض العملاء (مثل Claude) يكتشفون خادم OAuth عبر openid-configuration.
 * نخدم نفس ميتاداتا خادم التفويض هنا (لا نطالب بـ OIDC scopes — فقط OAuth).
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
