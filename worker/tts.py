"""توليد التعليق الصوتي المصري — edge-tts + auto-editor + ffmpeg concat.

الخطوات:
  1. تحليل السكريبت إلى أقسام (hook/body/cta) — نفس مُحلل جانب Vercel.
  2. توليد صوت لكل قسم عبر edge-tts (افتراضي ar-EG-ShakirNeural رجالي مصري).
  3. تشذيب الصمت في كل مقطع بـauto-editor (اختياري — يتراجع للأصل عند أي فشل)
     — يعمل قبل الـwhisper حتى تبقى توقيتات الكلمات مطابقة للصوت النهائي.
  4. قياس مدة كل مقطع بـffprobe وحساب الإزاحات (الفاصل 0.35 ث).
  5. دمج المقاطع + فواصل صمت في narration.mp3 وكتابة sections.json.

المخرجات (في مجلد العمل):
  work/audio/<name>.mp3، work/narration.mp3، work/sections.json
"""

import json
import os
import re
import subprocess
import sys
from typing import Any, Dict, List

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import db as dbm  # noqa: E402

GAP_SEC = 0.35  # الفاصل الصوتي بين الأقسام
TAIL_SEC = 0.6  # ذيل صامت في نهاية الفيديو

VOICE_FALLBACK = "ar-EG-ShakirNeural"


def parse_script(text: str) -> Dict[str, Any]:
    """محلل مطابق لـparseScript في src/lib/script-format.ts (متسامح مع أي صيغة)."""
    raw = (text or "").strip()
    if not raw:
        return {"hook": "", "body": [], "cta": ""}

    hook = ""
    cta = ""
    body_lines: List[str] = []
    in_body = False

    for line_raw in raw.splitlines():
        line = line_raw.strip()
        if not line:
            continue
        m = re.match(r"^HOOK\s*[:：]\s*(.*)$", line, re.IGNORECASE)
        if m:
            hook = m.group(1).strip()
            in_body = False
            continue
        m = re.match(r"^CTA\s*[:：]\s*(.*)$", line, re.IGNORECASE)
        if m:
            cta = m.group(1).strip()
            in_body = False
            continue
        if re.match(r"^BODY\s*[:：]?\s*$", line, re.IGNORECASE):
            in_body = True
            continue
        bullet = re.sub(r"^[-*•·]\s*", "", line).strip()
        if bullet:
            body_lines.append(bullet)

    if not hook and body_lines:
        hook = body_lines.pop(0)
    if not body_lines and hook:
        body_lines.append(hook)

    return {"hook": hook, "body": body_lines, "cta": cta}


def ffprobe_duration(path: str) -> float:
    out = subprocess.run(
        [
            "ffprobe", "-v", "error", "-show_entries", "format=duration",
            "-of", "csv=p=0", path,
        ],
        capture_output=True, text=True, check=True,
    )
    return float(out.stdout.strip().splitlines()[0])


async def _edge_tts(text: str, voice: str, out_path: str) -> None:
    import asyncio

    import edge_tts

    communicate = edge_tts.Communicate(text, voice)
    await communicate.save(out_path)


