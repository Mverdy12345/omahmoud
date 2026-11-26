import { NextResponse } from "next/server";
import { dbHealthy, ensureSchema } from "@/lib/turso";
import { listModelsForHealth } from "@/lib/models";
import { mergerHealth } from "@/lib/merger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/health — فحص جهوزية النظام.
 * - Turso: SELECT 1
 * - merger: GET {MERGER_API_BASE}/api/config بمهلة 4 ثوانٍ
 * - authRequired: إن ضُبط MCP_ACCESS_TOKEN
 */
export async function GET() {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[health] ensureSchema failed:", err);
  }

  const tursoOk = await dbHealthy();
  const merger = await mergerHealth();

  const oauthEnabled = Boolean(process.env.OWNER_PASSWORD);

  return NextResponse.json(
    {
      ok: tursoOk,
      database: tursoOk ? "turso-connected" : "turso-disconnected",
      mcpEndpoint: "/mcp",
      models: listModelsForHealth(),
      merger: { base: merger.base, healthy: merger.healthy },
      authRequired: true, // /mcp يتطلب مصادقة دائمًا الآن (OAuth أو Bearer)
      oauth: {
        enabled: oauthEnabled,
        protectedResourceMetadata: "/.well-known/oauth-protected-resource",
        authorizationServerMetadata: "/.well-known/oauth-authorization-server",
        registerEndpoint: "/oauth/register",
        authorizeEndpoint: "/oauth/authorize",
        tokenEndpoint: "/oauth/token",
      },
      bearerTokenRequired: Boolean(process.env.MCP_ACCESS_TOKEN),
    },
    {
      status: tursoOk ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    }
  );
}
