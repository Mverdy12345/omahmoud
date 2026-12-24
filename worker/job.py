"""منسّق مهمة الرندر — يقرأ المهمة من Turso وينفذ الخط كاملًا ويحدّث الحالة.

الاستدعاء من الوركفلو: python worker/job.py <job_id>

المراحل: voice → cut → captions → timeline → (الرندر يتم في خطوة لاحقة بالوركفلو)
إخفاق أي مرحلة يسجل فشل المهمة في Turso ويخرج برمز غير صفري.
"""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import db as dbm  # noqa: E402
import tts as ttsm  # noqa: E402
import transcribe as wm  # noqa: E402
import assemble as am  # noqa: E402


def main() -> None:
    if len(sys.argv) < 2:
        print("usage: job.py <job_id>", file=sys.stderr)
        sys.exit(2)

    job_id = sys.argv[1].strip()

    job = dbm.get_job(job_id)
    if not job:
        dbm.fail_fast(f"المهمة {job_id} غير موجودة في render_jobs")
        return

    status = job.get("status") or "queued"
    if status == "done":
        print(f"[job] المهمة {job_id} منتهية مسبقًا — تخطي")
        return
    if status == "failed":
        print(f"[job] المهمة {job_id} فاشلة مسبقًا — تخطي (أعد إنشاء مهمة جديدة)")
        return

    script = (job.get("script") or "").strip()
    topic = (job.get("topic") or "").strip()
    if not script:
        dbm.fail_fast(
            "السكريبت مفقود في المهمة — الداشبورد تتطلب سكريبتًا جاهزًا أو مفتاح LLM، "
            "والوكيل يجب أن يمرر script في make_video",
            job_id,
        )
        return

    style = (job.get("style") or "clean-dark").strip()
    voice = (job.get("voice") or "ar-EG-ShakirNeural").strip()

    work_dir = os.environ.get("WORK_DIR", "work")
    os.makedirs(work_dir, exist_ok=True)

    print(f"[job] بدء المهمة {job_id} — ستايل {style}، صوت {voice}، سكريبت {len(script)} حرف")

    # 1+2) الصوت + تشذيب الصمت (يداخل tts.py)
    ttsm.generate_narration(work_dir, script, voice, job_id)

    # 3) التفريغ والتوقيتات
    wm.transcribe(work_dir, job_id)

    # 4) الخط الزمني + props.json
    am.assemble(work_dir, style, job_id)

    # ملخص نهائي للخطوة التالية في الوركفلو (رندر Remotion)
    with open(os.path.join(work_dir, "tts_result.json"), "r", encoding="utf-8") as f:
        total = json.load(f).get("total_duration", 0)
    print(f"[job] المرحلة التحضيرية اكتملت — المدة الكلية ~{total:.1f}s. التالي: رندر Remotion")


if __name__ == "__main__":
    main()
