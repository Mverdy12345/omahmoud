import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, getApiKey, updateApiKey, deleteApiKey } from "@/lib/turso";
import { maskKey } from "@/lib/keys";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PATCH /api/keys/{id} {status, label?} — تعطيل/تنشيط يدوي + تحديث التسمية */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[keys/[id]] ensureSchema failed:", err);
  }

  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: "id مطلوب" }, { status: 400 });
  }

  let body: { status?: string; label?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "JSON غير صالح" }, { status: 400 });
  }

  const existing = await getApiKey(id);
  if (!existing) {
    return NextResponse.json({ error: "المفتاح غير موجود" }, { status: 404 });
  }

  const patch: { status?: string; label?: string } = {};
  if (body.status) {
    const s = body.status.toLowerCase();
    if (!["active", "exhausted", "disabled"].includes(s)) {
      return NextResponse.json({ error: "status غير صالح (متاح: active, exhausted, disabled)" }, { status: 400 });
    }
    patch.status = s;
  }
  if (typeof body.label === "string") {
    patch.label = body.label.slice(0, 100);
  }

  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: "لا حقول للتحديث" }, { status: 400 });
  }

  const updated = await updateApiKey(id, patch);
  if (!updated) {
    return NextResponse.json({ error: "فشل التحديث" }, { status: 500 });
  }
  return NextResponse.json({
    id: updated.id,
    provider: updated.provider,
    label: updated.label,
    status: updated.status,
    masked: maskKey(updated.api_key),
  });
}

/** DELETE /api/keys/{id} — حذف المفتاح */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[keys/[id]] ensureSchema failed:", err);
  }
  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: "id مطلوب" }, { status: 400 });
  }
  const existing = await getApiKey(id);
  if (!existing) {
    return NextResponse.json({ error: "المفتاح غير موجود" }, { status: 404 });
  }
  await deleteApiKey(id);
  return new NextResponse(null, { status: 204 });
}
