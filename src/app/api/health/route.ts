import { NextResponse } from "next/server";
import { dbHealthy, ensureSchema } from "@/lib/turso";
import { mergerHealth } from "@/lib/merger";
import { PIPELINE_MCP_URL, remoteListTools } from "@/lib/pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/health — فحص جهوزية النظام.
 * - Turso: SELECT 1
 * - merger: GET {MERGER_API_BASE}/api/config بمهلة 4 ثوانٍ
 * - pipeline: فحص tools/list لدى endpoint خط الإنتاج (بدون إفشاء أي أسرار)
 */
export async function GET() {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[health] ensureSchema failed:", err);
  }

  const tursoOk = await dbHealthy();
  const merger = await mergerHealth();

  // فحص endpoint خط الإنتاج: جرب سحب الأدوات (مهلة قصيرة عبر الحماية أدناه)
  let pipelineReachable = false;
  let pipelineToolsCount: number | null = null;
  try {
    const toolsPromise = remoteListTools(true);
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("pipeline health timeout")), 8000)
    );
    const tools = await Promise.race([toolsPromise, timeoutPromise]);
    pipelineReachable = true;
    pipelineToolsCount = Array.isArray(tools) ? tools.length : null;
  } catch {
    pipelineReachable = false;
  }

  const oauthEnabled = Boolean(process.env.OWNER_PASSWORD);

  return NextResponse.json(
    {
      ok: tursoOk,
      database: tursoOk ? "turso-connected" : "turso-disconnected",
      mcpEndpoint: "/mcp",
      pipeline: {
        url: PIPELINE_MCP_URL,
        reachable: pipelineReachable,
        tools: pipelineToolsCount,
        tokenConfigured: Boolean(process.env.PIPELINE_MCP_TOKEN),
      },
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
