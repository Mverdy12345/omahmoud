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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Trash2, Power, RefreshCw, PlusCircle, AlertCircle } from "lucide-react";

interface SafeKey {
  id: string;
  provider: string;
  label: string;
  status: string;
  usage_count: number;
  success_count: number;
  fail_count: number;
  last_used_at: string | null;
  last_error: string | null;
  created_at: string;
  masked: string;
}

const STATUS_VARIANT: Record<string, "success" | "warning" | "muted" | "destructive"> = {
  active: "success",
  exhausted: "warning",
  disabled: "muted",
};

const STATUS_LABEL: Record<string, string> = {
  active: "نشط",
  exhausted: "مستنزف",
  disabled: "معطّل",
};

const PROVIDER_LABEL: Record<string, string> = {
  kie: "kie.ai",
  cometapi: "CometAPI",
};

export function KeyManager() {
  const [keys, setKeys] = useState<SafeKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // حقول النموذج
  const [provider, setProvider] = useState<string>("kie");
  const [label, setLabel] = useState<string>("");
  const [apiKey, setApiKey] = useState<string>("");

  const loadKeys = useCallback(async () => {
    try {
      const resp = await fetch("/api/keys", { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      setKeys(Array.isArray(data) ? data : data.keys || []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "فشل تحميل المفاتيح");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadKeys();
  }, [loadKeys]);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!apiKey.trim()) {
      setError("المفتاح مطلوب");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const resp = await fetch("/api/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, api_key: apiKey.trim(), label: label.trim() }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data?.error || `HTTP ${resp.status}`);
      }
      setApiKey("");
      setLabel("");
      await loadKeys();
    } catch (err) {
      setError(err instanceof Error ? err.message : "فشل إضافة المفتاح");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggle(id: string, currentStatus: string) {
    const next = currentStatus === "disabled" ? "active" : "disabled";
    try {
      const resp = await fetch(`/api/keys/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: next }),
      });
      if (!resp.ok) {
        const data = await resp.json().catch(() => null);
        throw new Error(data?.error || `HTTP ${resp.status}`);
      }
      await loadKeys();
    } catch (err) {
      setError(err instanceof Error ? err.message : "فشل التحديث");
    }
  }

  async function handleDelete(id: string) {
    if (!confirm("تأكيد حذف المفتاح؟")) return;
    try {
      const resp = await fetch(`/api/keys/${id}`, { method: "DELETE" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      await loadKeys();
    } catch (err) {
      setError(err instanceof Error ? err.message : "فشل الحذف");
    }
  }

  return (
    <Card className="lg:col-span-1 flex flex-col">
      <CardHeader className="pb-4">
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="text-lg">مدير المفاتيح</CardTitle>
            <CardDescription className="text-xs mt-1">
              إدارة مفاتيح المزودين — التجربة تسلسلية
            </CardDescription>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => loadKeys()}
            title="تحديث"
            aria-label="تحديث"
          >
            <RefreshCw className="h-4 w-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 flex-1">
        {/* النص التوضيحي الثابت */}
        <div className="rounded-md bg-muted/50 p-3 text-xs text-muted-foreground leading-relaxed">
          أضف عدة مفاتيح لكل مزود — التجربة تسلسلية (أول مفتاح ثم التالي ثم التالي) مع تبديل فوري تلقائي عند أي خطأ أو نفاد رصيد دون توقف.
        </div>

        {/* نموذج الإضافة */}
        <form onSubmit={handleAdd} className="space-y-3">
          <div className="grid grid-cols-1 gap-2">
            <div className="space-y-1">
              <Label htmlFor="provider">المزود</Label>
              <Select value={provider} onValueChange={setProvider}>
                <SelectTrigger id="provider" aria-label="المزود">
                  <SelectValue placeholder="اختر المزود" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="kie">kie.ai</SelectItem>
                  <SelectItem value="cometapi">CometAPI</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="label">تسمية اختيارية</Label>
              <Input
                id="label"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="مثال: حساب العمل"
                maxLength={100}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="apikey">المفتاح</Label>
              <Input
                id="apikey"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="ضع المفتاح هنا"
                required
                autoComplete="off"
                dir="ltr"
              />
            </div>
          </div>
          <Button type="submit" disabled={submitting} className="w-full">
            <PlusCircle className="h-4 w-4" />
            {submitting ? "جارٍ الإضافة…" : "إضافة المفتاح"}
          </Button>
        </form>

        {error && (
          <div className="flex items-start gap-2 rounded-md bg-destructive/10 p-2 text-xs text-destructive">
            <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
        )}

        {/* قائمة المفاتيح */}
        <div className="space-y-2 flex-1 overflow-y-auto max-h-96 scroll-thin pe-1">
          {loading ? (
            <div className="text-center py-8 text-sm text-muted-foreground">جارٍ التحميل…</div>
          ) : keys.length === 0 ? (
            <div className="text-center py-8 text-sm text-muted-foreground">لا توجد مفاتيح بعد</div>
          ) : (
            keys.map((k) => (
              <div
                key={k.id}
                className="rounded-md border p-3 space-y-2 bg-card/50"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Badge variant="outline" className="font-mono text-xs">
                      {PROVIDER_LABEL[k.provider] || k.provider}
                    </Badge>
                    {k.label && (
                      <span className="text-xs text-muted-foreground truncate">{k.label}</span>
                    )}
                  </div>
                  <Badge variant={STATUS_VARIANT[k.status] || "muted"}>
                    {STATUS_LABEL[k.status] || k.status}
                  </Badge>
                </div>
                <div className="font-mono text-xs break-all" dir="ltr">
                  {k.masked}
                </div>
                <div className="grid grid-cols-3 gap-1 text-[10px] text-muted-foreground">
                  <div>الاستخدام: {k.usage_count}</div>
                  <div>نجاح: {k.success_count}</div>
                  <div>فشل: {k.fail_count}</div>
                </div>
                {k.last_error && (
                  <div className="text-[10px] text-destructive/80 line-clamp-2" title={k.last_error}>
                    آخر خطأ: {k.last_error}
                  </div>
                )}
                <div className="flex items-center gap-1 pt-1">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleToggle(k.id, k.status)}
                    className="h-7 text-xs flex-1"
                  >
                    <Power className="h-3 w-3" />
                    {k.status === "disabled" ? "تنشيط" : "تعطيل"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => handleDelete(k.id)}
                    className="h-7 text-xs text-destructive hover:text-destructive"
                    aria-label="حذف"
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </CardContent>
    </Card>
  );
}
