"""طبقة قاعدة البيانات للـworker — Turso HTTP API v2 (مكتبة urllib القياسية فقط).

نفس جدول render_jobs الذي يكتبه جانب Vercel (src/lib/render-jobs.ts).
الـworker يقرأ تفاصيل المهمة ويحدّث المراحل/التقدم/النتيجة هنا.
"""

import json
import os
import sys
import urllib.request
from typing import Any, Dict, List, Optional

TURSO_URL = (os.environ.get("TURSO_DATABASE_URL") or "").strip().replace(
    "libsql://", "https://"
)
TURSO_TOKEN = (os.environ.get("TURSO_AUTH_TOKEN") or "").strip()


def fail_fast(message: str, job_id: Optional[str] = None) -> None:
    """خطأ قاتل: حاول تسجيله على المهمة ثم اخرج برموز خروج غير صفرية."""
    print(f"[worker] FATAL: {message}", file=sys.stderr)
    if job_id:
        try:
            fail_job(job_id, message[:2000])
        except Exception as err:  # noqa: BLE001
            print(f"[worker] (تعذر تسجيل الفشل: {err})", file=sys.stderr)
    sys.exit(1)


def _escape(value: str) -> str:
    """تهريب آمن لقيم SQLite داخل SQL literals (كل القيم من عندنا أو نصوص مستخدم)."""
    return (value or "").replace("'", "''")


def execute(sql: str) -> List[Dict[str, Any]]:
    """تنفيذ استعلام واحد عبر /v2/pipeline — يعيد صفوف النتيجة كقواميس."""
    if not TURSO_URL or not TURSO_TOKEN:
        raise RuntimeError("Turso env missing")
    body = json.dumps({"requests": [{"type": "execute", "stmt": {"sql": sql}}]}).encode()
    req = urllib.request.Request(
        f"{TURSO_URL}/v2/pipeline",
        data=body,
        headers={"Authorization": f"Bearer {TURSO_TOKEN}", "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode())
    result = data["results"][0]
    if result.get("type") == "error":
        raise RuntimeError(f"Turso error: {result.get('error')}")
    payload = result.get("response", {}).get("result", {})
    cols = [c["name"] for c in payload.get("cols", [])]
    rows: List[Dict[str, Any]] = []
    for row in payload.get("rows", []):
        record: Dict[str, Any] = {}
        for i, cell in enumerate(row):
            record[cols[i]] = cell.get("value")
        rows.append(record)
    return rows


def get_job(job_id: str) -> Optional[Dict[str, Any]]:
    rows = execute(f"SELECT * FROM render_jobs WHERE id = '{_escape(job_id)}' LIMIT 1")
    return rows[0] if rows else None


def set_stage(job_id: str, stage: str, progress: int) -> None:
    execute(
        "UPDATE render_jobs SET stage = '{}', progress = {}, status = "
        "CASE WHEN status = 'queued' THEN 'running' ELSE status END, "
        "updated_at = datetime('now') WHERE id = '{}'".format(
            _escape(stage), max(0, min(100, int(progress))), _escape(job_id)
        )
    )
    print(f"[worker] stage: {stage} ({progress}%)")


def set_run_id(job_id: str, gh_run_id: str) -> None:
    execute(
        "UPDATE render_jobs SET gh_run_id = '{}', updated_at = datetime('now') "
        "WHERE id = '{}'".format(_escape(str(gh_run_id)), _escape(job_id))
    )


def finish_job(
    job_id: str,
    video_url: str,
    srt_url: Optional[str],
    size_bytes: Optional[int],
    duration_sec: Optional[float],
) -> None:
    size_sql = str(int(size_bytes)) if size_bytes else "NULL"
    dur_sql = str(float(duration_sec)) if duration_sec else "NULL"
    srt_sql = f"'{_escape(srt_url)}'" if srt_url else "NULL"
    execute(
        "UPDATE render_jobs SET status = 'done', stage = 'done', progress = 100, "
        f"video_url = '{_escape(video_url)}', srt_url = {srt_sql}, "
        f"size = {size_sql}, duration = {dur_sql}, error = NULL, "
        "updated_at = datetime('now') WHERE id = '{}'".format(_escape(job_id))
    )
    print(f"[worker] DONE -> {video_url}")


def fail_job(job_id: str, error: str) -> None:
    execute(
        "UPDATE render_jobs SET status = 'failed', error = '{}', "
        "updated_at = datetime('now') WHERE id = '{}'".format(
            _escape(error[:2000]), _escape(job_id)
        )
    )


if __name__ == "__main__":
    # فحص سريع: python db.py "SELECT 1"
    print(execute(sys.argv[1] if len(sys.argv) > 1 else "SELECT 1 AS one"))
