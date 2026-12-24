import { NextResponse } from "next/server";
import { dbHealthy, ensureSchema } from "@/lib/turso";
import { mergerHealth } from "@/lib/merger";
import { dispatchConfigured, githubRepo } from "@/lib/render-queue";
import { RENDER_STYLES } from "@/lib/styles";
import { llmConfigured } from "@/lib/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/health — فحص جهوزية النظام.
 * - Turso: SELECT 1
 * - merger: GET {MERGER_API_BASE}/api/config بمهلة 4 ثوانٍ
 * - render: جهوزية خط إنتاج الرندر المحلي (dispatch token + styles + LLM الاختياري)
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
      render: {
        engine: "github-actions + edge-tts + faster-whisper + remotion",
        repo: githubRepo(),
        dispatchConfigured: dispatchConfigured(),
        styles: RENDER_STYLES.map((s) => s.id),
        llmScriptGeneration: llmConfigured(),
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
