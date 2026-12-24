"""تجميع الخط الزمني — دمج الأقسام + توقيتات الكلمات + كابشن كاريوكي → props.json.

المنطق:
  - نص الكابشن والكروت ييجي من السكريبت نفسه (عربي سليم)، والـwhisper بيستخدم
    للتوقيتات بس: بنطابق كلمات السكريبت بكلمات التفريغ بالترتيب، وناخد التوقيت
    من التفريغ والنص من السكريبت. لو كلمة مش لاقية مطابقة، بنستخدم توقيت
    أقرب كلمة (تقدير خطي بين الجيران).
  - كل كلمة تُنسب لقسمها حسب زمن بدايتها ضمن إزاحات sections.json.
  - الكلمات تُجمَّع في مجموعات كابشن (حتى 3 كلمات، أو عند فاصل زمني > 0.6 ث،
    أو عند علامة ترقيم ختامية) — الرندر يعرض المجموعة النشطة مع إبراز الكلمة الحالية.
  - props.json هو مدخل كومبوزيشن VerticalShort في Remotion.
"""

import difflib
import json
import os
import re
import sys
from typing import Any, Dict, List, Optional, Tuple

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import db as dbm  # noqa: E402

MAX_GROUP_WORDS = 3
GROUP_GAP_SEC = 0.6
SENTENCE_ENDINGS = ("؟", "!", ".", "،", "؛", ":", "?", "!", ",")
SRT_MAX_CHARS = 42

_DIAC = re.compile(r"[\u0610-\u061A\u064B-\u0652\u0670\u06D6-\u06ED]")
_NON_ARABIC = re.compile(r"[^\u0621-\u064A\u0660-\u0669]+")


def normalize(word: str) -> str:
    """تطبيع للمقارنة فقط (مش للعرض): تشكيل، همزات، تاء مربوطة، ياء."""
    w = _DIAC.sub("", word or "")
    w = _NON_ARABIC.sub("", w)
    w = (
        w.replace("أ", "ا")
        .replace("إ", "ا")
        .replace("آ", "ا")
        .replace("ٱ", "ا")
        .replace("ى", "ي")
        .replace("ئ", "ي")
        .replace("ؤ", "و")
        .replace("ة", "ه")
    )
    return w


def script_words(sections: List[Dict[str, Any]]) -> List[Dict[str, str]]:
    """كلمات السكريبت بالترتيب، وكل كلمة عارفة قسمها."""
    out: List[Dict[str, str]] = []
    for sec in sections:
        for tok in re.split(r"\s+", (sec.get("text") or "").strip()):
            if tok:
                out.append({"word": tok, "section": sec["name"]})
    return out


def align_times(script: List[Dict[str, str]], asr: List[Dict[str, Any]]) -> List[Optional[Tuple[float, float]]]:
    """توقيت لكل كلمة سكريبت: مطابقة بالترتيب مع كلمات التفريغ."""
    a = [normalize(w["word"]) for w in script]
    b = [normalize(w["word"]) for w in asr]
    times: List[Optional[Tuple[float, float]]] = [None] * len(a)
    if not b:
        return times

    sm = difflib.SequenceMatcher(a=a, b=b, autojunk=False)
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                times[i1 + k] = (float(asr[j1 + k]["start"]), float(asr[j1 + k]["end"]))
        elif tag == "replace":
            n_s, n_a = i2 - i1, j2 - j1
            if n_a <= 0:
                continue
            for k in range(n_s):
                idx = j1 + min(n_a - 1, int(k * n_a / n_s))
                times[i1 + k] = (float(asr[idx]["start"]), float(asr[idx]["end"]))
        # delete: الكلمة مش موجودة في الصوت → تتقدّر تحت بالاستقراء

    # استقراء للكلمات اللي ملهاش توقيت: توزيع خطي بين آخر توقيت معروف والتوقيت اللي بعده
    i = 0
    while i < len(times):
        if times[i] is not None:
            i += 1
            continue
        start = i
        while i < len(times) and times[i] is None:
            i += 1
        end = i  # أول كلمة معروفة بعد الفراغ (أو len)
        prev_end = times[start - 1][1] if start > 0 and times[start - 1] else (0.0 if start == 0 else None)
        next_start = times[end][0] if end < len(times) and times[end] else None
        if prev_end is None and next_start is None:
            prev_end, next_start = 0.0, 0.4
        if prev_end is None:
            prev_end = max(0.0, next_start - 0.35 * (end - start))
        if next_start is None:
            next_start = prev_end + 0.35 * (end - start)
        span = max(0.08 * (end - start), next_start - prev_end)
        step = span / (end - start)
        for k in range(start, end):
            s = prev_end + step * (k - start)
            times[k] = (round(s, 3), round(s + step * 0.92, 3))
    return times


