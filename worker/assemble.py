"""تجميع الخط الزمني — دمج الأقسام + توقيتات الكلمات + كابشن كاريوكي → props.json.

المنطق:
  - كل كلمة تُنسب لقسمها حسب زمن بدايتها ضمن إزاحات sections.json.
  - الكلمات تُجمَّع في مجموعات كابشن (حتى 3 كلمات، أو عند فاصل زمني > 0.6 ث،
    أو عند علامة ترقيم ختامية) — الرندر يعرض المجموعة النشطة مع إبراز الكلمة الحالية.
  - props.json هو مدخل كومبوزيشن VerticalShort في Remotion.
"""

import json
import os
import sys
from typing import Any, Dict, List

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import db as dbm  # noqa: E402

MAX_GROUP_WORDS = 3
GROUP_GAP_SEC = 0.6
SENTENCE_ENDINGS = ("؟", "!", ".", "،", "؛", ":", "?", "!", ",")


def group_words(words: List[Dict[str, Any]], sections: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """تجميع الكلمات في مجموعات كابشن مرتبطة بالأقسام."""
    groups: List[Dict[str, Any]] = []
    current: List[Dict[str, Any]] = []
    section_of = None

    def section_for(t: float) -> str:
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
        sec = section_for(w["start"])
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
        words = json.load(f)

    sections: List[Dict[str, Any]] = tts_data["sections"]
    total = float(tts_data["total_duration"])

    groups = group_words(words, sections)
    print(f"[assemble] {len(groups)} مجموعة كابشن / {len(words)} كلمة / {len(sections)} أقسام")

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
