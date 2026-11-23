"""작품 폴더의 파일 저장소. 모든 기록은 사람이 열어 볼 수 있는 JSON·텍스트로 남긴다.

works/<작품>/
  work.json            작품 설정
  bible.md             설정집(사람이 고쳐 써도 된다)
  plan/master.json     전체 연재 구성
  plan/part_01.json    부별 회차 계획
  episodes/0001.txt    완성 원고, 0001.json 회차 기록, 0001.draft.* 작업 중 초안
  memory/state.json    현재 연속성 기록, memory/snapshots/0001.json 각 회차 직후 기록
  memory/summaries.json 회차 요약, memory/usage.jsonl 사용량·비용 장부
"""
import copy
import json
import os
import time
from pathlib import Path

DEFAULTS = {
    "title": "",
    "target_episodes": 120,
    "episode_chars": {"min": 5000, "max": 6500, "count_spaces": True},
    "arc_size": {"min": 10, "max": 16},
    "episode_mix": {"frame": 20, "inner": 60, "mixed": 20},
    "maturity": "mature",
    "model": "claude-opus-5-5",
    "effort": {"plan": "high", "write": "high", "check": "medium", "extract": "medium"},
    "fallbacks": True,
    "auto_revise": 1,
    "context": {"recent_full": 2, "recent_summaries": 20},
    "pricing_usd_per_mtok": {"input": 4.0, "output": 20.0, "cache_read": 0.2},
}

EMPTY_STATE = {"night": 0, "frame_status": "", "characters": [], "threads": [], "thread_seq": 0,
               "inner_stories": {}, "facts": []}


def deep_merge(base, over):
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        out[k] = deep_merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


def _write(path: Path, text: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def _dump(obj):
    return json.dumps(obj, ensure_ascii=False, indent=2) + "\n"


class Work:
    def __init__(self, root):
        self.root = Path(root)
        if not (self.root / "work.json").exists():
            raise FileNotFoundError(f"{self.root}/work.json 이 없습니다. 작품 폴더를 확인하세요.")
        self.config = deep_merge(DEFAULTS, json.loads((self.root / "work.json").read_text(encoding="utf-8")))

    # 경로
    def p(self, *parts) -> Path:
        return self.root.joinpath(*parts)

    def _read_json(self, *parts, default=None):
        f = self.p(*parts)
        return json.loads(f.read_text(encoding="utf-8")) if f.exists() else copy.deepcopy(default)

    # 설정집·계획
    def bible(self) -> str:
        return self.p("bible.md").read_text(encoding="utf-8")

    def master(self):
        return self._read_json("plan", "master.json")

    def save_master(self, d):
        _write(self.p("plan", "master.json"), _dump(d))

    def part(self, n):
        return self._read_json("plan", f"part_{n:02d}.json")

    def save_part(self, n, d):
        _write(self.p("plan", f"part_{n:02d}.json"), _dump(d))

    # 회차
    def written(self) -> int:
        n = 0
        while self.p("episodes", f"{n + 1:04d}.txt").exists():
            n += 1
        return n

    def episode_text(self, n):
        return self.p("episodes", f"{n:04d}.txt").read_text(encoding="utf-8")

    def episode_meta(self, n):
        return self._read_json("episodes", f"{n:04d}.json", default={})

    def save_episode(self, n, text, meta):
        _write(self.p("episodes", f"{n:04d}.json"), _dump(meta))
        _write(self.p("episodes", f"{n:04d}.txt"), text)   # 원고를 마지막에 써야 written() 이 완성본만 센다

    def delete_episode(self, n):
        for suffix in (".txt", ".json", ".draft.txt", ".draft.json"):
            f = self.p("episodes", f"{n:04d}{suffix}")
            if f.exists():
                f.unlink()

    def draft(self, n):
        f = self.p("episodes", f"{n:04d}.draft.txt")
        if not f.exists():
            return None, {}
        return f.read_text(encoding="utf-8"), self._read_json("episodes", f"{n:04d}.draft.json", default={})

    def save_draft(self, n, text, stage):
        _write(self.p("episodes", f"{n:04d}.draft.json"), _dump(stage))
        _write(self.p("episodes", f"{n:04d}.draft.txt"), text)

    def clear_draft(self, n):
        for suffix in (".draft.txt", ".draft.json"):
            f = self.p("episodes", f"{n:04d}{suffix}")
            if f.exists():
                f.unlink()

    # 연속성 기록
    def state(self):
        return self._read_json("memory", "state.json", default=EMPTY_STATE)

    def save_state(self, s):
        _write(self.p("memory", "state.json"), _dump(s))

    def snapshot(self, n, s):
        _write(self.p("memory", "snapshots", f"{n:04d}.json"), _dump(s))

    def load_snapshot(self, n):
        s = self._read_json("memory", "snapshots", f"{n:04d}.json")
        if s is None:
            if n == 0:
                return copy.deepcopy(EMPTY_STATE)
            raise FileNotFoundError(f"{n}화 직후 기록이 없습니다.")
        return s

    def summaries(self):
        return self._read_json("memory", "summaries.json", default=[])

    def save_summaries(self, s):
        _write(self.p("memory", "summaries.json"), _dump(s))

    # 사용량 장부(되돌리기와 상관없이 계속 쌓인다)
    def add_usage(self, rec):
        f = self.p("memory", "usage.jsonl")
        f.parent.mkdir(parents=True, exist_ok=True)
        rec = {"time": time.strftime("%Y-%m-%d %H:%M:%S"), **rec}
        with f.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")

    def usage_log(self):
        f = self.p("memory", "usage.jsonl")
        if not f.exists():
            return []
        return [json.loads(line) for line in f.read_text(encoding="utf-8").splitlines() if line.strip()]
