"use client";

import { useEffect, useState } from "react";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import {
  Copy,
  ClipboardCheck,
  Clapperboard,
  FileText,
  Mic,
  Captions,
  Film,
  SearchIcon,
  FolderOpen,
  Palette,
} from "lucide-react";

interface HealthState {
  authRequired: boolean;
  oauth?: {
    enabled: boolean;
    protectedResourceMetadata: string;
    authorizationServerMetadata: string;
  };
  bearerTokenRequired?: boolean;
}

const TOOLS: Array<{ name: string; desc: string; icon: React.ReactNode }> = [
  { name: "make_video", desc: "الخط الكامل: موضوع ← سكريبت ← صوت ← سبتايتل ← MP4", icon: <Clapperboard className="h-3 w-3" /> },
  { name: "generate_script", desc: "توليد السكريبت", icon: <FileText className="h-3 w-3" /> },
  { name: "generate_voice", desc: "توليد الصوت", icon: <Mic className="h-3 w-3" /> },
  { name: "generate_captions", desc: "السبتايتل", icon: <Captions className="h-3 w-3" /> },
  { name: "render_video", desc: "رندر الفيديو النهائي", icon: <Film className="h-3 w-3" /> },
  { name: "get_task", desc: "متابعة حالة مهمة", icon: <SearchIcon className="h-3 w-3" /> },
  { name: "list_media", desc: "عرض الملفات الناتجة", icon: <FolderOpen className="h-3 w-3" /> },
  { name: "list_styles", desc: "الستايلات المتاحة", icon: <Palette className="h-3 w-3" /> },
];

