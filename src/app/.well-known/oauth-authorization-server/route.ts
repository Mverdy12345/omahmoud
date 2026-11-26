import { NextRequest, NextResponse } from "next/server";
import { getOrigin, buildAuthorizationServerMetadata } from "@/lib/oauth";

/**
 * GET /.well-known/oauth-authorization-server (RFC 8414)
 * ميتاداتا خادم التفويض: نقاط النهاية، أنواع المنح المدعومة، طرق PKCE.
 * يكتشفها ChatGPT/Claude تلقائيًا عند إضافة الـconnector.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const origin = getOrigin(req.headers);

  return NextResponse.json(
    buildAuthorizationServerMetadata(origin),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=300",
      },
    }
  );
}
