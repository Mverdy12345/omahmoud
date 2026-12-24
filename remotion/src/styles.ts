/**
 * التنفيذ البصري للستايلات — المعرّفات يجب أن تطابق src/lib/styles.ts على جانب التطبيق.
 * (clean-dark / neon-pop / minimal-light / collage)
 */

export interface StyleDef {
  /** تدرج الخلفية (CSS linear-gradient) — غير مستخدم في الكولاج */
  background: string;
  /** لون النص الأساسي */
  textColor: string;
  /** لون إبراز الكلمة النشطة في الكابشن */
  accentColor: string;
  /** لون شريط/عنصر تزييني */
  decorationColor: string;
  /** لون ظل الكابشن للقراءة */
  shadowColor: string;
}

export const STYLES: Record<string, StyleDef> = {
  "clean-dark": {
    background: "linear-gradient(160deg, #0b1220 0%, #16233c 55%, #1e2f4d 100%)",
    textColor: "#f1f5f9",
    accentColor: "#38bdf8",
    decorationColor: "rgba(56, 189, 248, 0.35)",
    shadowColor: "rgba(2, 6, 23, 0.85)",
  },
  "neon-pop": {
    background: "linear-gradient(150deg, #1e0a3c 0%, #4c1d95 50%, #831843 100%)",
    textColor: "#fdf4ff",
    accentColor: "#f0abfc",
    decorationColor: "rgba(240, 171, 252, 0.4)",
    shadowColor: "rgba(24, 3, 48, 0.9)",
  },
  "minimal-light": {
    background: "linear-gradient(165deg, #fdf6ec 0%, #f5e9d7 60%, #efe0c8 100%)",
    textColor: "#1c1917",
    accentColor: "#b45309",
    decorationColor: "rgba(180, 83, 9, 0.25)",
    shadowColor: "rgba(255, 251, 235, 0.9)",
  },
  // كولاج: خلفية ورقة قديمة + عناصر مقصوصة (الرسم في Collage.tsx — مش تدرج)
  collage: {
    background: "#ece0c6",
    textColor: "#f8f4ea",
    accentColor: "#f0b357",
    decorationColor: "rgba(176, 137, 84, 0.35)",
    shadowColor: "rgba(30, 20, 8, 0.9)",
  },
};

export function getStyle(id: string): StyleDef {
  return STYLES[id] ?? STYLES["clean-dark"];
}