export function ServerConnection() {
  const [mcpUrl, setMcpUrl] = useState<string>("");
  const [copied, setCopied] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [oauthEnabled, setOauthEnabled] = useState(false);
  const [authToken, setAuthToken] = useState("");

  useEffect(() => {
    // استخراج الرابط المطلق من المتصفح
    if (typeof window !== "undefined") {
      setMcpUrl(`${window.location.origin}/mcp`);
    }
    // فحص authRequired من health
    fetch("/api/health", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: HealthState) => {
        setAuthRequired(Boolean(d?.authRequired));
        setOauthEnabled(Boolean(d?.oauth?.enabled));
      })
      .catch(() => {});
  }, []);

  function buildConfig(client: "chatgpt" | "claude" | "cursor"): string {
    const base: any = {
      mcpServers: {
        "media-generator": {
          url: mcpUrl || "<MCP_URL>",
        },
      },
    };
    if (authRequired && authToken) {
      base.mcpServers["media-generator"].headers = {
        Authorization: `Bearer ${authToken}`,
      };
    }
    if (client === "claude") {
      base.mcpServers["media-generator"].type = "http";
    }
    return JSON.stringify(base, null, 2);
  }

  async function copy(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      // ignore
    }
  }

  return (
    <Card className="lg:col-span-1 flex flex-col">
      <CardHeader className="pb-4">
        <CardTitle className="text-lg">ربط السيرفر</CardTitle>
        <CardDescription className="text-xs mt-1">
          إعدادات جاهزة للنسخ لأي عميل MCP
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 flex-1">
        {/* حقل MCP URL */}
        <div className="space-y-1">
          <label className="text-xs font-medium">رابط خادم MCP</label>
          <div className="flex gap-2">
            <Input
              value={mcpUrl}
              readOnly
              dir="ltr"
              className="font-mono text-xs"
              aria-label="رابط خادم MCP"
            />
            <Button
              variant="outline"
              size="icon"
              onClick={() => copy(mcpUrl, "url")}
              title="نسخ الرابط"
              aria-label="نسخ الرابط"
            >
              {copied === "url" ? (
                <ClipboardCheck className="h-4 w-4 text-emerald-600" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
            </Button>
          </div>
        </div>

        {/* توكن المصادقة إن لزم */}
        {authRequired && !oauthEnabled && (
          <div className="space-y-1">
            <label className="text-xs font-medium">توكن المصادقة (Bearer)</label>
            <Input
              value={authToken}
              onChange={(e) => setAuthToken(e.target.value)}
              placeholder="ضع MCP_ACCESS_TOKEN هنا"
              dir="ltr"
              type="password"
            />
            <p className="text-[10px] text-muted-foreground">
              سيُضاف كـ Authorization: Bearer &lt;token&gt; في إعدادات العميل
            </p>
          </div>
        )}

        {/* رسالة OAuth */}
        {oauthEnabled && (
          <div className="rounded-md bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-800 dark:bg-emerald-950/30 dark:border-emerald-900 dark:text-emerald-200 leading-relaxed">
            <strong>OAuth 2.1 مفعّل.</strong> ChatGPT وClaude Connectors يكتشفون مسارات OAuth تلقائيًا:
            <span className="block mt-1 font-mono text-[10px]" dir="ltr">
              /.well-known/oauth-authorization-server
            </span>
            <span className="block font-mono text-[10px]" dir="ltr">
              /.well-known/oauth-protected-resource
            </span>
            عند إضافة connector، سيُعاد توجيهك لصفحة تسجيل دخول كلمة مرور المالك.
          </div>
        )}

        {/* تبويبات JSON */}
        <Tabs defaultValue="chatgpt" className="w-full">
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="chatgpt" className="text-xs">ChatGPT</TabsTrigger>
            <TabsTrigger value="claude" className="text-xs">Claude Desktop</TabsTrigger>
            <TabsTrigger value="cursor" className="text-xs">Cursor</TabsTrigger>
          </TabsList>
          <TabsContent value="chatgpt" className="space-y-2">
            <pre className="rounded-md border bg-muted/30 p-3 text-[10px] font-mono overflow-x-auto scroll-thin max-h-48" dir="ltr">
              {buildConfig("chatgpt")}
            </pre>
            <Button variant="outline" size="sm" className="w-full text-xs" onClick={() => copy(buildConfig("chatgpt"), "chatgpt")}>
              {copied === "chatgpt" ? <ClipboardCheck className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
              نسخ الإعداد
            </Button>
            <p className="text-[10px] text-muted-foreground">
              في ChatGPT: Settings ← Connectors ← Create ← Custom MCP server، وضع الرابط في «Server URL».
            </p>
          </TabsContent>
          <TabsContent value="claude" className="space-y-2">
            <pre className="rounded-md border bg-muted/30 p-3 text-[10px] font-mono overflow-x-auto scroll-thin max-h-48" dir="ltr">
              {buildConfig("claude")}
            </pre>
            <Button variant="outline" size="sm" className="w-full text-xs" onClick={() => copy(buildConfig("claude"), "claude")}>
              {copied === "claude" ? <ClipboardCheck className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
              نسخ الإعداد
            </Button>
            <p className="text-[10px] text-muted-foreground">
              ضع هذا في ملف claude_desktop_config.json ثم أعد تشغيل Claude Desktop.
            </p>
          </TabsContent>
          <TabsContent value="cursor" className="space-y-2">
            <pre className="rounded-md border bg-muted/30 p-3 text-[10px] font-mono overflow-x-auto scroll-thin max-h-48" dir="ltr">
              {buildConfig("cursor")}
            </pre>
            <Button variant="outline" size="sm" className="w-full text-xs" onClick={() => copy(buildConfig("cursor"), "cursor")}>
              {copied === "cursor" ? <ClipboardCheck className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
              نسخ الإعداد
            </Button>
            <p className="text-[10px] text-muted-foreground">
              ضع هذا في ملف .cursor/mcp.json (أو Windsurf / Cline بنفس الصيغة).
            </p>
          </TabsContent>
        </Tabs>

        {/* رقائق الأدوات */}
        <div className="space-y-2">
          <label className="text-xs font-medium">أدوات خط الإنتاج الثمانية</label>
          <div className="flex flex-wrap gap-2">
            {TOOLS.map((t) => (
              <div
                key={t.name}
                className="inline-flex items-center gap-1 rounded-full border bg-muted/30 px-3 py-1 text-[10px]"
                title={t.desc}
              >
                {t.icon}
                <span className="font-mono" dir="ltr">{t.name}</span>
                <span className="text-muted-foreground">— {t.desc}</span>
              </div>
            ))}
          </div>
        </div>

        {/* ملاحظة كهرمانية */}
        <div className="rounded-md bg-amber-50 border border-amber-200 p-3 text-xs text-amber-800 dark:bg-amber-950/30 dark:border-amber-900 dark:text-amber-200 leading-relaxed">
          الفيديو الكامل يحتاج دقائق: يعيد السيرفر task_id فورًا، ويتابَع بـ get_task كل 10 ثوانٍ — وعند اكتمال المهمة يُعرض رابط MP4 في الدردشة ويتوقف. أسماء الأدوات والبارامترات تُسحب مباشرة من endpoint خط الإنتاج وتُخدم كما هي بدون تعديل.
        </div>
      </CardContent>
    </Card>
  );
}
