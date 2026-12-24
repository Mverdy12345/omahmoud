/**
 * صيغة السكريبت المتفق عليها بين الوكيل/المولد والرندر (عقد ثابت).
 *
 * الصيغة:
 *   HOOK: جملة الافتتاح القوية
 *   BODY:
 *   - النقطة الأولى
 *   - النقطة الثانية
 *   CTA: جملة الختام / الدعوة لاتخاذ إجراء
 *
 * المُحلِّل متسامح: أي نص لا يتبع الصيغة يُقبل كمتن سرد خطي.
 */

export interface ParsedScript {
  hook: string;
  body: string[];
  cta: string;
}

export const SCRIPT_TEMPLATE = `HOOK: (جملة افتتاحية قوية تُقال في أول 3-5 ثوانٍ وتلفت الانتباه)
BODY:
- (النقطة الأولى من المحتوى — جملة أو جملتان)
- (النقطة الثانية)
- (النقطة الثالثة — حسب الحاجة)
CTA: (الختام: دعوة للمتابعة أو السؤال أو الإجراء المطلوب)`;

export const SCRIPT_FORMAT_INSTRUCTIONS = `اكتب السكريبت بالعربية المصرية الدارجة وبالصيغة التالية بالضبط:
HOOK: <جملة افتتاحية قوية قصيرة>
BODY:
- <نقطة 1>
- <نقطة 2>
- <نقطة 3>
CTA: <دعوة ختامية قصيرة>
اجعل مجموع المحتوى بين 80 و150 كلمة (يتحول إلى فيديو 45-75 ثانية تقريبًا). لا تضف أي عناوين أو وسوم أخرى غير HOOK/BODY/CTA.`;

/** أقصى طول مسموح للسكريبت الوارد من العميل (حماية من الطلبات العملاقة) */
export const MAX_SCRIPT_LENGTH = 12_000;
/** أقصى طول مسموح للموضوع */
export const MAX_TOPIC_LENGTH = 300;

/**
 * تحليل نص السكريبت إلى أقسامه. يتسامح مع التنسيقات المختلفة:
 * - إن لم يجد HOOK → أول جملة تصبح هوكًا
 * - إن لم يجد BODY → النص كله متن
 * - إن لم يجد CTA → يُترك فارغًا (لا كارت ختام)
 */
export function parseScript(text: string): ParsedScript {
  const raw = (text || "").trim();
  if (!raw) return { hook: "", body: [], cta: "" };

  let hook = "";
  let cta = "";
  const bodyLines: string[] = [];

  let inBody = false;
  for (const lineRaw of raw.split(/\r?\n/)) {
    const line = lineRaw.trim();
    if (!line) continue;

    const hookMatch = line.match(/^HOOK\s*[:：]\s*(.*)$/i);
    if (hookMatch) {
      hook = hookMatch[1].trim();
      inBody = false;
      continue;
    }
    const ctaMatch = line.match(/^CTA\s*[:：]\s*(.*)$/i);
    if (ctaMatch) {
      cta = ctaMatch[1].trim();
      inBody = false;
      continue;
    }
    if (/^BODY\s*[:：]?\s*$/i.test(line)) {
      inBody = true;
      continue;
    }
    // سطر داخل المتن (مع أو بدون شرطة)
    const bullet = line.replace(/^[-*•·]\s*/, "").trim();
    if (bullet) bodyLines.push(bullet);
  }

  // تفسيرات بديلة عند غياب الصيغة
  if (!hook && bodyLines.length > 0) {
    hook = bodyLines.shift() as string;
  }
  if (bodyLines.length === 0 && hook) {
    // نص من سطر واحد → كله متن والهوك هو نفسه
    bodyLines.push(hook);
  }

  return {
    hook: hook || raw.split(/(?<=[.؟!])\s/)[0] || raw,
    body: bodyLines,
    cta,
  };
}

/** نص إرشادي يُعاد للوكيل عند غياب السكريبت (ليكتبه ويعيد النداء) */
export function buildScriptGuidance(topic: string): string {
  return [
    "SCRIPT_REQUIRED: لم يُرسل سكريبت جاهز، ولا يوجد مفتاح LLM مُهيأ على الخادم لتوليده من الموضوع.",
    `الموضوع: ${topic || "(بدون موضوع)"}`,
    "اكتب أنت السكريبت كاملاً بالصيغة التالية ثم أعد استدعاء make_video مع تمريره في بارامتر script:",
    SCRIPT_TEMPLATE,
  ].join("\n");
}
