import { NextRequest, NextResponse } from "next/server";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  isInitializeRequest,
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { ensureSchema } from "@/lib/turso";
import { RENDER_TOOLS, callRenderTool } from "@/lib/render-tools";
import { validateAccessToken } from "@/lib/oauth-store";
import { timingSafeEqualString, getOrigin } from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const SERVER_INFO = { name: "media-generator-mcp", version: "2.0.0" } as const;

const SERVER_INSTRUCTIONS = `Video shorts production pipeline server (in-app): topic or script → Egyptian male voice-over (edge-tts) → word-synced captions (faster-whisper) → vertical 1080x1920 MP4 rendered with Remotion on GitHub Actions.
Workflow: call make_video — best practice is to write the script yourself in the format (HOOK:/BODY:/CTA:) and pass it in the script parameter; pass topic only if you want the server to try LLM generation.
The render runs asynchronously (~8-15 minutes): make_video returns a task_id immediately — poll get_task every ~15 seconds until status=done (show the MP4 URL to the user) or failed (explain the error). Never stop early.
list_styles shows the available visual styles; pass the chosen id in make_video.style.
list_media recalls previously produced files with their URLs.`;

// تخزين الجلسات في الذاكرة (كل جلسة لها transport مستقل)
const sessions = new Map<string, WebStandardStreamableHTTPServerTransport>();

/**
 * مسار /mcp — خادم MCP بنقل Streamable HTTP (Web Standard).
 * POST لرسائل JSON-RPC، DELETE لإنهاء الجلسة، GET لـ SSE.
 *
 * المصادقة (OAuth 2.1 + Bearer القديم):
 * 1. إن وُجد OAuth access token صالح (مُتحقّق من القاعدة) → اقبل
 * 2. إن وُجد MCP_ACCESS_TOKEN مطابق → اقبل
 * 3. خلاف ذلك → 401 مع WWW-Authenticate تشير لميتاداتا المورد المحمي
 */
