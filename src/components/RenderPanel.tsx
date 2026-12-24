"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { RENDER_STYLES } from "@/lib/styles";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  RefreshCw,
  ExternalLink,
  AlertCircle,
  Clock,
  Clapperboard,
  Download,
  Lock,
} from "lucide-react";

/**
 * لوحة خط الإنتاج — إرسال موضوع/سكريبت جديد + متابعة مهام الرندر الحية.
 * المراحل تُحدَّث من GitHub Actions worker مباشرة في Turso (كل ~5 ثوانٍ هنا).
 */

interface RenderJob {
  id: string;
  topic: string;
  style: string;
  voice: string;
  status: "queued" | "running" | "done" | "failed";
  stage: string;
  progress: number;
  video_url: string | null;
  srt_url: string | null;
  size: number | null;
  duration: number | null;
  resolution: string | null;
  error: string | null;
  created_at: string;
}

interface Stats {
  total: number;
  done: number;
  failed: number;
  active: number;
}

// الستايلات تأتي من السجل الواحد (src/lib/styles.ts) — أي ستايل جديد يظهر هنا تلقائيًا
const STYLE_OPTIONS = RENDER_STYLES.map((s) => ({ id: s.id, name: s.nameAr }));

const STATUS_VARIANT: Record<string, "success" | "destructive" | "warning" | "muted"> = {
  done: "success",
  failed: "destructive",
  running: "warning",
  queued: "muted",
};

const STATUS_LABEL: Record<string, string> = {
  done: "جاهز",
  failed: "فاشلة",
  running: "جارية",
  queued: "بالانتظار",
};

const STAGE_LABEL: Record<string, string> = {
  queued: "في الطابور",
  script: "تجهيز السكريبت",
  voice: "توليد الصوت",
  cut: "تشذيب الصمت",
  captions: "التفريغ والتوقيتات",
  timeline: "الخط الزمني",
  render: "رندر الفيديو",
  upload: "رفع الملفات",
  done: "منتهية",
};

const SCRIPT_PLACEHOLDER = `HOOK: عايز تعرف سر النجاح؟
BODY:
- أول حاجة: حدد هدفك بوضوح
- ثاني حاجة: خلي خطواتك صغيرة وقابلة للتنفيذ
- ثالثة: كرر كل يوم من غير ما تستسلم
CTA: تابعني عشان يوصلك الجديد`;

