/**
 * طبقة تخزين OAuth — عمليات CRUD على جداول oauth_*.
 * كل التوكنات والأكواد تُخزَّن **مُجزّأة** (SHA-256) وليست بصيغتها الخام.
 */

import { getDb, ensureSchema } from "./turso";
import { uuid, nowIso, safeJsonParse } from "./utils";
import {
  sha256Hex,
  expiresAt,
  isExpired,
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  AUTH_CODE_TTL_SECONDS,
  LOGIN_MAX_ATTEMPTS,
  LOGIN_WINDOW_SECONDS,
} from "./oauth";

export interface OAuthClient {
  id: string;
  client_id: string;
  client_secret_hash: string | null;
  redirect_uris: string[];
  client_name: string;
  grant_types: string[];
  token_endpoint_auth_method: string;
  scope: string;
  created_at: string;
}

export interface OAuthTokenRow {
  id: string;
  token_hash: string;
  token_type: "access" | "refresh";
  client_id: string;
  user_id: string;
  scope: string;
  expires_at: string;
  created_at: string;
}

export interface OAuthAuthCodeRow {
  id: string;
  code_hash: string;
  client_id: string;
  redirect_uri: string;
  scope: string;
  code_challenge: string;
  code_challenge_method: string;
  user_id: string;
  expires_at: string;
  created_at: string;
}

// ============ العملاء (Dynamic Client Registration) ============

