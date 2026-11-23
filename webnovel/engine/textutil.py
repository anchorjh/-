"""글자 수 세기와 원고 정리."""
import re

_FENCE = re.compile(r"^\s*```.*$", re.M)
_TITLE_LINE = re.compile(r"^\s*(#+\s*.*|제\s*\d+\s*화.*|\d+\s*화\s*[.:].*)$")
_TO_BE_CONTINUED = re.compile(r"^[\s\(\[<〈《\-—–~*]*(다음\s*화에\s*계속|다음\s*회에\s*계속|계속\s*[\.…]*)[\s\)\]>〉》\-—–~*]*$")


def count_chars(text: str, spaces: bool = True) -> int:
    """연재 플랫폼식 글자 수. spaces=True 는 공백 포함(줄바꿈 제외), False 는 모든 공백 제외."""
    if spaces:
        return len(text.replace("\r", "").replace("\n", ""))
    return len(re.sub(r"\s", "", text))


def clean_episode(text: str) -> str:
    """모델이 붙인 제목 줄, 코드 울타리, '다음 화에 계속' 같은 군더더기를 걷어 낸다."""
    text = _FENCE.sub("", text.replace("\r\n", "\n")).strip("\n")
    lines = text.split("\n")
    while lines and (not lines[0].strip() or _TITLE_LINE.match(lines[0])):
        lines.pop(0)
    while lines and (not lines[-1].strip() or _TO_BE_CONTINUED.match(lines[-1])):
        lines.pop()
    out = "\n".join(lines)
    out = re.sub(r"\n{3,}", "\n\n", out)
    return out.strip() + "\n"


def sentences(text: str):
    return [s for s in re.split(r"(?<=[.!?…」”\"])\s+", text) if s.strip()]
