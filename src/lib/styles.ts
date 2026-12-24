/**
 * سجل الستايلات المدعومة لرندر الشورتس (Remotion).
 *
 * هذا المصدر الوحيد للأسماء على جانب التطبيق (MCP + Dashboard + API).
 * التنفيذ البصري الفعلي موجود في remotion/src/styles.ts — يجب أن تبقى
 * معرّفات (id) الستايلات متطابقة بين الملفين. إضافة ستايل جديد تعني
 * تحديث الملفين معًا.
 */

export interface RenderStyle {
  id: string;
  /** الاسم بالعربية كما يظهر للعميل */
  nameAr: string;
  /** وصف مختصر بالعربية (يظهر في list_styles والداشبورد) */
  descAr: string;
}

export const RENDER_STYLES: RenderStyle[] = [
  {
    id: "clean-dark",
    nameAr: "داكن أنيق",
    descAr: "خلفية كحلية متدرجة، كابشن أبيض مع لمسة سماوية — مناسب للمحتوى المعرفي",
  },
  {
    id: "neon-pop",
    nameAr: "نيون حيوي",
    descAr: "بنفسجي/وردي بصري حيوي مع توهج — مناسب للمحتوى الترفيهي السريع",
  },
  {
    id: "minimal-light",
    nameAr: "فاتح بسيط",
    descAr: "خلفية كريمية هادئة ونص داكن — مناسب للمحتوى التعليمي الهادئ",
  },
  {
    id: "collage",
    nameAr: "كولاج",
    descAr: "كولاج: خريطة ورق قديمة + عناصر ورقية مقصوصة تدخل مع الكلام، كاميرا ثابتة",
  },
];

export const DEFAULT_STYLE_ID = "clean-dark";

export function isValidStyle(id: string | undefined | null): boolean {
  if (!id) return false;
  return RENDER_STYLES.some((s) => s.id === id);
}

export function styleNames(): string[] {
  return RENDER_STYLES.map((s) => s.id);
}