export function RenderPanel() {
  const [jobs, setJobs] = useState<RenderJob[]>([]);
  const [stats, setStats] = useState<Stats>({ total: 0, done: 0, failed: 0, active: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [topic, setTopic] = useState("");
  const [script, setScript] = useState("");
  const [style, setStyle] = useState("clean-dark");
  const [submitting, setSubmitting] = useState(false);
  const [submitMsg, setSubmitMsg] = useState<string | null>(null);
  const [needPassword, setNeedPassword] = useState(false);
  const [password, setPassword] = useState("");

  // قراءة كلمة مرور الداشبورد من localStorage (إن كانت مفعلة سابقًا)
  useEffect(() => {
    const saved = window.localStorage.getItem("render_dash_pwd");
    if (saved) setPassword(saved);
  }, []);

  // مرجع ثابت للهيدرز — يُحدّث في كل رندر (نمط ref mirroring) حتى لا يعيد التايمر التسجيل
  const authHeadersRef = useRef<Record<string, string>>({});
  authHeadersRef.current = password ? { "x-dashboard-password": password } : {};

  const loadJobs = useCallback(async () => {
    try {
      const resp = await fetch("/api/render?limit=20", {
        cache: "no-store",
        headers: authHeadersRef.current,
      });
      if (resp.status === 401) {
        setNeedPassword(true);
        setLoading(false);
        return;
      }
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      setJobs(data.jobs || []);
      setStats(data.stats || { total: 0, done: 0, failed: 0, active: 0 });
      setError(null);
      setNeedPassword(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "فشل تحميل المهام");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadJobs();
    const interval = setInterval(loadJobs, 5000);
    return () => clearInterval(interval);
  }, [loadJobs]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    if (!topic.trim() && !script.trim()) {
      setSubmitMsg("أدخل موضوعًا أو سكريبتًا أولًا");
      return;
    }
    setSubmitting(true);
    setSubmitMsg(null);
    try {
      if (password) window.localStorage.setItem("render_dash_pwd", password);
      const resp = await fetch("/api/render", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeadersRef.current },
        body: JSON.stringify({ topic, script, style }),
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.status === 401) {
        setNeedPassword(true);
        setSubmitMsg("كلمة المرور مطلوبة");
        return;
      }
      if (!resp.ok) {
        setSubmitMsg(data.error || `فشل الإنشاء (HTTP ${resp.status})`);
        return;
      }
      if (data.dispatched) {
        setSubmitMsg(`بدأ الرندر — task_id: ${data.job_id} (يستغرق ~8-15 دقيقة)`);
      } else {
        setSubmitMsg(
          `سُجلت المهمة ${data.job_id} لكن لم يُطلق الوركفلو: ${data.dispatch_error || "إعداد ناقص"}`
        );
      }
      setTopic("");
      setScript("");
      await loadJobs();
    } catch (err) {
      setSubmitMsg(err instanceof Error ? err.message : "خطأ غير متوقع");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card className="lg:col-span-1 flex flex-col">
      <CardHeader className="pb-4">
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="text-lg">خط إنتاج الشورتس</CardTitle>
            <CardDescription className="text-xs mt-1">
              موضوع ← صوت مصري ← كابشن متزامن ← MP4 عمودي 1080×1920 (رندر على GitHub Actions)
            </CardDescription>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => loadJobs()}
            title="تحديث الآن"
            aria-label="تحديث"
          >
            <RefreshCw className="h-4 w-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 flex-1">
        {/* نموذج إرسال مهمة جديدة */}
        <form onSubmit={submit} className="space-y-3 rounded-md border p-3 bg-card/50">
          <div className="space-y-1">
            <label className="text-xs font-medium">موضوع الفيديو (اختياري لو كتبت السكريبت)</label>
            <Input
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="مثال: 3 نصائح لتوفير الوقت اليومي"
              maxLength={300}
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">السكريبت الجاهز (بصيغة HOOK / BODY / CTA)</label>
            <Textarea
              value={script}
              onChange={(e) => setScript(e.target.value)}
              placeholder={SCRIPT_PLACEHOLDER}
              rows={6}
              className="text-xs font-mono"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">الستايل</label>
            <div className="flex flex-wrap gap-2">
              {STYLE_OPTIONS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setStyle(s.id)}
                  className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                    style === s.id
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-muted/30 hover:bg-accent"
                  }`}
                >
                  {s.name}
                </button>
              ))}
            </div>
          </div>
          {needPassword && (
            <div className="space-y-1">
              <label className="text-xs font-medium flex items-center gap-1">
                <Lock className="h-3 w-3" /> كلمة مرور الداشبورد
              </label>
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="RENDER_DASHBOARD_PASSWORD"
                dir="ltr"
              />
            </div>
          )}
          <Button type="submit" className="w-full" disabled={submitting}>
            <Clapperboard className="h-4 w-4 me-2" />
            {submitting ? "جارٍ الإرسال…" : "ابدأ الإنتاج"}
          </Button>
          {submitMsg && (
            <div className="text-[11px] text-muted-foreground leading-relaxed break-words">
              {submitMsg}
            </div>
          )}
        </form>

        {/* شرائح الإحصائيات */}
        <div className="grid grid-cols-4 gap-2">
          <StatChip label="الإجمالي" value={stats.total} variant="muted" />
          <StatChip label="جاهزة" value={stats.done} variant="success" />
          <StatChip label="فاشلة" value={stats.failed} variant="destructive" />
          <StatChip label="جارية" value={stats.active} variant="warning" />
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-md bg-destructive/10 p-2 text-xs text-destructive">
            <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
        )}

        {/* قائمة المهام */}
        <div className="space-y-2 flex-1 overflow-y-auto max-h-[30rem] scroll-thin pe-1">
          {loading ? (
            <div className="text-center py-8 text-sm text-muted-foreground">جارٍ التحميل…</div>
          ) : jobs.length === 0 ? (
            <div className="text-center py-8 text-sm text-muted-foreground">
              لا توجد مهام بعد — أرسل أول فيديو من الفورم فوق
            </div>
          ) : (
            jobs.map((j) => (
              <div key={j.id} className="rounded-md border p-3 space-y-2 bg-card/50">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Badge variant={STATUS_VARIANT[j.status] || "muted"} className="text-[10px]">
                      {STATUS_LABEL[j.status] || j.status}
                    </Badge>
                    <Badge variant="outline" className="text-[10px]">
                      {STAGE_LABEL[j.stage] || j.stage}
                    </Badge>
                  </div>
                  <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                    <Clock className="h-3 w-3" />
                    {formatTime(j.created_at)}
                  </span>
                </div>
                {j.topic && <div className="text-xs line-clamp-2">{j.topic}</div>}
                {(j.status === "running" || j.status === "queued") && (
                  <div className="space-y-1">
                    <Progress value={j.progress} />
                    <div className="text-[10px] text-muted-foreground">
                      {j.progress}% — {STAGE_LABEL[j.stage] || j.stage}
                    </div>
                  </div>
                )}
                {j.status === "failed" && j.error && (
                  <div className="text-[10px] text-destructive/80 line-clamp-3" title={j.error}>
                    {j.error}
                  </div>
                )}
                {j.status === "done" && j.video_url && (
                  <div className="space-y-2">
                    <video
                      src={j.video_url}
                      controls
                      preload="metadata"
                      className="w-full max-h-72 rounded-md bg-black/40"
                    />
                    <div className="flex flex-wrap gap-2">
                      <a
                        href={j.video_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] hover:bg-accent"
                      >
                        <ExternalLink className="h-3 w-3" /> MP4
                      </a>
                      {j.srt_url && (
                        <a
                          href={j.srt_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] hover:bg-accent"
                        >
                          <Download className="h-3 w-3" /> SRT
                        </a>
                      )}
                      <span className="text-[10px] text-muted-foreground self-center">
                        {j.duration ? `${Math.round(j.duration)} ث` : ""}
                        {j.size ? ` · ${(j.size / 1024 / 1024).toFixed(1)} MB` : ""}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function StatChip({ label, value, variant }: { label: string; value: number; variant: "muted" | "success" | "destructive" | "warning" }) {
  return (
    <div className="rounded-md border p-2 text-center">
      <div className={`text-lg font-bold ${variantColor(variant)}`}>{value}</div>
      <div className="text-[10px] text-muted-foreground">{label}</div>
    </div>
  );
}

function variantColor(v: string): string {
  switch (v) {
    case "success":
      return "text-emerald-600";
    case "destructive":
      return "text-destructive";
    case "warning":
      return "text-amber-600";
    default:
      return "text-foreground";
  }
}

function formatTime(iso: string): string {
  if (!iso) return "";
  try {
    const d = new Date(iso.includes("T") ? iso : iso.replace(" ", "T") + "Z");
    const now = new Date();
    const diff = (now.getTime() - d.getTime()) / 1000;
    if (diff < 60) return "قبل ثوانٍ";
    if (diff < 3600) return `قبل ${Math.floor(diff / 60)} د`;
    if (diff < 86400) return `قبل ${Math.floor(diff / 3600)} س`;
    return d.toLocaleDateString("ar-EG");
  } catch {
    return iso;
  }
}