def build_words(sections: List[Dict[str, Any]], asr_words: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """كلمات الكابشن: نص من السكريبت + توقيت من التفريغ."""
    script = script_words(sections)
    times = align_times(script, asr_words)
    words: List[Dict[str, Any]] = []
    for item, t in zip(script, times):
        if t is None:
            continue
        # القسم من السكريبت نفسه (مش من التوقيت) — كل مشهد ياخد كلماته بالظبط
        words.append({
            "word": item["word"],
            "section": item["section"],
            "start": round(t[0], 3),
            "end": round(t[1], 3),
        })
    return words


def group_words(words: List[Dict[str, Any]], sections: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """تجميع الكلمات في مجموعات كابشن مرتبطة بالأقسام."""
    groups: List[Dict[str, Any]] = []
    current: List[Dict[str, Any]] = []
    section_of = None

    def section_for(t: float) -> str:
        # الأول القسم اللي الكلمة جوّاه بالظبط، وبعدها نوسّع هامش نصف ثانية
        for sec in sections:
            if sec["start"] - 0.001 <= t < sec["end"]:
                return sec["name"]
        for sec in sections:
            if sec["start"] - 0.001 <= t < sec["end"] + 0.5:
                return sec["name"]
        return sections[-1]["name"] if sections else "body1"

    def flush() -> None:
        nonlocal current
        if not current:
            return
        groups.append({
            "section": section_of,
            "start": current[0]["start"],
            "end": current[-1]["end"],
            "words": current,
        })
        current = []

    for w in words:
        sec = w.get("section") or section_for(w["start"])
        if current:
            gap = w["start"] - current[-1]["end"]
            ends_sentence = current[-1]["word"].endswith(SENTENCE_ENDINGS)
            if sec != section_of or len(current) >= MAX_GROUP_WORDS or gap > GROUP_GAP_SEC or ends_sentence:
                flush()
        if not current:
            section_of = sec
        current.append(w)
    flush()
    return groups


def _fmt_srt_time(sec: float) -> str:
    ms = int(round(sec * 1000))
    h, rem = divmod(ms, 3600_000)
    m, rem = divmod(rem, 60_000)
    s, ms = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def write_srt(words: List[Dict[str, Any]], path: str) -> None:
    """SRT بنص السكريبت (مش التفريغ) — جمل قصيرة حسب الترقيم والطول."""
    cues: List[List[Dict[str, Any]]] = []
    cur: List[Dict[str, Any]] = []
    for w in words:
        cur.append(w)
        text = " ".join(x["word"] for x in cur)
        if w["word"].endswith(SENTENCE_ENDINGS) or len(text) >= SRT_MAX_CHARS:
            cues.append(cur)
            cur = []
    if cur:
        cues.append(cur)
    with open(path, "w", encoding="utf-8") as f:
        for i, cue in enumerate(cues, start=1):
            text = " ".join(x["word"] for x in cue).strip()
            f.write(f"{i}\n{_fmt_srt_time(cue[0]['start'])} --> {_fmt_srt_time(cue[-1]['end'])}\n{text}\n\n")


def assemble(work_dir: str, style: str, job_id: str) -> str:
    dbm.set_stage(job_id, "timeline", 60)

    sections_path = os.path.join(work_dir, "sections.json")
    words_path = os.path.join(work_dir, "words.json")
    for p in (sections_path, words_path):
        if not os.path.exists(p):
            dbm.fail_fast(f"ملف ناقص للتجميع: {p}", job_id)

    with open(sections_path, "r", encoding="utf-8") as f:
        tts_data = json.load(f)
    with open(words_path, "r", encoding="utf-8") as f:
        asr_words = json.load(f)

    sections: List[Dict[str, Any]] = tts_data["sections"]
    total = float(tts_data["total_duration"])

    # نص الكابشن من السكريبت، التوقيت من التفريغ
    words = build_words(sections, asr_words)
    if not words:
        dbm.fail_fast("تعذّر بناء كلمات الكابشن من السكريبت", job_id)

    groups = group_words(words, sections)
    print(
        f"[assemble] {len(groups)} مجموعة كابشن / {len(words)} كلمة من السكريبت / "
        f"{len(asr_words)} كلمة تفريغ / {len(sections)} أقسام"
    )

    srt_path = os.path.join(work_dir, "narration.srt")
    write_srt(words, srt_path)
    print(f"[assemble] SRT من نص السكريبت: {srt_path}")

    hook = next((s["text"] for s in sections if s["name"] == "hook"), "")
    cta = next((s["text"] for s in sections if s["name"] == "cta"), "")

    props = {
        "style": style,
        "durationSec": round(total, 3),
        "fps": 30,
        "hook": hook,
        "cta": cta,
        "sections": [
            {"name": s["name"], "text": s["text"], "start": s["start"], "end": s["end"]}
            for s in sections
        ],
        "groups": groups,
    }

    props_path = os.path.join(work_dir, "props.json")
    with open(props_path, "w", encoding="utf-8") as f:
        json.dump(props, f, ensure_ascii=False, indent=2)

    print(f"[assemble] props.json — المدة {total:.2f}s")
    return props_path


if __name__ == "__main__":
    assemble(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "clean-dark", "manual")
