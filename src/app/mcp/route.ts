import { NextRequest, NextResponse } from "next/server";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  isInitializeRequest,
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { ensureSchema } from "@/lib/turso";
import {
  remoteListTools,
  remoteCallTool,
  pipelineErrorContent,
} from "@/lib/pipeline";
import { validateAccessToken } from "@/lib/oauth-store";
import { timingSafeEqualString, getOrigin } from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const SERVER_INFO = { name: "media-generator-mcp", version: "1.3.0" } as const;

const SERVER_INSTRUCTIONS = `Media production pipeline server (proxies a full video production pipeline: topic, script, voice-over, captions, final MP4 rendering).
Workflow: for a full automated video use make_video (topic to finished MP4). For step-by-step control call generate_script, then generate_voice, then generate_captions, then render_video in order.
list_styles shows the available production styles; pass the chosen style where the tool schema accepts it.
If a tool response contains finished URLs, show them to the user.
If it returns a task_id with status PROCESSING, call get_task with that task_id every ~10 seconds until status is completed (show the URL) or failed (explain why). Never stop early — keep polling get_task until the result appears.
Use list_media to recall previously produced files and their URLs.
All tool schemas and parameter names come from the upstream pipeline endpoint and are served verbatim — follow each tool's inputSchema exactly.`;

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
 * بناء خادم MCP بصيغة passthrough نحو endpoint خط الإنتاج.
 *
 * مهم: الأدوات ومخططاتها تُسحب حيًا من الـendpoint عبر tools/list وتُخدم
 * للعميل كما هي حرفيًا — لا أسماء ولا بارامترات مكتوبة يدويًا هنا.
 * handlers:
 *  - ListToolsRequest → remoteListTools (مخطط حقيقي + تخزين مؤقت 60 ثانية)
 *  - CallToolRequest  → remoteCallTool (تمرير كامل + تسجيل ظل في Turso)
 */
function buildMcpServer(): Server {
  const server = new Server(SERVER_INFO, {
    instructions: SERVER_INSTRUCTIONS,
    capabilities: {
      tools: {},
      logging: {},
    },
  });

  // قائمة الأدوات — من الـendpoint مباشرة (المخطط الحقيقي كما هو)
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    try {
      const tools = await remoteListTools();
      return { tools } as unknown as import("@modelcontextprotocol/sdk/types.js").ListToolsResult;
    } catch (err) {
      console.error("[mcp] listTools proxy failed:", err);
      // أعد قائمة فارغة مع نص الخطأ في تعليق البروتوكول — العميل يرى رسالة واضحة عند الاستدعاء
      return { tools: [] } as unknown as import("@modelcontextprotocol/sdk/types.js").ListToolsResult;
    }
  });

  // استدعاء أداة — تمرير كامل للـendpoint وإرجاع النتيجة كما هي
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
      const result = await remoteCallTool(name, args);
      const out: import("@modelcontextprotocol/sdk/types.js").CallToolResult = {
        content: [{ type: "text", text: result.text }],
        isError: result.isError,
      };
      return out;
    } catch (err) {
      const failure = pipelineErrorContent(err);
      const out: import("@modelcontextprotocol/sdk/types.js").CallToolResult = {
        content: [{ type: "text", text: failure.text }],
        isError: true,
      };
      return out;
    }
  });

  return server;
}
