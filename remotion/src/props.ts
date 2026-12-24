/**
 * أنواع بيانات الإدخال لكومبوزيشن VerticalShort — مطابقة لـprops.json
 * الذي يكتبه worker/assemble.py (عقد ثابت بين الـworker والرندر).
 *
 * ملاحظة: هنا type aliases وليست interfaces — لأن Composition في Remotion
 * تشترط توافق Props مع Record<string, unknown> والـinterfaces لا ترضى عنها TS.
 */

export type CaptionWord = {
  word: string;
  start: number;
  end: number;
};

export type CaptionGroup = {
  /** اسم القسم الذي تنتمي إليه المجموعة (hook/bodyN/cta) */
  section: string;
  start: number;
  end: number;
  words: CaptionWord[];
};

export type ScriptSection = {
  name: string;
  text: string;
  start: number;
  end: number;
};

export type RenderProps = {
  /** معرف الستايل — مطابق لremotion/src/styles.ts */
  style: string;
  /** المدة الكلية بالثواني */
  durationSec: number;
  fps: 30;
  hook: string;
  cta: string;
  sections: ScriptSection[];
  /** مجموعات الكابشن الكاريوكي (مسبقة الحساب في الـworker) */
  groups: CaptionGroup[];
};
