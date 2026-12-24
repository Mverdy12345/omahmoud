"use client";

import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

interface HealthState {
  ok: boolean;
  database: string;
  mcpEndpoint: string;
  render: {
    repo: string;
    dispatchConfigured: boolean;
    styles: string[];
    llmScriptGeneration: boolean;
  };
  merger: { base: string; healthy: boolean };
  authRequired: boolean;
}

/**
 * الهيدر — يعرض حالة /api/health.
 * شارة «Turso متصل» خضراء / «غير متصل» حمراء.
 */
export function Header() {
  const [health, setHealth] = useState<HealthState | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    const fetchHealth = async () => {
      try {
        const resp = await fetch("/api/health", { cache: "no-store" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        if (mounted) {
          setHealth(data);
          setLoading(false);
        }
      } catch {
        if (mounted) {
          setHealth(null);
          setLoading(false);
        }
      }
    };
    fetchHealth();
    const interval = setInterval(fetchHealth, 15_000);
    return () => {
      mounted = false;
      clearInterval(interval);
    };
  }, []);

  const tursoOk = health?.database === "turso-connected" && health.ok;
  const mergerOk = health?.merger?.healthy ?? false;
  const renderOk = health?.render?.dispatchConfigured ?? false;

  return (
    <header className="sticky top-0 z-40 w-full border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="container mx-auto flex h-16 items-center justify-between px-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground font-bold">
            M
          </div>
          <div className="flex flex-col">
            <h1 className="text-base font-semibold leading-tight">Shorts Pipeline</h1>
            <p className="text-xs text-muted-foreground leading-tight">خادم MCP لخط إنتاج الشورتس</p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {loading ? (
            <Badge variant="muted">جارٍ الفحص…</Badge>
          ) : (
            <>
              <Badge variant={tursoOk ? "success" : "destructive"}>
                {tursoOk ? "Turso متصل" : "Turso غير متصل"}
              </Badge>
              <Badge variant={renderOk ? "success" : "warning"}>
                {renderOk ? "الرندر جاهز" : "رندر: أضف GH_DISPATCH_TOKEN"}
              </Badge>
              <Badge variant={mergerOk ? "success" : "warning"}>
                {mergerOk ? "خدمة الدمج جاهزة" : "خدمة الدمج غير جاهزة"}
              </Badge>
              {health?.authRequired && (
                <Badge variant="secondary">محمي بـ Token</Badge>
              )}
            </>
          )}
        </div>
      </div>
    </header>
  );
}
