import { NextRequest } from "next/server";
import { getOrigin, buildProtectedResourceMetadata, withCors, corsPreflightResponse } from "@/lib/oauth";

/**
 * GET /.well-known/oauth-protected-resource/mcp (RFC 9728 path-suffixed form).
 * يخدم نفس ميتاداتا المورد المحمي للمسار /mcp تحديدًا.
 * بعض عملاء OAuth يستخدمون الصيغة path-suffixed بدل الأصلية.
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
    new Response(JSON.stringify(buildProtectedResourceMetadata(resourceUrl, authServerUrl)), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=300",
      },
    })
  );
}
