"""إنهاء المهمة بعد رفع الملفات إلى GitHub Releases — تحديث Turso بالنتيجة.

الاستدعاء من الوركفلو:
  python worker/finalize.py done <job_id> <video_url> <srt_url|-> <mp4_path>
  python worker/finalize.py failed <job_id> <error_message>
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import db as dbm  # noqa: E402


def main() -> None:
    if len(sys.argv) < 3:
        print("usage: finalize.py done|failed <job_id> [...]", file=sys.stderr)
        sys.exit(2)

    mode = sys.argv[1].strip()
    job_id = sys.argv[2].strip()

    if mode == "failed":
        error = sys.argv[3] if len(sys.argv) > 3 else "خطأ غير معروف"
        dbm.fail_job(job_id, error)
        print(f"[finalize] المهمة {job_id} فاشلة — سُجل السبب")
        return

    if mode == "done":
        video_url = sys.argv[3]
        srt_url = sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] != "-" else None
        mp4_path = sys.argv[5] if len(sys.argv) > 5 else None

        size = os.path.getsize(mp4_path) if mp4_path and os.path.exists(mp4_path) else None

        duration = None
        if mp4_path and os.path.exists(mp4_path):
            import subprocess

            try:
                out = subprocess.run(
                    ["ffprobe", "-v", "error", "-show_entries", "format=duration",
                     "-of", "csv=p=0", mp4_path],
                    capture_output=True, text=True, check=True,
                )
                duration = float(out.stdout.strip().splitlines()[0])
            except Exception as err:  # noqa: BLE001
                print(f"[finalize] تعذر قياس المدة: {err}")

        dbm.finish_job(job_id, video_url, srt_url, size, duration)
        print(f"[finalize] المهمة {job_id} مكتملة ({size} bytes, {duration}s)")
        return

    print(f"وضع غير معروف: {mode}", file=sys.stderr)
    sys.exit(2)


if __name__ == "__main__":
    main()
