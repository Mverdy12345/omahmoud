import {
  getDb,
  listApiKeys as listApiKeysDb,
  updateApiKey,
  type ApiKeyRow,
} from "./turso";
import { classifyProviderError, type ErrorClass } from "./errors";

/**
 * نظام المفاتيح المتسلسلة.
 * - الترتيب: created_at ASC, id ASC (ترتيب الإضافة — ليس round-robin)
 * - المفاتيح المعطّلة (disabled) مُستبعدة؛ المستنزفة (exhausted) تبقى في القاعدة.
 * - maskKey: إخفاء دائم في كل الاستجابات.
 */

export interface SafeKey {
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

/** إخفاء المفتاح: أول 7 أحرف + •••••••• + آخر 4. للمفاتيح القصيرة: أول 3 + •••• */
export function maskKey(key: string): string {
  if (!key) return "";
  const k = String(key);
  if (k.length <= 11) {
    return k.length <= 3 ? "••••" : k.slice(0, 3) + "••••";
  }
  return `${k.slice(0, 7)}••••••••${k.slice(-4)}`;
}

/** تحويل صف القاعدة إلى نسخة آمنة للإرسال (بدون المفتاح الكامل) */
export function toSafeKey(row: ApiKeyRow): SafeKey {
  return {
    id: row.id,
    provider: row.provider,
    label: row.label,
    status: row.status,
    usage_count: row.usage_count,
    success_count: row.success_count,
    fail_count: row.fail_count,
    last_used_at: row.last_used_at,
    last_error: row.last_error,
    created_at: row.created_at,
    masked: maskKey(row.api_key),
  };
}

/** تجلب كل المفاتيح غير المعطّلة لهذه المزودات بالترتيب التسلسلي الصارم. */
export async function getKeyPool(providers: string[]): Promise<ApiKeyRow[]> {
  if (providers.length === 0) return [];
  const db = getDb();
  const placeholders = providers.map(() => "?").join(", ");
  const sql = `SELECT * FROM api_keys
    WHERE status != 'disabled' AND provider IN (${placeholders})
    ORDER BY created_at ASC, id ASC`;
  const r = await db.execute({ sql, args: providers });
  return r.rows.map((row) => {
    const rr = row as Record<string, unknown>;
    return {
      id: String(rr.id),
      provider: String(rr.provider ?? ""),
      label: String(rr.label ?? ""),
      api_key: String(rr.api_key ?? ""),
      status: String(rr.status ?? "active"),
      usage_count: Number(rr.usage_count ?? 0),
      success_count: Number(rr.success_count ?? 0),
      fail_count: Number(rr.fail_count ?? 0),
      last_used_at: (rr.last_used_at as string) ?? null,
      last_checked_at: (rr.last_checked_at as string) ?? null,
      last_error: (rr.last_error as string) ?? null,
      created_at: String(rr.created_at ?? ""),
    };
  });
}

/** تحديث عدّادات المفتاح بعد محاولة استخدام */
export async function markKeyUsage(
  id: string,
  opts: { success?: boolean; failed?: boolean; error?: string; exhausted?: boolean; disabled?: boolean }
): Promise<void> {
  const patch: Partial<ApiKeyRow> = {
    last_used_at: new Date().toISOString(),
    last_checked_at: new Date().toISOString(),
  };
  if (opts.error) patch.last_error = opts.error.slice(0, 500);
  if (opts.success) {
    patch.usage_count = 1; // placeholder — سنزيد فعليًا بـ SQL
    patch.success_count = 1;
  }
  if (opts.failed) {
    patch.usage_count = 1;
    patch.fail_count = 1;
  }
  if (opts.exhausted) patch.status = "exhausted";
  if (opts.disabled) patch.status = "disabled";
  // نزيد العدّادات بتحديث SQL صريح لتجنب التراكم
  const db = getDb();
  const sets: string[] = ["last_used_at = ?", "last_checked_at = ?"];
  const args: (string | number | null)[] = [patch.last_used_at as string, patch.last_checked_at as string];
  if (opts.error) {
    sets.push("last_error = ?");
    args.push(opts.error.slice(0, 500));
  }
  if (opts.success) {
    sets.push("usage_count = usage_count + 1", "success_count = success_count + 1");
  }
  if (opts.failed) {
    sets.push("usage_count = usage_count + 1", "fail_count = fail_count + 1");
  }
  if (opts.exhausted) {
    sets.push("status = 'exhausted'");
  }
  if (opts.disabled) {
    sets.push("status = 'disabled'");
  }
  await db.execute({ sql: `UPDATE api_keys SET ${sets.join(", ")} WHERE id = ?`, args: [...args, id] });
}

/** تصنيف خطأ المزود — مستخرج من errors.ts لكن مرتبط بنظام المفاتيح هنا */
export { classifyProviderError, type ErrorClass };

export async function listSafeKeys(): Promise<SafeKey[]> {
  const keys = await listApiKeysDb();
  return keys.map(toSafeKey);
}

export { updateApiKey };
