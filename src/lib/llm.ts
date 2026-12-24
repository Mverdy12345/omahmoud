/**
 * توليد السكريبت من الموضوع بمفتاح LLM اختياري (متوافق مع OpenAI Chat Completions).
 *
 * متغيرات البيئة (كلها اختيارية — بدونها تعود الدالة null ويُطلب من الوكيل كتابة السكريبت):
 * - LLM_API_KEY   المفتاح (إلزامي لتفعيل التوليد)
 * - LLM_BASE_URL  عنوان الـAPI (افتراضي https://api.openai.com/v1)
 * - LLM_MODEL     اسم الموديل (افتراضي gpt-4o-mini)
 *
 * لا أسرار في الكود — المفتاح من البيئة فقط.
 */

import { SCRIPT_FORMAT_INSTRUCTIONS } from "./script-format";

const LLM_TIMEOUT_MS = 30_000;

function llmConfig(): { key: string; baseUrl: string; model: string } | null {
  const key = process.env.LLM_API_KEY?.trim();
  if (!key) return null;
  const baseUrl = process.env.LLM_BASE_URL?.trim().replace(/\/+$/, "") || "https://api.openai.com/v1";
  const model = process.env.LLM_MODEL?.trim() || "gpt-4o-mini";
  return { key, baseUrl, model };
}

export function llmConfigured(): boolean {
  return llmConfig() !== null;
}

/** توليد سكريبت بالصيغة الثابتة من موضوع — null عند غياب المفتاح أو فشل النداء */
export async function generateScriptFromTopic(topic: string): Promise<string | null> {
  const cfg = llmConfig();
  if (!cfg || !topic.trim()) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);

  try {
    const resp = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.key}`,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.8,
        max_tokens: 1200,
        messages: [
          {
            role: "system",
            content:
              "أنت كاتب سكريبتات شورتس فيديو بالعربية المصرية. تكتب نصوصًا منطوقة جاهزة للتعليق الصوتي.\n" +
              SCRIPT_FORMAT_INSTRUCTIONS,
          },
          { role: "user", content: `موضوع الفيديو: ${topic.trim()}` },
        ],
      }),
    });

    if (!resp.ok) {
      console.error("[llm] script generation failed:", resp.status, (await resp.text()).slice(0, 300));
      return null;
    }

    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content?.trim();
    return text && text.length > 20 ? text : null;
  } catch (err) {
    console.error("[llm] script generation error:", err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