export async function insertClient(input: {
  client_id: string;
  client_secret_hash?: string | null;
  redirect_uris: string[];
  client_name?: string;
  grant_types?: string[];
  token_endpoint_auth_method?: string;
  scope?: string;
}): Promise<OAuthClient> {
  await ensureSchema();
  const db = getDb();
  const id = uuid();
  await db.execute({
    sql: `INSERT INTO oauth_clients
      (id, client_id, client_secret_hash, redirect_uris_json, client_name, grant_types_json, token_endpoint_auth_method, scope)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      input.client_id,
      input.client_secret_hash ?? null,
      JSON.stringify(input.redirect_uris),
      input.client_name || "",
      JSON.stringify(input.grant_types || ["authorization_code", "refresh_token"]),
      input.token_endpoint_auth_method || "none",
      input.scope || "",
    ],
  });
  return (await getClient(input.client_id))!;
}

export async function getClient(clientId: string): Promise<OAuthClient | null> {
  const db = getDb();
  const r = await db.execute({
    sql: "SELECT * FROM oauth_clients WHERE client_id = ? LIMIT 1",
    args: [clientId],
  });
  if (r.rows.length === 0) return null;
  return rowToClient(r.rows[0]);
}

export async function deleteClient(clientId: string): Promise<void> {
  const db = getDb();
  await db.execute({ sql: "DELETE FROM oauth_clients WHERE client_id = ?", args: [clientId] });
  // حذف التوكنات المرتبطة
  await db.execute({ sql: "DELETE FROM oauth_tokens WHERE client_id = ?", args: [clientId] });
  await db.execute({ sql: "DELETE FROM oauth_auth_codes WHERE client_id = ?", args: [clientId] });
}

// ============ أكواد التفويض ============

export async function insertAuthCode(input: {
  code: string; // خام — يُخزَّن مُجزّى
  client_id: string;
  redirect_uri: string;
  scope: string;
  code_challenge: string;
  code_challenge_method: string;
}): Promise<OAuthAuthCodeRow> {
  const db = getDb();
  const id = uuid();
  const codeHash = sha256Hex(input.code);
  const exp = expiresAt(AUTH_CODE_TTL_SECONDS);
  await db.execute({
    sql: `INSERT INTO oauth_auth_codes
      (id, code_hash, client_id, redirect_uri, scope, code_challenge, code_challenge_method, user_id, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'owner', ?)`,
    args: [id, codeHash, input.client_id, input.redirect_uri, input.scope, input.code_challenge, input.code_challenge_method, exp],
  });
  const r = await db.execute({ sql: "SELECT * FROM oauth_auth_codes WHERE id = ?", args: [id] });
  return rowToAuthCode(r.rows[0]);
}

/** استهلاك كود التفويض: يُرجع الصف إن وُجد وصالح، ثم يُحذف. */
export async function consumeAuthCode(code: string): Promise<OAuthAuthCodeRow | null> {
  const db = getDb();
  const codeHash = sha256Hex(code);
  const r = await db.execute({
    sql: "SELECT * FROM oauth_auth_codes WHERE code_hash = ? LIMIT 1",
    args: [codeHash],
  });
  if (r.rows.length === 0) return null;
  const row = rowToAuthCode(r.rows[0]);
  // احذف الكود (استُهلك)
  await db.execute({ sql: "DELETE FROM oauth_auth_codes WHERE id = ?", args: [row.id] });
  // تحقق من الصلاحية
  if (isExpired(row.expires_at)) return null;
  return row;
}

// ============ التوكنات ============

export async function insertAccessToken(input: {
  token: string; // خام
  client_id: string;
  scope: string;
}): Promise<{ row: OAuthTokenRow; raw: string }> {
  const db = getDb();
  const id = uuid();
  const tokenHash = sha256Hex(input.token);
  const exp = expiresAt(ACCESS_TOKEN_TTL_SECONDS);
  await db.execute({
    sql: `INSERT INTO oauth_tokens (id, token_hash, token_type, client_id, user_id, scope, expires_at)
          VALUES (?, ?, 'access', ?, 'owner', ?, ?)`,
    args: [id, tokenHash, input.client_id, input.scope, exp],
  });
  const r = await db.execute({ sql: "SELECT * FROM oauth_tokens WHERE id = ?", args: [id] });
  return { row: rowToToken(r.rows[0]), raw: input.token };
}

export async function insertRefreshToken(input: {
  token: string; // خام
  client_id: string;
  scope: string;
}): Promise<{ row: OAuthTokenRow; raw: string }> {
  const db = getDb();
  const id = uuid();
  const tokenHash = sha256Hex(input.token);
  const exp = expiresAt(REFRESH_TOKEN_TTL_SECONDS);
  await db.execute({
    sql: `INSERT INTO oauth_tokens (id, token_hash, token_type, client_id, user_id, scope, expires_at)
          VALUES (?, ?, 'refresh', ?, 'owner', ?, ?)`,
    args: [id, tokenHash, input.client_id, input.scope, exp],
  });
  const r = await db.execute({ sql: "SELECT * FROM oauth_tokens WHERE id = ?", args: [id] });
  return { row: rowToToken(r.rows[0]), raw: input.token };
}

/** التحقق من access token: يُرجع الصف إن وُجد ولم تنتهِ صلاحيته. */
export async function validateAccessToken(token: string): Promise<OAuthTokenRow | null> {
  const db = getDb();
  const tokenHash = sha256Hex(token);
  const r = await db.execute({
    sql: "SELECT * FROM oauth_tokens WHERE token_hash = ? AND token_type = 'access' LIMIT 1",
    args: [tokenHash],
  });
  if (r.rows.length === 0) return null;
  const row = rowToToken(r.rows[0]);
  if (isExpired(row.expires_at)) return null;
  return row;
}

/** استهلاك refresh token: يُرجع الصف إن وُجد وصالح، ثم يُحذف (لإصدار زوج جديد). */
export async function consumeRefreshToken(token: string): Promise<OAuthTokenRow | null> {
  const db = getDb();
  const tokenHash = sha256Hex(token);
  const r = await db.execute({
    sql: "SELECT * FROM oauth_tokens WHERE token_hash = ? AND token_type = 'refresh' LIMIT 1",
    args: [tokenHash],
  });
  if (r.rows.length === 0) return null;
  const row = rowToToken(r.rows[0]);
  await db.execute({ sql: "DELETE FROM oauth_tokens WHERE id = ?", args: [row.id] });
  if (isExpired(row.expires_at)) return null;
  return row;
}

/** حذف كل توكنات عميل معين (إعادة تعيين) */
export async function revokeAllClientTokens(clientId: string): Promise<void> {
  const db = getDb();
  await db.execute({ sql: "DELETE FROM oauth_tokens WHERE client_id = ?", args: [clientId] });
}

/**
 * إبطال توكن واحد (access أو refresh) بالقيمة الخام.
 * يُستخدم في POST /oauth/revoke (RFC 7009).
 * يعيد عدد الصفوف المحذوفة (0 = لم يُعثر عليه، >0 = أُبطل).
 */
export async function revokeToken(rawToken: string): Promise<number> {
  const db = getDb();
  const tokenHash = sha256Hex(rawToken);
  const r = await db.execute({
    sql: "DELETE FROM oauth_tokens WHERE token_hash = ?",
    args: [tokenHash],
  });
  return Number(r.rowsAffected ?? 0);
}

// ============ Rate Limiting لتسجيل الدخول ============

/** تسجيل محاولة تسجيل دخول (نجاح أو فشل) */
export async function recordLoginAttempt(ip: string, success: boolean): Promise<void> {
  const db = getDb();
  await db.execute({
    sql: "INSERT INTO oauth_login_attempts (id, ip, success, created_at) VALUES (?, ?, ?, ?)",
    args: [uuid(), ip || "unknown", success ? 1 : 0, nowIso()],
  });
}

/** هل IP محظور الآن لتجاوز حد المحاولات الفاشلة؟ */
export async function isLoginBlocked(ip: string): Promise<{ blocked: boolean; remaining: number }> {
  const db = getDb();
  const since = new Date(Date.now() - LOGIN_WINDOW_SECONDS * 1000).toISOString();
  const r = await db.execute({
    sql: "SELECT COUNT(*) AS c FROM oauth_login_attempts WHERE ip = ? AND success = 0 AND created_at > ?",
    args: [ip || "unknown", since],
  });
  const row = r.rows[0] as Record<string, unknown> | undefined;
  const failed = Number(row?.c ?? 0);
  return {
    blocked: failed >= LOGIN_MAX_ATTEMPTS,
    remaining: Math.max(0, LOGIN_MAX_ATTEMPTS - failed),
  };
}

/** تنظيف محاولات تسجيل الدخول القديمة (يُستدعى دوريًا) */
export async function cleanupOldLoginAttempts(): Promise<number> {
  const db = getDb();
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const r = await db.execute({
    sql: "DELETE FROM oauth_login_attempts WHERE created_at < ?",
    args: [cutoff],
  });
  return Number(r.rowsAffected ?? 0);
}

/** تنظيف التوكنات والأكواد المنتهية (يُستدعى دوريًا) */
export async function cleanupExpiredOAuthTokens(): Promise<number> {
  const db = getDb();
  const now = nowIso();
  let count = 0;
  const r1 = await db.execute({ sql: "DELETE FROM oauth_tokens WHERE expires_at < ?", args: [now] });
  const r2 = await db.execute({ sql: "DELETE FROM oauth_auth_codes WHERE expires_at < ?", args: [now] });
  count += Number(r1.rowsAffected ?? 0) + Number(r2.rowsAffected ?? 0);
  return count;
}

// ============ محولات الصفوف ============

function rowToClient(row: unknown): OAuthClient {
  const r = row as Record<string, unknown>;
  return {
    id: String(r.id),
    client_id: String(r.client_id),
    client_secret_hash: (r.client_secret_hash as string) ?? null,
    redirect_uris: safeJsonParse<string[]>(r.redirect_uris_json, []),
    client_name: String(r.client_name ?? ""),
    grant_types: safeJsonParse<string[]>(r.grant_types_json, ["authorization_code", "refresh_token"]),
    token_endpoint_auth_method: String(r.token_endpoint_auth_method ?? "none"),
    scope: String(r.scope ?? ""),
    created_at: String(r.created_at ?? ""),
  };
}

function rowToToken(row: unknown): OAuthTokenRow {
  const r = row as Record<string, unknown>;
  return {
    id: String(r.id),
    token_hash: String(r.token_hash),
    token_type: (r.token_type as "access" | "refresh") ?? "access",
    client_id: String(r.client_id),
    user_id: String(r.user_id ?? "owner"),
    scope: String(r.scope ?? ""),
    expires_at: String(r.expires_at ?? ""),
    created_at: String(r.created_at ?? ""),
  };
}

function rowToAuthCode(row: unknown): OAuthAuthCodeRow {
  const r = row as Record<string, unknown>;
  return {
    id: String(r.id),
    code_hash: String(r.code_hash),
    client_id: String(r.client_id),
    redirect_uri: String(r.redirect_uri ?? ""),
    scope: String(r.scope ?? ""),
    code_challenge: String(r.code_challenge ?? ""),
    code_challenge_method: String(r.code_challenge_method ?? "S256"),
    user_id: String(r.user_id ?? "owner"),
    expires_at: String(r.expires_at ?? ""),
    created_at: String(r.created_at ?? ""),
  };
}
