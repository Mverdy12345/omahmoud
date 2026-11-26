import { createClient, type Client } from "@libsql/client";
import { uuid, safeJsonParse, nowIso } from "./utils";

/**
 * طبقة Turso (libSQL عبر HTTP) — إلزامية لتوافق Vercel serverless.
 * عميل واحد لكل الطلبات + ensureSchema لإنشاء الجداول عند أول وصول.
 */

let _client: Client | null = null;

export function getDb(): Client {
  if (!_client) {
    const url = process.env.TURSO_DATABASE_URL;
    const authToken = process.env.TURSO_AUTH_TOKEN;
    if (!url) throw new Error("TURSO_DATABASE_URL missing");
    _client = createClient({ url, authToken });
  }
  return _client;
}

export interface TaskRow {
  id: string;
  provider: string | null;
  provider_task_id: string | null;
  key_id: string | null;
  model: string;
  type: string; // image | video | merge
  prompt: string;
  params_json: string;
  status: string; // pending | processing | completed | failed
  progress: number;
  result_urls_json: string | null;
  error_message: string | null;
  attempts_json: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface ApiKeyRow {
  id: string;
  provider: string;
  label: string;
  api_key: string;
  status: string;
  usage_count: number;
  success_count: number;
  fail_count: number;
  last_used_at: string | null;
  last_checked_at: string | null;
  last_error: string | null;
  created_at: string;
}

export interface JobRow {
  id: string;
  status: string;
  progress: number;
  video_url: string | null;
  download_url: string | null;
  size: number | null;
  duration: number | null;
  resolution: string | null;
  error: string | null;
  sources_json: string;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SourceRow {
  id: string;
  job_id: string;
  kind: string; // url | file
  url: string | null;
  name: string | null;
  size: number | null;
  mime: string | null;
  seq: number;
  created_at: string;
}

let _schemaReady: Promise<void> | null = null;

/** إنشاء جميع الجداول بـ CREATE TABLE IF NOT EXISTS — لا migrations مطلوبة. */
export function ensureSchema(): Promise<void> {
  if (_schemaReady) return _schemaReady;
  _schemaReady = (async () => {
    const db = getDb();
    const statements = [
      `CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        provider TEXT,
        provider_task_id TEXT,
        key_id TEXT,
        model TEXT NOT NULL,
        type TEXT NOT NULL,
        prompt TEXT DEFAULT '',
        params_json TEXT DEFAULT '{}',
        status TEXT NOT NULL,
        progress INTEGER DEFAULT 0,
        result_urls_json TEXT,
        error_message TEXT,
        attempts_json TEXT DEFAULT '[]',
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now')),
        completed_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status)`,
      `CREATE INDEX IF NOT EXISTS idx_tasks_type ON tasks(type)`,
      `CREATE INDEX IF NOT EXISTS idx_tasks_created ON tasks(created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        label TEXT DEFAULT '',
        api_key TEXT NOT NULL,
        status TEXT DEFAULT 'active',
        usage_count INTEGER DEFAULT 0,
        success_count INTEGER DEFAULT 0,
        fail_count INTEGER DEFAULT 0,
        last_used_at TEXT,
        last_checked_at TEXT,
        last_error TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_keys_provider ON api_keys(provider)`,
      `CREATE INDEX IF NOT EXISTS idx_keys_status ON api_keys(status)`,
      `CREATE INDEX IF NOT EXISTS idx_keys_created ON api_keys(created_at ASC)`,
      `CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        status TEXT DEFAULT 'queued',
        progress INTEGER DEFAULT 0,
        video_url TEXT,
        download_url TEXT,
        size INTEGER,
        duration REAL,
        resolution TEXT,
        error TEXT,
        sources_json TEXT DEFAULT '[]',
        expires_at TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status)`,
      `CREATE INDEX IF NOT EXISTS idx_jobs_expires ON jobs(expires_at)`,
      `CREATE TABLE IF NOT EXISTS sources (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        url TEXT,
        name TEXT,
        size INTEGER,
        mime TEXT,
        seq INTEGER DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sources_job ON sources(job_id)`,
      `CREATE TABLE IF NOT EXISTS source_chunks (
        job_id TEXT NOT NULL,
        source_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        chunk BLOB NOT NULL,
        PRIMARY KEY (job_id, source_id, seq)
      )`,
      `CREATE TABLE IF NOT EXISTS output_chunks (
        job_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        chunk BLOB NOT NULL,
        PRIMARY KEY (job_id, seq)
      )`,
      // ============ جداول OAuth 2.1 ============
      `CREATE TABLE IF NOT EXISTS oauth_clients (
        id TEXT PRIMARY KEY,
        client_id TEXT UNIQUE NOT NULL,
        client_secret_hash TEXT,
        redirect_uris_json TEXT NOT NULL DEFAULT '[]',
        client_name TEXT DEFAULT '',
        grant_types_json TEXT DEFAULT '["authorization_code","refresh_token"]',
        token_endpoint_auth_method TEXT DEFAULT 'none',
        scope TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_oauth_clients_cid ON oauth_clients(client_id)`,
      `CREATE TABLE IF NOT EXISTS oauth_auth_codes (
        id TEXT PRIMARY KEY,
        code_hash TEXT UNIQUE NOT NULL,
        client_id TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        scope TEXT DEFAULT '',
        code_challenge TEXT NOT NULL,
        code_challenge_method TEXT DEFAULT 'S256',
        user_id TEXT DEFAULT 'owner',
        expires_at TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_oauth_codes_hash ON oauth_auth_codes(code_hash)`,
      `CREATE TABLE IF NOT EXISTS oauth_tokens (
        id TEXT PRIMARY KEY,
        token_hash TEXT UNIQUE NOT NULL,
        token_type TEXT NOT NULL,
        client_id TEXT NOT NULL,
        user_id TEXT DEFAULT 'owner',
        scope TEXT DEFAULT '',
        expires_at TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_oauth_tokens_hash ON oauth_tokens(token_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_oauth_tokens_type ON oauth_tokens(token_type)`,
      `CREATE TABLE IF NOT EXISTS oauth_login_attempts (
        id TEXT PRIMARY KEY,
        ip TEXT DEFAULT '',
        success INTEGER DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_oauth_attempts_ip ON oauth_login_attempts(ip, created_at DESC)`,
    ];
    for (const sql of statements) {
      await db.execute(sql);
    }
    // إدراج المفتاح الافتراضي لـ kie.ai إن لم يوجد
    await seedDefaultKey();
  })();
  return _schemaReady;
}

/**
 * زرع مفتاح kie الافتراضي عند أول تهيئة.
 * يُقرأ من متغير البيئة DEFAULT_KIE_KEY — لا تُخزّن المفاتيح في الكود إطلاقًا.
 * إن لم يُضبط المتغير، تُتخطى الزراعة (يضيف المستخدم مفتاحه من الواجهة).
 */
async function seedDefaultKey(): Promise<void> {
  const defaultKey = process.env.DEFAULT_KIE_KEY?.trim();
  if (!defaultKey) return; // لا مفتاح افتراضي — المستخدم يضيفه من الواجهة
  const db = getDb();
  const r = await db.execute({
    sql: "SELECT id FROM api_keys WHERE provider = ? AND api_key = ? LIMIT 1",
    args: ["kie", defaultKey],
  });
  if (r.rows.length > 0) return;
  await db.execute({
    sql: "INSERT INTO api_keys (id, provider, label, api_key, status) VALUES (?, ?, ?, ?, ?)",
    args: [uuid(), "kie", "المفتاح الافتراضي", defaultKey, "active"],
  });
}

/** فحص الجهوزية: SELECT 1 */
export async function dbHealthy(): Promise<boolean> {
  try {
    const db = getDb();
    await db.execute("SELECT 1");
    return true;
  } catch {
    return false;
  }
}

// ============ عمليات المهام ============

export interface TaskInput {
  id?: string;
  provider?: string | null;
  provider_task_id?: string | null;
  key_id?: string | null;
  model: string;
  type: string;
  prompt?: string;
  params_json?: string;
  status?: string;
  progress?: number;
}

export async function insertTask(input: TaskInput): Promise<TaskRow> {
  const db = getDb();
  const id = input.id || uuid();
  const status = input.status || "pending";
  const progress = input.progress ?? 0;
  await db.execute({
    sql: `INSERT INTO tasks
      (id, provider, provider_task_id, key_id, model, type, prompt, params_json, status, progress, attempts_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]')`,
    args: [
      id,
      input.provider ?? null,
      input.provider_task_id ?? null,
      input.key_id ?? null,
      input.model,
      input.type,
      input.prompt ?? "",
      input.params_json ?? "{}",
      status,
      progress,
    ],
  });
  return (await getTask(id))!;
}

export async function getTask(id: string): Promise<TaskRow | null> {
  const db = getDb();
  const r = await db.execute({ sql: "SELECT * FROM tasks WHERE id = ?", args: [id] });
  if (r.rows.length === 0) return null;
  return rowToTask(r.rows[0]);
}

export async function updateTask(
  id: string,
  patch: Partial<Omit<TaskRow, "id" | "created_at">> & { addAttempt?: unknown }
): Promise<TaskRow | null> {
  const current = await getTask(id);
  if (!current) return null;
  const next: Record<string, unknown> = { updated_at: nowIso() };

  if (patch.addAttempt !== undefined) {
    const attempts = safeJsonParse<any[]>(current.attempts_json, []);
    attempts.push(patch.addAttempt);
    next.attempts_json = JSON.stringify(attempts);
  }
  const patchAny = patch as Record<string, unknown>;
  for (const key of [
    "provider",
    "provider_task_id",
    "key_id",
    "model",
    "type",
    "prompt",
    "params_json",
    "status",
    "progress",
    "result_urls_json",
    "error_message",
  ]) {
    if (patchAny[key] !== undefined) {
      next[key] = patchAny[key];
    }
  }
  if (patch.status === "completed" || patch.status === "failed") {
    next.completed_at = nowIso();
  }
  if (patch.progress !== undefined) next.progress = patch.progress;

  const db = getDb();
  const cols = Object.keys(next);
  if (cols.length === 0) return current;
  const sets = cols.map((c) => `${c} = ?`).join(", ");
  const args: (string | number | null)[] = cols.map((c) => {
    const v = next[c];
    if (v === null || v === undefined) return null;
    if (typeof v === "string" || typeof v === "number") return v;
    return String(v);
  });
  await db.execute({
    sql: `UPDATE tasks SET ${sets} WHERE id = ?`,
    args: [...args, id],
  });
  return getTask(id);
}

export async function listRecentTasks(
  limit = 20,
  filter: { type?: string; status?: string } = {}
): Promise<TaskRow[]> {
  const db = getDb();
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (filter.type) {
    where.push("type = ?");
    args.push(filter.type);
  }
  if (filter.status) {
    where.push("status = ?");
    args.push(filter.status);
  }
  const sql = `SELECT * FROM tasks ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC LIMIT ?`;
  args.push(limit);
  const r = await db.execute({ sql, args });
  return r.rows.map(rowToTask);
}

export interface TaskStats {
  total: number;
  completed: number;
  failed: number;
  processing: number;
  pending: number;
}

export async function taskStats(): Promise<TaskStats> {
  const db = getDb();
  const r = await db.execute(
    `SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processing,
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending
     FROM tasks`
  );
  const row = r.rows[0] as Record<string, unknown> | undefined;
  if (!row) return { total: 0, completed: 0, failed: 0, processing: 0, pending: 0 };
  return {
    total: Number(row.total ?? 0),
    completed: Number(row.completed ?? 0),
    failed: Number(row.failed ?? 0),
    processing: Number(row.processing ?? 0),
    pending: Number(row.pending ?? 0),
  };
}

function rowToTask(row: unknown): TaskRow {
  const r = row as Record<string, unknown>;
  return {
    id: String(r.id),
    provider: (r.provider as string) ?? null,
    provider_task_id: (r.provider_task_id as string) ?? null,
    key_id: (r.key_id as string) ?? null,
    model: String(r.model ?? ""),
    type: String(r.type ?? ""),
    prompt: String(r.prompt ?? ""),
    params_json: String(r.params_json ?? "{}"),
    status: String(r.status ?? ""),
    progress: Number(r.progress ?? 0),
    result_urls_json: (r.result_urls_json as string) ?? null,
    error_message: (r.error_message as string) ?? null,
    attempts_json: String(r.attempts_json ?? "[]"),
    created_at: String(r.created_at ?? ""),
    updated_at: String(r.updated_at ?? ""),
    completed_at: (r.completed_at as string) ?? null,
  };
}

function rowToKey(row: unknown): ApiKeyRow {
  const r = row as Record<string, unknown>;
  return {
    id: String(r.id),
    provider: String(r.provider ?? ""),
    label: String(r.label ?? ""),
    api_key: String(r.api_key ?? ""),
    status: String(r.status ?? "active"),
    usage_count: Number(r.usage_count ?? 0),
    success_count: Number(r.success_count ?? 0),
    fail_count: Number(r.fail_count ?? 0),
    last_used_at: (r.last_used_at as string) ?? null,
    last_checked_at: (r.last_checked_at as string) ?? null,
    last_error: (r.last_error as string) ?? null,
    created_at: String(r.created_at ?? ""),
  };
}

function rowToJob(row: unknown): JobRow {
  const r = row as Record<string, unknown>;
  return {
    id: String(r.id),
    status: String(r.status ?? "queued"),
    progress: Number(r.progress ?? 0),
    video_url: (r.video_url as string) ?? null,
    download_url: (r.download_url as string) ?? null,
    size: r.size !== null && r.size !== undefined ? Number(r.size) : null,
    duration: r.duration !== null && r.duration !== undefined ? Number(r.duration) : null,
    resolution: (r.resolution as string) ?? null,
    error: (r.error as string) ?? null,
    sources_json: String(r.sources_json ?? "[]"),
    expires_at: (r.expires_at as string) ?? null,
    created_at: String(r.created_at ?? ""),
    updated_at: String(r.updated_at ?? ""),
  };
}

// ============ عمليات المفاتيح ============

export async function listApiKeys(): Promise<ApiKeyRow[]> {
  const db = getDb();
  const r = await db.execute("SELECT * FROM api_keys ORDER BY created_at ASC, id ASC");
  return r.rows.map(rowToKey);
}

export async function findDuplicateKey(provider: string, apiKey: string): Promise<ApiKeyRow | null> {
  const db = getDb();
  const r = await db.execute({
    sql: "SELECT * FROM api_keys WHERE provider = ? AND api_key = ? LIMIT 1",
    args: [provider, apiKey],
  });
  return r.rows.length === 0 ? null : rowToKey(r.rows[0]);
}

export async function insertApiKey(provider: string, apiKey: string, label = ""): Promise<ApiKeyRow> {
  const db = getDb();
  const id = uuid();
  await db.execute({
    sql: "INSERT INTO api_keys (id, provider, label, api_key, status) VALUES (?, ?, ?, ?, 'active')",
    args: [id, provider, label, apiKey],
  });
  return (await getApiKey(id))!;
}

export async function getApiKey(id: string): Promise<ApiKeyRow | null> {
  const db = getDb();
  const r = await db.execute({ sql: "SELECT * FROM api_keys WHERE id = ?", args: [id] });
  return r.rows.length === 0 ? null : rowToKey(r.rows[0]);
}

export async function updateApiKey(id: string, patch: Partial<ApiKeyRow>): Promise<ApiKeyRow | null> {
  const allowed = [
    "label",
    "status",
    "usage_count",
    "success_count",
    "fail_count",
    "last_used_at",
    "last_checked_at",
    "last_error",
  ] as (keyof ApiKeyRow)[];
  const sets: string[] = [];
  const args: (string | number | null)[] = [];
  for (const k of allowed) {
    if (patch[k] !== undefined) {
      sets.push(`${k} = ?`);
      args.push(patch[k] as string | number | null);
    }
  }
  if (sets.length === 0) return getApiKey(id);
  const db = getDb();
  await db.execute({ sql: `UPDATE api_keys SET ${sets.join(", ")} WHERE id = ?`, args: [...args, id] });
  return getApiKey(id);
}

export async function deleteApiKey(id: string): Promise<void> {
  const db = getDb();
  await db.execute({ sql: "DELETE FROM api_keys WHERE id = ?", args: [id] });
}

// ============ عمليات خدمة الدمج (jobs) ============

export async function insertJob(input: {
  id: string;
  status?: string;
  progress?: number;
  sources_json?: string;
  expires_at?: string | null;
}): Promise<JobRow> {
  const db = getDb();
  const expiresAt =
    input.expires_at !== undefined
      ? input.expires_at
      : new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  await db.execute({
    sql: `INSERT INTO jobs (id, status, progress, sources_json, expires_at)
          VALUES (?, ?, ?, ?, ?)`,
    args: [input.id, input.status || "queued", input.progress ?? 0, input.sources_json || "[]", expiresAt],
  });
  return getJob(input.id) as Promise<JobRow>;
}

export async function getJob(id: string): Promise<JobRow | null> {
  const db = getDb();
  const r = await db.execute({ sql: "SELECT * FROM jobs WHERE id = ?", args: [id] });
  return r.rows.length === 0 ? null : rowToJob(r.rows[0]);
}

export async function updateJob(
  id: string,
  patch: Partial<Omit<JobRow, "id" | "created_at">>
): Promise<JobRow | null> {
  const allowed = [
    "status",
    "progress",
    "video_url",
    "download_url",
    "size",
    "duration",
    "resolution",
    "error",
    "sources_json",
    "expires_at",
  ] as const;
  const sets: string[] = ["updated_at = datetime('now')"];
  const args: (string | number | null)[] = [];
  const patchAny = patch as Record<string, unknown>;
  for (const k of allowed) {
    if (patchAny[k] !== undefined) {
      sets.push(`${k} = ?`);
      const v = patchAny[k];
      if (v === null || v === undefined) args.push(null);
      else if (typeof v === "string" || typeof v === "number") args.push(v);
      else args.push(String(v));
    }
  }
  const db = getDb();
  await db.execute({ sql: `UPDATE jobs SET ${sets.join(", ")} WHERE id = ?`, args: [...args, id] });
  return getJob(id);
}

export async function deleteJob(id: string): Promise<void> {
  const db = getDb();
  await db.batch([
    { sql: "DELETE FROM output_chunks WHERE job_id = ?", args: [id] },
    { sql: "DELETE FROM source_chunks WHERE job_id = ?", args: [id] },
    { sql: "DELETE FROM sources WHERE job_id = ?", args: [id] },
    { sql: "DELETE FROM jobs WHERE id = ?", args: [id] },
  ]);
}

export async function insertSource(input: {
  job_id: string;
  kind: string;
  url?: string | null;
  name?: string | null;
  size?: number | null;
  mime?: string | null;
  seq: number;
}): Promise<SourceRow> {
  const db = getDb();
  const id = uuid();
  await db.execute({
    sql: `INSERT INTO sources (id, job_id, kind, url, name, size, mime, seq)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [id, input.job_id, input.kind, input.url ?? null, input.name ?? null, input.size ?? null, input.mime ?? null, input.seq],
  });
  const r = await db.execute({ sql: "SELECT * FROM sources WHERE id = ?", args: [id] });
  const row = r.rows[0] as Record<string, unknown> | undefined;
  if (!row) throw new Error("source insert failed");
  return {
    id: String(row.id),
    job_id: String(row.job_id),
    kind: String(row.kind),
    url: (row.url as string) ?? null,
    name: (row.name as string) ?? null,
    size: row.size !== null && row.size !== undefined ? Number(row.size) : null,
    mime: (row.mime as string) ?? null,
    seq: Number(row.seq ?? 0),
    created_at: String(row.created_at ?? ""),
  };
}

export async function listSources(jobId: string): Promise<SourceRow[]> {
  const db = getDb();
  const r = await db.execute({ sql: "SELECT * FROM sources WHERE job_id = ? ORDER BY seq ASC", args: [jobId] });
  return r.rows.map((row) => {
    const r2 = row as Record<string, unknown>;
    return {
      id: String(r2.id),
      job_id: String(r2.job_id),
      kind: String(r2.kind),
      url: (r2.url as string) ?? null,
      name: (r2.name as string) ?? null,
      size: r2.size !== null && r2.size !== undefined ? Number(r2.size) : null,
      mime: (r2.mime as string) ?? null,
      seq: Number(r2.seq ?? 0),
      created_at: String(r2.created_at ?? ""),
    };
  });
}

/** تخزين قطعة من ملف المصدر (Blob) */
export async function appendSourceChunk(jobId: string, sourceId: string, seq: number, chunk: Uint8Array): Promise<void> {
  const db = getDb();
  await db.execute({
    sql: "INSERT INTO source_chunks (job_id, source_id, seq, chunk) VALUES (?, ?, ?, ?)",
    args: [jobId, sourceId, seq, chunk as unknown as Buffer],
  });
}

/** تخزين قطعة من الفيديو الناتج */
export async function appendOutputChunk(jobId: string, seq: number, chunk: Uint8Array): Promise<void> {
  const db = getDb();
  await db.execute({
    sql: "INSERT INTO output_chunks (job_id, seq, chunk) VALUES (?, ?, ?)",
    args: [jobId, seq, chunk as unknown as Buffer],
  });
}

/** قراءة كل قطع الفيديو الناتج كـ Buffer */
export async function readOutputBlob(jobId: string): Promise<Buffer> {
  const db = getDb();
  const chunks: Buffer[] = [];
  let seq = 0;
  // نقرأ بصفحات من 8 صفوف لتقليل الضغط
  while (true) {
    const r = await db.execute({
      sql: "SELECT chunk FROM output_chunks WHERE job_id = ? AND seq >= ? ORDER BY seq ASC LIMIT 8",
      args: [jobId, seq],
    });
    if (r.rows.length === 0) break;
    for (const row of r.rows) {
      const c = (row as Record<string, unknown>).chunk;
      // libsql قد يرجع BLOB كـ ArrayBuffer أو Uint8Array أو string (base64)
      if (c === null || c === undefined) continue;
      if (c instanceof Uint8Array) {
        chunks.push(Buffer.from(c));
      } else if (typeof c === "string") {
        chunks.push(Buffer.from(c, "base64"));
      } else if (c instanceof ArrayBuffer) {
        chunks.push(Buffer.from(c));
      } else if (ArrayBuffer.isView(c as object)) {
        // typed array view على ArrayBuffer
        const view = c as ArrayBufferView;
        chunks.push(Buffer.from(view.buffer, view.byteOffset, view.byteLength));
      } else {
        // محاولة أخيرة
        try {
          chunks.push(Buffer.from(c as unknown as ArrayBuffer));
        } catch {
          // ignore
        }
      }
    }
    const lastSeq = Number((r.rows[r.rows.length - 1] as Record<string, unknown>).seq);
    if (isNaN(lastSeq)) break;
    seq = lastSeq + 1;
  }
  return Buffer.concat(chunks);
}

/** إجمالي حجم الناتج المخزّن */
export async function outputSize(jobId: string): Promise<number> {
  const db = getDb();
  const r = await db.execute({
    sql: "SELECT SUM(LENGTH(chunk)) AS s FROM output_chunks WHERE job_id = ?",
    args: [jobId],
  });
  const row = r.rows[0] as Record<string, unknown> | undefined;
  if (!row || row.s === null) return 0;
  return Number(row.s);
}

/** حذف قطع ملفات المصدر بعد اكتمال الدمج */
export async function deleteSourceChunks(jobId: string): Promise<void> {
  const db = getDb();
  await db.execute({ sql: "DELETE FROM source_chunks WHERE job_id = ?", args: [jobId] });
}

/** حذف كل المهام المنتهية (تنظيف cron) */
export async function cleanupExpiredJobs(): Promise<number> {
  const db = getDb();
  const now = nowIso();
  const r = await db.execute({
    sql: "SELECT id FROM jobs WHERE expires_at IS NOT NULL AND expires_at < ?",
    args: [now],
  });
  let count = 0;
  for (const row of r.rows) {
    const id = String((row as Record<string, unknown>).id);
    await deleteJob(id);
    count++;
  }
  return count;
}
