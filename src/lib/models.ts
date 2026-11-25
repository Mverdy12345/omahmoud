/**
 * سجل الموديلات (MODELS) — الموديلان المدمجان + الأسماء البديلة + التجاوز بمتغيرات البيئة.
 */

export type ProviderId = "kie" | "cometapi";
export type TaskProvider = ProviderId | "merger";
export type MediaType = "image" | "video" | "merge";

export interface ModelDef {
  canonical: string;
  aliases: string[];
  type: MediaType;
  providers: ProviderId[];
  providerModel: Record<ProviderId, string>;
}

/** توحيد اسم موديل (إزالة الفوضى في الفواصل بين النقاط والشرطات) — يقبل النقاط ويوحّدها للشرطات إن سُجّل كذلك. */
export function normalizeModelName(name: string): string {
  if (!name) return "";
  let n = name.trim();
  // نقبل gpt-image-2.6 و gpt-image-2-6 — نتركها كما هي ثم نطابق على aliases
  return n;
}

function envOr(name: string, fallback: string): string {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : fallback;
}

/** الموديلان المدمجان — أسماء قابلة للتجاوز بمتغيرات البيئة. */
export const MODELS: ModelDef[] = [
  {
    canonical: "gpt-image-2-6/flare-text-to-image",
    aliases: [
      "gpt-image-2-6/flare-text-to-image",
      "gpt-image-2.6/flare-text-to-image",
      "gpt-image-2-6 flare-text-to-image",
    ],
    type: "image",
    providers: ["kie", "cometapi"],
    providerModel: {
      kie: envOr("KIE_IMAGE_MODEL", "gpt-image-2-6/flare-text-to-image"),
      cometapi: envOr("COMETAPI_IMAGE_MODEL", "gpt-image-2.6-flare-text-to-image"),
    },
  },
  {
    canonical: "grok-imagine-video-1-5-preview",
    aliases: [
      "grok-imagine-video-1-5-preview",
      "grok-imagine-video-1.5-preview",
      "grok-imagine-video-15-preview",
    ],
    type: "video",
    providers: ["kie", "cometapi"],
    providerModel: {
      kie: envOr("KIE_VIDEO_MODEL", "grok-imagine-video-1-5-preview"),
      cometapi: envOr("COMETAPI_VIDEO_MODEL", "grok-imagine-video-1-5-preview"),
    },
  },
];

export function findModel(name: string): ModelDef | null {
  if (!name) return null;
  const n = name.trim().toLowerCase();
  for (const m of MODELS) {
    const candidates = [m.canonical, ...m.aliases].map((c) => c.toLowerCase());
    if (candidates.includes(n)) return m;
    // مقارنة مرنة: استبدال النقاط بالشرطات
    const flex = n.replace(/\./g, "-");
    if (candidates.includes(flex)) return m;
  }
  return null;
}

/** قائمة الموديلات لعرضها في /api/health */
export function listModelsForHealth(): Array<{
  canonical: string;
  type: MediaType;
  providers: ProviderId[];
}> {
  return MODELS.map((m) => ({
    canonical: m.canonical,
    type: m.type,
    providers: m.providers,
  }));
}
