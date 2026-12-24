/**
 * طبقة CRUD لجدول render_jobs في Turso — مهام خط إنتاج الرندر.
 *
 * دورة الحياة:
 *   queued (Vercel يسجل + يعمل dispatch)
 *   → running/stage=script|voice|cut|captions|timeline|render|upload (GitHub Actions worker يحدث)
 *   → done (video_url + srt_url) أو failed (error)
 *
 * هذا الملف يُستخدم من جانب Vercel فقط. الـworker (Python) يحدث نفس الجدول
 * عبر Turso HTTP API — انظر worker/db.py.
 */

import { getDb, ensureSchema } from "./turso";
import { nowIso } from "./utils";

export interface RenderJobRow {
  id: string;
  topic: string;
  script: string;
  style: string;
  voice: string;
  status: "queued" | "running" | "done" | "failed";
  stage: string;
  progress: number;
  video_url: string | null;
  srt_url: string | null;
  size: number | null;
  duration: number | null;
  resolution: string | null;
  gh_run_id: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

function mapRow(row: Record<string, unknown>): RenderJobRow {
  return {
    id: String(row.id ?? ""),
    topic: String(row.topic ?? ""),
    script: String(row.script ?? ""),
    style: String(row.style ?? "clean-dark"),
    voice: String(row.voice ?? "ar-EG-ShakirNeural"),
    status: (String(row.status ?? "queued") as RenderJobRow["status"]) ?? "queued",
    stage: String(row.stage ?? "queued"),
    progress: Number(row.progress ?? 0),
    video_url: (row.video_url as string | null) ?? null,
    srt_url: (row.srt_url as string | null) ?? null,
    size: (row.size as number | null) ?? null,
    duration: (row.duration as number | null) ?? null,
    resolution: (row.resolution as string | null) ?? null,
    gh_run_id: (row.gh_run_id as string | null) ?? null,
    error: (row.error as string | null) ?? null,
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

export async function createRenderJob(input: {
  id: string;
  topic: string;
  script: string;
  style: string;
  voice: string;
}): Promise<void> {
  await ensureSchema();
  const db = getDb();
  await db.execute({
    sql: `INSERT INTO render_jobs (id, topic, script, style, voice, status, stage, progress)
          VALUES (?, ?, ?, ?, ?, 'queued', 'queued', 0)`,
    args: [input.id, input.topic, input.script, input.style, input.voice],
  });
}

export async function getRenderJob(id: string): Promise<RenderJobRow | null> {
  await ensureSchema();
  const db = getDb();
  const rs = await db.execute({
    sql: `SELECT * FROM render_jobs WHERE id = ? LIMIT 1`,
    args: [id],
  });
  if (rs.rows.length === 0) return null;
  return mapRow(rs.rows[0] as unknown as Record<string, unknown>);
}

/** أحدث المهام أولاً — حد أقصى 50 */
export async function listRenderJobs(limit = 10): Promise<RenderJobRow[]> {
  await ensureSchema();
  const db = getDb();
  const lim = Math.min(Math.max(1, Math.floor(limit) || 10), 50);
  const rs = await db.execute({
    sql: `SELECT * FROM render_jobs ORDER BY created_at DESC, id DESC LIMIT ${lim}`,
    args: [],
  });
  return rs.rows.map((r) => mapRow(r as unknown as Record<string, unknown>));
}

/** إحصائيات سريعة للداشبورد */
export async function renderJobStats(): Promise<{
  total: number;
  done: number;
  failed: number;
  active: number;
}> {
  await ensureSchema();
  const db = getDb();
  const rs = await db.execute({
    sql: `SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done,
            SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
            SUM(CASE WHEN status IN ('queued','running') THEN 1 ELSE 0 END) AS active
          FROM render_jobs`,
    args: [],
  });
  const r = rs.rows[0] as unknown as Record<string, unknown> | undefined;
  return {
    total: Number(r?.total ?? 0),
    done: Number(r?.done ?? 0),
    failed: Number(r?.failed ?? 0),
    active: Number(r?.active ?? 0),
  };
}

/** تحديث المرحلة والتقدم (يستدعيها الداشبورد/API عند الحاجة — الـworker يحدث مباشرة) */
export async function updateRenderProgress(
  id: string,
  stage: string,
  progress: number,
  ghRunId?: string
): Promise<void> {
  const db = getDb();
  await db.execute({
    sql: `UPDATE render_jobs
          SET stage = ?, progress = ?,
              status = CASE WHEN status = 'queued' THEN 'running' ELSE status END,
              gh_run_id = COALESCE(?, gh_run_id),
              updated_at = ?
          WHERE id = ?`,
    args: [stage, Math.max(0, Math.min(100, Math.floor(progress))), ghRunId ?? null, nowIso(), id],
  });
}

/** إنهاء ناجح — يُستدعى من finalize بعد رفع الملفات (احتياطيًا من هنا أيضًا) */
export async function finishRenderJob(id: string, result: {
  video_url: string;
  srt_url: string | null;
  size: number | null;
  duration: number | null;
}): Promise<void> {
  const db = getDb();
  await db.execute({
    sql: `UPDATE render_jobs
          SET status = 'done', stage = 'done', progress = 100,
              video_url = ?, srt_url = ?, size = ?, duration = ?, error = NULL, updated_at = ?
          WHERE id = ?`,
    args: [result.video_url, result.srt_url, result.size, result.duration, nowIso(), id],
  });
}

/** إنهاء فاشل */
export async function failRenderJob(id: string, error: string): Promise<void> {
  const db = getDb();
  await db.execute({
    sql: `UPDATE render_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?`,
    args: [error.slice(0, 2000), nowIso(), id],
  });
}