def generate_narration(work_dir: str, script: str, voice: str, job_id: str) -> Dict[str, Any]:
    dbm.set_stage(job_id, "voice", 12)
    audio_dir = os.path.join(work_dir, "audio")
    os.makedirs(audio_dir, exist_ok=True)

    sections = parse_script(script)
    if not sections["hook"] and not sections["body"]:
        dbm.fail_fast("السكريبت فارغ بعد التحليل — لا يوجد محتوى للتوليد", job_id)

    order: List[Dict[str, str]] = [{"name": "hook", "text": sections["hook"]}]
    for i, b in enumerate(sections["body"]):
        order.append({"name": f"body{i + 1}", "text": b})
    if sections["cta"]:
        order.append({"name": "cta", "text": sections["cta"]})

    use_cut = (os.environ.get("AUTO_CUT", "1").strip().lower() not in ("0", "false", "no"))
    made: List[Dict[str, Any]] = []

    for item in order:
        name = item["name"]
        text = item["text"]
        if not text:
            continue
        raw_path = os.path.join(audio_dir, f"{name}.mp3")

        # edge-tts (واجهة sync عبر asyncio.run)
        import asyncio

        if made: _time.sleep(float(os.environ.get("TTS_GAP_SEC", "4")))
        _voice = voice or VOICE_FALLBACK
        _attempts = int(os.environ.get("TTS_RETRIES", "5"))
        _last_err = None
        import time as _time
        for _i in range(_attempts):
            try:
                if os.path.exists(raw_path):
                    os.remove(raw_path)
                asyncio.run(_edge_tts(text, _voice, raw_path))
                if os.path.exists(raw_path) and os.path.getsize(raw_path) >= 512:
                    _last_err = None
                    break
                _last_err = "empty audio file"
            except Exception as _e:  # noqa: BLE001
                _last_err = _e
            _time.sleep(min(30, 2 ** _i) + 2)
            print("[tts] retry %d/%d for %s: %s" % (_i + 1, _attempts, name, _last_err))
        if _last_err is not None:
            dbm.fail_fast("audio generation failed for %s: %s" % (name, _last_err), job_id)
        if not os.path.exists(raw_path) or os.path.getsize(raw_path) < 512:
            dbm.fail_fast(f"فشل توليد الصوت للقسم {name}", job_id)

        best = raw_path
        if use_cut:
            cut_path = os.path.join(audio_dir, f"{name}_cut.mp3")
            try:
                # auto-editor v29+: القص هو التصرف الافتراضي للصمت
                subprocess.run(
                    [
                        "auto-editor", raw_path,
                        "--edit", "audio:threshold=-37dB",
                        "--margin", "0.2s",
                        "-o", cut_path,
                    ],
                    capture_output=True, text=True, check=True, timeout=180,
                )
                if os.path.exists(cut_path) and os.path.getsize(cut_path) > 512:
                    best = cut_path
                else:
                    print(f"[tts] auto-editor أفرز ملفًا فارغًا لـ{name} — سنستخدم الأصل")
            except Exception as err:  # noqa: BLE001
                print(f"[tts] auto-editor فشل لـ{name} ({err}) — سنستخدم الأصل")

        made.append({
            "name": name,
            "text": text,
            "audio": os.path.abspath(best),
            "duration": ffprobe_duration(best),
        })
        print(f"[tts] {name}: {made[-1]['duration']:.2f}s ({'مقطوع' if best != raw_path else 'أصل'})")

    if not made:
        dbm.fail_fast("لم يُنتج أي مقطع صوتي", job_id)

    dbm.set_stage(job_id, "cut", 28)

    # فاصل صمت بنفس مواصفات edge-tts (24kHz mono mp3)
    silence_path = os.path.join(work_dir, "silence.mp3")
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", f"anullsrc=r=24000:cl=mono",
            "-t", str(GAP_SEC), "-c:a", "libmp3lame", "-b:a", "48k",
            silence_path,
        ],
        check=True,
    )

    # حساب الإزاحات: كل مقطع يبدأ بعد سابقه + فاصل
    timeline: List[Dict[str, Any]] = []
    cursor = 0.0
    for i, seg in enumerate(made):
        start = cursor
        timeline.append({
            "name": seg["name"],
            "text": seg["text"],
            "audio": seg["audio"],
            "start": round(start, 3),
            "duration": round(seg["duration"], 3),
            "end": round(start + seg["duration"], 3),
        })
        cursor = start + seg["duration"] + (GAP_SEC if i < len(made) - 1 else TAIL_SEC)
    total = cursor

    # دمج: مقاطع + فواصل بينها + ذيل
    concat_list = os.path.join(work_dir, "concat.txt")
    with open(concat_list, "w", encoding="utf-8") as f:
        for i, seg in enumerate(made):
            f.write(f"file '{seg['audio']}'\n")
            if i < len(made) - 1:
                f.write(f"file '{silence_path}'\n")
        f.write(f"file '{silence_path}'\n")  # ذيل صامت في النهاية

    narration_path = os.path.join(work_dir, "narration.mp3")
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", concat_list,
         "-c:a", "libmp3lame", "-b:a", "128k", narration_path],
        check=True,
    )

    sections_json = os.path.join(work_dir, "sections.json")
    with open(sections_json, "w", encoding="utf-8") as f:
        json.dump(
            {"sections": timeline, "total_duration": round(total, 3), "gap": GAP_SEC, "tail": TAIL_SEC},
            f, ensure_ascii=False, indent=2,
        )

    result = {
        "sections": timeline,
        "total_duration": total,
        "narration": narration_path,
        "sections_json": sections_json,
    }
    with open(os.path.join(work_dir, "tts_result.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print(f"[tts] المدة الكلية المتوقعة: {total:.2f}s")
    return result


if __name__ == "__main__":
    # استخدام مستقل: python tts.py <work_dir> <script_file> [voice]
    wd, sf = sys.argv[1], sys.argv[2]
    v = sys.argv[3] if len(sys.argv) > 3 else VOICE_FALLBACK
    with open(sf, "r", encoding="utf-8") as fh:
        sc = fh.read()
    generate_narration(wd, sc, v, "manual")
