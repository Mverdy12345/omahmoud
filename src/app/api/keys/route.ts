import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, listApiKeys, findDuplicateKey, insertApiKey } from "@/lib/turso";
import { listSafeKeys } from "@/lib/keys";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/keys — قائمة المفاتيح كاملة مع إخفاء المفاتيح دائمًا (maskKey).
 */
export async function GET() {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[keys] ensureSchema failed:", err);
  }
  const keys = await listSafeKeys();
  return NextResponse.json({ keys }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * POST /api/keys {provider, api_key, label?} — رفض التكرار لنفس المزود.
 */
export async function POST(req: NextRequest) {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[keys] ensureSchema failed:", err);
  }

  let body: { provider?: string; api_key?: string; label?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "JSON غير صالح" }, { status: 400 });
  }

  const provider = (body.provider || "").trim().toLowerCase();
  const apiKey = (body.api_key || "").trim();
  const label = (body.label || "").trim();

  if (!provider) {
    return NextResponse.json({ error: "provider مطلوب" }, { status: 400 });
  }
  if (!["kie", "cometapi"].includes(provider)) {
    return NextResponse.json({ error: "provider غير مدعوم (متاح: kie, cometapi)" }, { status: 400 });
  }
  if (!apiKey) {
    return NextResponse.json({ error: "api_key مطلوب" }, { status: 400 });
  }

  // رفض التكرار
  const existing = await findDuplicateKey(provider, apiKey);
  if (existing) {
    return NextResponse.json(
      { error: "هذا المفتاح موجود بالفعل لنفس المزود" },
      { status: 409 }
    );
  }

  try {
    const row = await insertApiKey(provider, apiKey, label);
    // إعادة الصف مع المفتاح مُقنّعًا فقط
    const { maskKey } = await import("@/lib/keys");
    return NextResponse.json(
      {
        id: row.id,
        provider: row.provider,
        label: row.label,
        status: row.status,
        masked: maskKey(row.api_key),
        created_at: row.created_at,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[keys] insert failed:", err);
    return NextResponse.json({ error: "فشل إضافة المفتاح" }, { status: 500 });
  }
}

// لتفادي تحذيرات unused
export const _listApiKeys = listApiKeys;
