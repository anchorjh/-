"""AI 없이 코드로 하는 원고 점검. 결과는 AI 점검에 참고 자료로 넘기고, 회차 기록에도 남긴다."""
import re
from collections import Counter

from .textutil import count_chars

# 근대 이후 외래어·단위. 조선·고려·중원 배경 어디에도 나오면 안 되는 말.
DEFAULT_ANACHRONISMS = [
    "오케이", "스트레스", "타이밍", "시스템", "에너지", "멘탈", "체크", "프로그램", "스타일",
    "킬로", "미터", "센티", "퍼센트", "%", "초침", "분침", "커피", "택시", "스트레칭",
]

# AI 문체에서 자주 넘치는 표현과 한 회에 허용할 최대 횟수.
DEFAULT_STYLE_WATCH = {
    "마치": 4, "묘한": 2, "깨달았다": 2, "그 순간": 3, "알 수 없는": 2, "어쩌면": 3,
    "숨을 삼켰다": 1, "침묵이 흘렀다": 1, "입꼬리": 2, "심장이 쿵": 1, "등골이 서늘": 1,
}


def issue(kind, severity, problem, where="", fix=""):
    return {"type": kind, "severity": severity, "problem": problem, "where": where, "fix": fix, "source": "code"}


def length_issue(text, cfg):
    spaces = cfg.get("count_spaces", True)
    n = count_chars(text, spaces)
    lo, hi = cfg["min"], cfg["max"]
    label = "공백 포함" if spaces else "공백 제외"
    if n < lo:
        sev = "critical" if n < lo * 0.9 else "minor"
        return issue("length", sev, f"분량 부족: {n:,}자({label}), 기준 {lo:,}~{hi:,}자",
                     fix=f"새 사건을 늘리지 말고 기존 장면의 행동·대사·긴장을 구체화해 {lo:,}자 이상으로")
    if n > hi:
        sev = "critical" if n > hi * 1.15 else "minor"
        return issue("length", sev, f"분량 초과: {n:,}자({label}), 기준 {lo:,}~{hi:,}자",
                     fix=f"설명과 반복을 덜어 {hi:,}자 이하로")
    return None


def style_issues(text, watch=None):
    watch = DEFAULT_STYLE_WATCH if watch is None else watch
    out = []
    for phrase, limit in watch.items():
        c = text.count(phrase)
        if c > limit:
            out.append(issue("style", "minor", f"'{phrase}' {c}회 (권장 {limit}회 이하)", where=phrase,
                             fix="일부를 행동·구체적 묘사로 바꾸거나 삭제"))
    return out


def repetition_issues(text, n=3, min_count=4, top=3):
    """같은 어절 n-gram 이 한 회에 여러 번 나오면 표현 반복으로 본다."""
    words = re.findall(r"\S+", text)
    grams = Counter(" ".join(words[i:i + n]) for i in range(len(words) - n + 1))
    rep = [(g, c) for g, c in grams.most_common(top * 3) if c >= min_count and len(g) >= 6]
    return [issue("style", "minor", f"같은 표현 {c}회 반복: '{g}'", where=g, fix="표현을 바꾸거나 줄이기")
            for g, c in rep[:top]]


def short_sentence_run_issue(text, max_len=14, run=6):
    """짧은 문장이 길게 이어지는 단조로운 리듬."""
    sents = [s.strip() for s in re.split(r"(?<=[.!?…])\s+", text) if s.strip()]
    streak = best = 0
    for s in sents:
        if not s.startswith(("\"", "“", "「", "'")) and len(s) <= max_len:
            streak += 1
            best = max(best, streak)
        else:
            streak = 0
    if best >= run:
        return issue("style", "minor", f"짧은 서술문이 {best}개 연속(단조로운 리듬)", fix="문장 길이에 변화를 주기")
    return None


def anachronism_issues(text, words=None):
    words = DEFAULT_ANACHRONISMS if words is None else words
    found = [w for w in words if w in text]
    if not found:
        return []
    return [issue("history", "critical", "시대에 맞지 않는 말: " + ", ".join(found), where=", ".join(found),
                  fix="시대에 맞는 말로 교체")]


def dead_character_hints(text, state):
    """기록상 사망한 인물이 이름으로 나오면 확인하도록 표시(회상일 수도 있으므로 판단은 AI 점검에 맡김)."""
    out = []
    for ch in state.get("characters", []):
        if "사망" in ch.get("status", "") and ch.get("name") and ch["name"] in text:
            out.append(issue("continuity", "minor",
                             f"기록상 사망한 인물 '{ch['name']}'이(가) 등장함. 회상·언급인지 확인 필요", where=ch["name"]))
    return out


def run_all(text, cfg, state):
    out = []
    li = length_issue(text, cfg["episode_chars"])
    if li:
        out.append(li)
    out += anachronism_issues(text, cfg.get("anachronisms"))
    out += style_issues(text, cfg.get("style_watch"))
    out += repetition_issues(text)
    sr = short_sentence_run_issue(text)
    if sr:
        out.append(sr)
    out += dead_character_hints(text, state)
    return out
