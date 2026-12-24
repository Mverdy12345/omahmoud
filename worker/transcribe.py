"""التفريغ والتوقيتات — faster-whisper على CPU (int8).

المدخلات: work/narration.mp3 (الصوت النهائي بعد التشذيب — حتى تتطابق التوقيتات).
المخرجات:
  work/words.json     [{word, start, end}] بالثواني — للكابشن الكاريوكي
  work/segments.json  [{start, end, text}]      — للمرجعية
  work/narration.srt  ملف ترجمة SRT قابل للتحميل
"""

import json
import os
import sys
from typing import Any, Dict, List

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import db as dbm  # noqa: E402

WHISPER_MODEL = os.environ.get("WHISPER_MODEL", "small")


def _fmt_srt_time(sec: float) -> str:
    ms = int(round(sec * 1000))
    h, rem = divmod(ms, 3600_000)
    m, rem = divmod(rem, 60_000)
    s, ms = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def transcribe(work_dir: str, job_id: str) -> Dict[str, Any]:
    dbm.set_stage(job_id, "captions", 45)
    audio_path = os.path.join(work_dir, "narration.mp3")
    if not os.path.exists(audio_path):
        dbm.fail_fast("narration.mp3 غير موجود — شغّل tts.py أولًا", job_id)

    from faster_whisper import WhisperModel

    print(f"[whisper] تحميل الموديل {WHISPER_MODEL} (cpu/int8)…")
    model = WhisperModel(WHISPER_MODEL, device="cpu", compute_type="int8")

    print("[whisper] بدء التفريغ مع توقيتات الكلمات…")
    segments_iter, info = model.transcribe(
        audio_path,
        language="ar",
        word_timestamps=True,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 300},
    )

    words: List[Dict[str, Any]] = []
    segments: List[Dict[str, Any]] = []
    for seg in segments_iter:
        seg_text = (seg.text or "").strip()
        if seg_text:
            segments.append({"start": round(seg.start, 3), "end": round(seg.end, 3), "text": seg_text})
        for w in (seg.words or []):
            token = (w.word or "").strip()
            if token:
                words.append({"word": token, "start": round(w.start, 3), "end": round(w.end, 3)})

    if not words:
        dbm.fail_fast("التفريغ لم يُنتج توقيتات كلمات — تحقق من صوت الإدخال", job_id)

    print(f"[whisper] اكتمل: {len(words)} كلمة / {len(segments)} مقطع — لغة كشفها: {info.language}")

    words_path = os.path.join(work_dir, "words.json")
    with open(words_path, "w", encoding="utf-8") as f:
        json.dump(words, f, ensure_ascii=False, indent=2)

    segments_path = os.path.join(work_dir, "segments.json")
    with open(segments_path, "w", encoding="utf-8") as f:
        json.dump(segments, f, ensure_ascii=False, indent=2)

    # SRT من المقاطع
    srt_path = os.path.join(work_dir, "narration.srt")
    with open(srt_path, "w", encoding="utf-8") as f:
        for i, seg in enumerate(segments, start=1):
            f.write(f"{i}\n{_fmt_srt_time(seg['start'])} --> {_fmt_srt_time(seg['end'])}\n{seg['text']}\n\n")

    print(f"[whisper] SRT: {srt_path}")
    return {"words": words, "segments": segments, "srt": srt_path}


if __name__ == "__main__":
    transcribe(sys.argv[1], "manual")
