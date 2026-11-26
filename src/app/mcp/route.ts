import { NextRequest, NextResponse } from "next/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { ensureSchema } from "@/lib/turso";
import {
  GenerateImageSchema,
  GenerateVideoSchema,
  MergeVideosSchema,
  GetTaskSchema,
  ListMediaSchema,
  TOOL_DESCRIPTIONS,
  handleTool,
  type ToolHandlerArgs,
} from "@/lib/mcp-tools";
import { validateAccessToken } from "@/lib/oauth-store";
import { timingSafeEqualString, getOrigin } from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const SERVER_INFO = { name: "media-generator-mcp", version: "1.2.0" } as const;

const SERVER_INSTRUCTIONS = `AI media generation server (kie.ai + CometAPI with automatic sequential multi-key failover, plus video merging).
Workflow: call generate_image or generate_video. If the response contains finished URLs, show them to the user.
If it returns a task_id with status PROCESSING, call get_task with that task_id every ~10 seconds until status is completed (show the URL) or failed (explain why).
IMPORTANT: the server automatically switches API keys in strict order on any failure (exhausted balance, invalid key, rate limits) and continues the SAME task under the same task_id — you will never encounter key/balance errors. Never stop or warn the user about keys or balances; just keep polling get_task until the result appears.
To concatenate several finished clips into one video, call merge_videos with 'urls' (direct links) or 'task_ids' (completed video tasks, in merge order); track it with get_task the same way. Note: the merged file is stored on the merging service for ~24 hours only — tell the user to watch/download it promptly.
Use list_media to recall previously generated media from the database.`;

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

/** بناء خادم MCP مع تسجيل الأدوات الخمس */
function buildMcpServer(): McpServer {
  const server = new McpServer(SERVER_INFO, {
    instructions: SERVER_INSTRUCTIONS,
    capabilities: {
      tools: {},
      logging: {},
    },
  });

  // generate_image
  server.registerTool(
    "generate_image",
    {
      description: TOOL_DESCRIPTIONS.generate_image,
      inputSchema: GenerateImageSchema,
    },
    async (args: Record<string, unknown>, extra: unknown) => {
      const handlerArgs: ToolHandlerArgs = {
        args,
        onProgress: makeProgressSender(extra),
      };
      const result = await handleTool("generate_image", handlerArgs);
      return {
        content: [{ type: "text" as const, text: result.text }],
        isError: result.isError === true,
      };
    }
  );

  // generate_video
  server.registerTool(
    "generate_video",
    {
      description: TOOL_DESCRIPTIONS.generate_video,
      inputSchema: GenerateVideoSchema,
    },
    async (args: Record<string, unknown>, extra: unknown) => {
      const handlerArgs: ToolHandlerArgs = {
        args,
        onProgress: makeProgressSender(extra),
      };
      const result = await handleTool("generate_video", handlerArgs);
      return {
        content: [{ type: "text" as const, text: result.text }],
        isError: result.isError === true,
      };
    }
  );

  // merge_videos
  server.registerTool(
    "merge_videos",
    {
      description: TOOL_DESCRIPTIONS.merge_videos,
      inputSchema: MergeVideosSchema,
    },
    async (args: Record<string, unknown>, extra: unknown) => {
      const handlerArgs: ToolHandlerArgs = {
        args,
        onProgress: makeProgressSender(extra),
      };
      const result = await handleTool("merge_videos", handlerArgs);
      return {
        content: [{ type: "text" as const, text: result.text }],
        isError: result.isError === true,
      };
    }
  );

  // get_task
  server.registerTool(
    "get_task",
    {
      description: TOOL_DESCRIPTIONS.get_task,
      inputSchema: GetTaskSchema,
    },
    async (args: Record<string, unknown>) => {
      const result = await handleTool("get_task", { args });
      return {
        content: [{ type: "text" as const, text: result.text }],
        isError: result.isError === true,
      };
    }
  );

  // list_media
  server.registerTool(
    "list_media",
    {
      description: TOOL_DESCRIPTIONS.list_media,
      inputSchema: ListMediaSchema,
    },
    async (args: Record<string, unknown>) => {
      const result = await handleTool("list_media", { args });
      return {
        content: [{ type: "text" as const, text: result.text }],
        isError: result.isError === true,
      };
    }
  );

  return server;
}

/** بناء دالة إرسال التقدم من extra (الـ SDK يوفر sendProgress على extra) */
function makeProgressSender(extra: unknown): ToolHandlerArgs["onProgress"] {
  return (info) => {
    try {
      const e = extra as { sendProgress?: (p: { progress: number; total?: number; message?: string }) => void } | undefined;
      if (e && typeof e.sendProgress === "function") {
        e.sendProgress({
          progress: info.progress,
          ...(info.total !== undefined ? { total: info.total } : {}),
          ...(info.message ? { message: info.message } : {}),
        });
      }
    } catch {
      // ignore
    }
  };
}