async function authenticateRequest(
  req: NextRequest
): Promise<{ ok: true } | { ok: false; response: NextResponse }> {
  const auth = req.headers.get("authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "").trim();

  if (!token) {
    return { ok: false, response: buildUnauthorizedResponse(req) };
  }

  // 1. تحقق من OAuth access token (مُجزّأ في القاعدة)
  try {
    const oauthToken = await validateAccessToken(token);
    if (oauthToken) return { ok: true };
  } catch (err) {
    console.error("[mcp] OAuth token validation error:", err);
  }

  // 2. تحقق من MCP_ACCESS_TOKEN القديم (مقارنة زمنية ثابتة)
  const staticToken = process.env.MCP_ACCESS_TOKEN;
  if (staticToken && timingSafeEqualString(token, staticToken)) {
    return { ok: true };
  }

  // 3. كلاهما فشل
  return { ok: false, response: buildUnauthorizedResponse(req) };
}

/** بناء استجابة 401 مع WWW-Authenticate تشير لميتاداتا المورد المحمي (RFC 9729) */
function buildUnauthorizedResponse(req: NextRequest): NextResponse {
  const origin = getOrigin(req.headers);
  const resourceMetadataUrl = `${origin}/.well-known/oauth-protected-resource`;
  return NextResponse.json(
    { jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null },
    {
      status: 401,
      headers: {
        "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"`,
        "Cache-Control": "no-store",
      },
    }
  );
}

export async function POST(req: NextRequest) {
  // فحص المصادقة
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) return authResult.response;

  // تأكد من الجهوزية الأولية
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[mcp] ensureSchema failed:", err);
  }

  // بناء كائن Request القياسي للـ SDK (WebStandard transport)
  const url = new URL(req.url);
  const headers = new Headers(req.headers);
  const bodyRaw = await req.text();
  const init: RequestInit = {
    method: "POST",
    headers,
    body: bodyRaw,
  };
  const stdReq = new Request(url.toString(), init);

  let bodyJson: unknown;
  try {
    bodyJson = JSON.parse(bodyRaw);
  } catch {
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null },
      { status: 400 }
    );
  }

  const sessionIdHeader = req.headers.get("mcp-session-id");
  let transport: WebStandardStreamableHTTPServerTransport;

  // إن كان طلب initialize → أنشئ جلسة جديدة
  if (isInitializeRequest(bodyJson)) {
    transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (id: string) => {
        sessions.set(id, transport);
      },
      onsessionclosed: (id: string) => {
        sessions.delete(id);
      },
    });

    const server = buildMcpServer();
    await server.connect(transport);

    const resp = await transport.handleRequest(stdReq);
    // أضف mcp-session-id إن وُجد
    const sid = transport.sessionId;
    if (sid && resp.headers) {
      const newHeaders = new Headers(resp.headers);
      newHeaders.set("mcp-session-id", sid);
      return new NextResponse(resp.body, {
        status: resp.status,
        statusText: resp.statusText,
        headers: newHeaders,
      });
    }
    return new NextResponse(resp.body, {
      status: resp.status,
      statusText: resp.statusText,
      headers: resp.headers,
    });
  }

  // طلب عادي ضمن جلسة موجودة
  if (!sessionIdHeader) {
    return NextResponse.json(
      {
        jsonrpc: "2.0",
        error: { code: -32000, message: "Bad Request: missing mcp-session-id header" },
        id: (bodyJson as { id?: unknown })?.id ?? null,
      },
      { status: 400 }
    );
  }

  const existing = sessions.get(sessionIdHeader);
  if (!existing) {
    return NextResponse.json(
      {
        jsonrpc: "2.0",
        error: { code: -32000, message: "Bad Request: session not found (expired or invalid)" },
        id: (bodyJson as { id?: unknown })?.id ?? null,
      },
      { status: 404 }
    );
  }

  transport = existing;
  const resp = await transport.handleRequest(stdReq);
  return new NextResponse(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers: resp.headers,
  });
}

export async function DELETE(req: NextRequest) {
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) return authResult.response;
  const sessionIdHeader = req.headers.get("mcp-session-id");
  if (!sessionIdHeader) {
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32000, message: "Missing mcp-session-id" }, id: null },
      { status: 400 }
    );
  }
  const transport = sessions.get(sessionIdHeader);
  if (!transport) {
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32000, message: "Session not found" }, id: null },
      { status: 404 }
    );
  }
  // بناء Request قياسي
  const stdReq = new Request(req.url, { method: "DELETE", headers: new Headers(req.headers) });
  const resp = await transport.handleRequest(stdReq);
  sessions.delete(sessionIdHeader);
  return new NextResponse(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers: resp.headers,
  });
}

export async function GET(req: NextRequest) {
  // GET لـ SSE stream — نمرره للـ transport إن وُجدت جلسة
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) return authResult.response;
  const sessionIdHeader = req.headers.get("mcp-session-id");
  if (!sessionIdHeader) {
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32000, message: "Missing mcp-session-id" }, id: null },
      { status: 400 }
    );
  }
  const transport = sessions.get(sessionIdHeader);
  if (!transport) {
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32000, message: "Session not found" }, id: null },
      { status: 404 }
    );
  }
  const stdReq = new Request(req.url, { method: "GET", headers: new Headers(req.headers) });
  const resp = await transport.handleRequest(stdReq);
  return new NextResponse(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers: resp.headers,
  });
}

/**
 * بناء خادم MCP بأدوات خط الإنتاج المحلية (بدون أي endpoint خارجي).
 *
 * handlers:
 *  - ListToolsRequest → RENDER_TOOLS (تعريفات محلية بمخططات JSON Schema)
 *  - CallToolRequest  → callRenderTool (make_video/get_task/list_media/list_styles)
 *
 * ملاحظة: أدوات المراحل المنفصلة (generate_script/generate_voice/generate_captions/
 * render_video) خطة للمرحلة الثانية — أسماؤها محفوظة ولا تظهر بعد الآن.
 */
function buildMcpServer(): Server {
  const server = new Server(SERVER_INFO, {
    instructions: SERVER_INSTRUCTIONS,
    capabilities: {
      tools: {},
      logging: {},
    },
  });

  // قائمة الأدوات — تعريفات محلية
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = RENDER_TOOLS.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: t.inputSchema,
    }));
    return { tools } as unknown as import("@modelcontextprotocol/sdk/types.js").ListToolsResult;
  });

  // استدعاء أداة — تنفيذ محلي
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const result = await callRenderTool(name, args as Record<string, unknown> | undefined);
    const out: import("@modelcontextprotocol/sdk/types.js").CallToolResult = {
      content: [{ type: "text", text: result.text }],
      isError: result.isError,
    };
    return out;
  });

  return server;
}
