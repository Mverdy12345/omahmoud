"use client";

import { useCallback, useEffect, useState } from "react";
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
import { RefreshCw, ExternalLink, AlertCircle, Clock } from "lucide-react";

interface TaskItem {
  id: string;
  provider: string | null;
  model: string;
  type: string;
  prompt: string;
  status: string;
  progress: number;
  result_urls_json: string | null;
  error_message: string | null;
  attempts_json: string;
  created_at: string;
}

interface Stats {
  total: number;
  completed: number;
  failed: number;
  processing: number;
  pending: number;
}

const STATUS_VARIANT: Record<string, "success" | "destructive" | "warning" | "muted"> = {
  completed: "success",
  failed: "destructive",
  processing: "warning",
  pending: "muted",
};

const STATUS_LABEL: Record<string, string> = {
  completed: "مكتملة",
  failed: "فاشلة",
  processing: "جارية",
  pending: "بالانتظار",
};

const TYPE_LABEL: Record<string, string> = {
  image: "صورة",
  video: "فيديو",
  merge: "دمج",
  script: "سكريبت",
  voice: "صوت",
  captions: "سبتايتل",
};

export function TaskPanel() {
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [stats, setStats] = useState<Stats>({ total: 0, completed: 0, failed: 0, processing: 0, pending: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadTasks = useCallback(async () => {
    try {
      const resp = await fetch("/api/tasks?limit=20", { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      setTasks(data.tasks || []);
      setStats(data.stats || { total: 0, completed: 0, failed: 0, processing: 0, pending: 0 });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "فشل تحميل المهام");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTasks();
    // تحديث تلقائي كل 5 ثوانٍ
    const interval = setInterval(loadTasks, 5000);
    return () => clearInterval(interval);
  }, [loadTasks]);

  function parseUrls(json: string | null): string[] {
    if (!json) return [];
    try {
      const arr = JSON.parse(json);
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  function parseAttemptsCount(json: string): number {
    try {
      const arr = JSON.parse(json);
      return Array.isArray(arr) ? arr.length : 0;
    } catch {
      return 0;
    }
  }

  return (
    <Card className="lg:col-span-1 flex flex-col">
      <CardHeader className="pb-4">
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="text-lg">لوحة المهام</CardTitle>
            <CardDescription className="text-xs mt-1">
              تتحدث تلقائيًا كل 5 ثوانٍ
            </CardDescription>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => loadTasks()}
            title="تحديث الآن"
            aria-label="تحديث"
          >
            <RefreshCw className="h-4 w-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 flex-1">
        {/* شرائح الإحصائيات */}
        <div className="grid grid-cols-4 gap-2">
          <StatChip label="الإجمالي" value={stats.total} variant="muted" />
          <StatChip label="مكتملة" value={stats.completed} variant="success" />
          <StatChip label="فاشلة" value={stats.failed} variant="destructive" />
          <StatChip label="جارية" value={stats.processing + stats.pending} variant="warning" />
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-md bg-destructive/10 p-2 text-xs text-destructive">
            <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
        )}

        {/* قائمة المهام */}
        <div className="space-y-2 flex-1 overflow-y-auto max-h-[28rem] scroll-thin pe-1">
          {loading ? (
            <div className="text-center py-8 text-sm text-muted-foreground">جارٍ التحميل…</div>
          ) : tasks.length === 0 ? (
            <div className="text-center py-8 text-sm text-muted-foreground">لا توجد مهام بعد</div>
          ) : (
            tasks.map((t) => {
              const urls = parseUrls(t.result_urls_json);
              const attempts = parseAttemptsCount(t.attempts_json);
              return (
                <div key={t.id} className="rounded-md border p-3 space-y-2 bg-card/50">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge variant="secondary" className="text-[10px]">
                        {TYPE_LABEL[t.type] || t.type}
                      </Badge>
                      <Badge variant={STATUS_VARIANT[t.status] || "muted"} className="text-[10px]">
                        {STATUS_LABEL[t.status] || t.status}
                      </Badge>
                      {attempts > 1 && (
                        <Badge variant="outline" className="text-[10px]">
                          {attempts} محاولات
                        </Badge>
                      )}
                    </div>
                    <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                      <Clock className="h-3 w-3" />
                      {formatTime(t.created_at)}
                    </span>
                  </div>
                  <div className="text-[10px] text-muted-foreground font-mono truncate" dir="ltr">
                    {t.model}
                  </div>
                  {t.prompt && (
                    <div className="text-xs line-clamp-2">{t.prompt}</div>
                  )}
                  {(t.status === "processing" || t.status === "pending") && (
                    <div className="space-y-1">
                      <Progress value={t.progress} />
                      <div className="text-[10px] text-muted-foreground">{t.progress}%</div>
                    </div>
                  )}
                  {t.status === "failed" && t.error_message && (
                    <div className="text-[10px] text-destructive/80 line-clamp-2" title={t.error_message}>
                      {t.error_message}
                    </div>
                  )}
                  {t.status === "completed" && urls.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {urls.map((u, i) => (
                        <a
                          key={i}
                          href={u}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] hover:bg-accent"
                          dir="ltr"
                        >
                          <ExternalLink className="h-3 w-3" />
                          رابط {i + 1}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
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
