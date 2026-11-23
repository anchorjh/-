"""API 키 없이 도는 테스트. 실행: python -m unittest discover -s tests"""
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from engine import checks  # noqa: E402
from engine.llm import LLMError, MockLLM  # noqa: E402
from engine.pipeline import Engine  # noqa: E402
from engine.store import Work  # noqa: E402
from engine.textutil import clean_episode, count_chars  # noqa: E402

SRC = ROOT / "works" / "jeongisu"


def make_work(tmp, **over):
    d = Path(tmp) / "w"
    d.mkdir()
    shutil.copy(SRC / "bible.md", d / "bible.md")
    cfg = json.loads((SRC / "work.json").read_text(encoding="utf-8"))
    cfg.update(over)
    (d / "work.json").write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")
    return Work(d)


def quiet(*_):
    pass


class TextTests(unittest.TestCase):
    def test_count(self):
        self.assertEqual(count_chars("가 나\n다"), 4)
        self.assertEqual(count_chars("가 나\n다", spaces=False), 3)

    def test_clean_strips_wrappers(self):
        raw = "```\n# 제3화 불타는 밤\n\n첫 문단.\n\n둘째 문단.\n\n(다음 화에 계속)\n```"
        self.assertEqual(clean_episode(raw), "첫 문단.\n\n둘째 문단.\n")

    def test_clean_keeps_body(self):
        self.assertEqual(clean_episode("담은 웃었다.\n\n\n\n\"전하.\""), "담은 웃었다.\n\n\"전하.\"\n")


class CheckTests(unittest.TestCase):
    cfg = {"min": 100, "max": 200, "count_spaces": True}

    def test_length(self):
        self.assertIsNone(checks.length_issue("가" * 150, self.cfg))
        self.assertEqual(checks.length_issue("가" * 95, self.cfg)["severity"], "minor")
        self.assertEqual(checks.length_issue("가" * 50, self.cfg)["severity"], "critical")
        self.assertEqual(checks.length_issue("가" * 300, self.cfg)["severity"], "critical")

    def test_anachronism(self):
        self.assertEqual(checks.anachronism_issues("그는 스트레스를 받았다.")[0]["severity"], "critical")
        self.assertEqual(checks.anachronism_issues("그는 숨을 골랐다."), [])

    def test_dead_character(self):
        state = {"characters": [{"name": "허종", "status": "사망"}, {"name": "설아", "status": "생존"}]}
        hits = checks.dead_character_hints("허종이 웃었다. 설아가 보았다.", state)
        self.assertEqual(len(hits), 1)
        self.assertIn("허종", hits[0]["problem"])

    def test_style_watch(self):
        self.assertTrue(checks.style_issues("마치 " * 6))
        self.assertFalse(checks.style_issues("마치 " * 2))


class EngineTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.work = make_work(self.tmp)

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def engine(self, llm=None):
        return Engine(self.work, llm or MockLLM(), log=quiet)

    def test_master_sums_to_target(self):
        m = self.engine().plan_master()
        self.assertEqual(sum(p["episodes"] for p in m["parts"]), 120)
        ids = [s["id"] for p in m["parts"] for s in p["inner_stories"]]
        self.assertEqual(len(ids), len(set(ids)))

    def test_normalize_master(self):
        e = self.engine()
        bad = {"logline": "", "ending": "", "parts": [
            {"no": 7, "title": "a", "episodes": 50, "frame_arc": "", "turning_point": "",
             "inner_stories": [{"id": "S01", "title": "", "genre": "무협", "era": "", "episodes": 3, "premise": "",
                                "link_to_frame": ""}]},
            {"no": 9, "title": "b", "episodes": 50, "frame_arc": "", "turning_point": "",
             "inner_stories": [{"id": "S01", "title": "", "genre": "역사", "era": "", "episodes": 3, "premise": "",
                                "link_to_frame": ""}]}]}
        m = e._normalize_master(bad)
        self.assertEqual([p["no"] for p in m["parts"]], [1, 2])
        self.assertEqual(m["parts"][-1]["episodes"], 70)
        self.assertEqual([s["id"] for p in m["parts"] for s in p["inner_stories"]], ["S01", "S02"])

    def test_write_three(self):
        e = self.engine()
        e.write(3)
        w = self.work
        self.assertEqual(w.written(), 3)
        self.assertEqual([x["no"] for x in w.summaries()], [1, 2, 3])
        st = w.state()
        self.assertEqual(st["night"], 3)
        self.assertEqual(st["thread_seq"], 3)
        self.assertEqual([t["status"] for t in st["threads"]], ["resolved", "open", "open"])  # 3화에서 T001 회수
        for n in range(4):
            self.assertTrue(w.p("memory", "snapshots", f"{n:04d}.json").exists())
        meta = w.episode_meta(2)
        self.assertGreaterEqual(meta["chars_with_spaces"], 5000)
        self.assertFalse(w.p("episodes", "0003.draft.txt").exists())
        self.assertEqual(len(w.usage_log()), 2 + 3 * 3)  # 전체 구성 + 1부 계획 + 회차마다 집필·점검·기록

    def test_cache_prefix_is_stable(self):
        """설정집+전체 구성 블록이 회차가 바뀌어도 한 글자도 달라지지 않아야 캐시가 맞는다."""
        llm = MockLLM()
        self.engine(llm).write(3)
        eps = [c for c in llm.calls if c.kind in ("episode", "check", "extract")]
        first = {json.dumps(c.blocks[0], ensure_ascii=False) for c in eps}
        self.assertEqual(len(first), 1)
        self.assertEqual(eps[0].blocks[0]["cache_control"], {"type": "ephemeral", "ttl": "1h"})
        self.assertEqual(eps[0].blocks[1]["cache_control"], {"type": "ephemeral", "ttl": "5m"})
        # 같은 회차의 집필·점검·기록은 둘째 블록까지 같다
        by_ep = {}
        for c in eps:
            by_ep.setdefault(c.meta["no"], set()).add(c.blocks[1]["text"])
        self.assertTrue(all(len(v) == 1 for v in by_ep.values()))
        self.assertEqual(len({c.system for c in llm.calls}), 1)

    def test_check_triggers_one_revision(self):
        llm = MockLLM(script={"check": {2: "revise"}})
        self.engine(llm).write(2)
        meta = self.work.episode_meta(2)
        self.assertEqual(meta["revisions"], 1)
        self.assertFalse(meta["needs_review"])
        self.assertEqual(self.work.episode_meta(1)["revisions"], 0)
        kinds = [c.kind for c in llm.calls if c.meta.get("no") == 2]
        self.assertEqual(kinds, ["episode", "check", "revise", "extract"])

    def test_resume_after_crash(self):
        class Crash(MockLLM):
            def _extract(self, m):
                raise LLMError("네트워크 오류")
        e = self.engine(Crash())
        with self.assertRaises(LLMError):
            e.write(1)
        self.assertEqual(self.work.written(), 0)
        self.assertTrue(self.work.p("episodes", "0001.draft.txt").exists())
        llm = MockLLM()
        self.engine(llm).write(1)
        self.assertEqual(self.work.written(), 1)
        self.assertEqual([c.kind for c in llm.calls], ["extract"])  # 초안·점검은 다시 하지 않는다

    def test_rollback_and_revise(self):
        e = self.engine()
        e.write(3)
        e.rollback(1)
        self.assertEqual(self.work.written(), 1)
        self.assertEqual(self.work.state(), self.work.load_snapshot(1))
        self.assertEqual(len(self.work.summaries()), 1)
        llm = MockLLM()
        meta = self.engine(llm).revise_latest("왕의 말투를 더 차갑게")
        self.assertEqual(meta["no"], 1)
        self.assertEqual(meta["revisions"], 1)
        self.assertEqual([c.kind for c in llm.calls], ["revise", "extract"])
        self.assertIn("왕의 말투를 더 차갑게", llm.calls[0].blocks[-1]["text"])

    def test_budget_stops(self):
        e = self.engine()
        done = e.write(10, max_usd=0.0001)
        self.assertEqual(len(done), 1)

    def test_apply_extract(self):
        state = {"night": 5, "frame_status": "", "characters": [{"name": "담", "status": "생존", "location": "침전",
                                                                 "note": "기억력", "last_seen": 1}],
                 "threads": [{"id": "T001", "desc": "붉은 책", "payoff_hint": "", "planted": 1, "status": "open"}],
                 "thread_seq": 1, "inner_stories": {}, "facts": []}
        data = {"one_line": "", "summary": "", "night": 3, "frame_status": "위험",
                "character_updates": [{"name": "담", "status": "부상", "location": "옥사", "note": ""},
                                      {"name": "차무겸", "status": "생존", "location": "침전 밖", "note": "절정"}],
                "new_facts": ["담은 왼손을 다쳤다", " "],
                "threads_planted": [{"desc": "불탄 비녀", "payoff_hint": "대비"}],
                "threads_resolved": [{"id": "T001", "how": "펼쳐 봄"}, {"id": "T999", "how": ""}],
                "inner_story": {"story_id": "S01", "status": "진행", "note": ""}, "cliffhanger": ""}
        s = Engine.apply_extract(state, 6, data)
        self.assertEqual(s["night"], 5)  # 밤은 뒤로 가지 않는다
        self.assertEqual(s["characters"][0]["status"], "부상")
        self.assertEqual(s["characters"][0]["note"], "기억력")  # 빈 메모는 기존 메모를 지우지 않는다
        self.assertEqual(len(s["characters"]), 2)
        self.assertEqual(s["facts"], [{"no": 6, "text": "담은 왼손을 다쳤다"}])
        self.assertEqual(s["threads"][0]["status"], "resolved")
        self.assertEqual(s["threads"][1]["id"], "T002")
        self.assertEqual(s["inner_stories"]["S01"]["first"], 6)
        self.assertEqual(state["night"], 5)  # 원본은 건드리지 않는다

    def test_target_reached(self):
        w = self.work
        w.config["target_episodes"] = 12
        w.config["arc_size"] = {"min": 5, "max": 7}
        e = self.engine()
        done = e.write(20)
        self.assertEqual(len(done), 12)
        self.assertEqual(w.written(), 12)
        self.assertEqual(sum(p["episodes"] for p in w.master()["parts"]), 12)


class MockModeCopyTests(unittest.TestCase):
    def test_mock_never_touches_original(self):
        from engine.cli import mock_copy
        tmp = tempfile.mkdtemp()
        try:
            w = make_work(tmp)
            dst = mock_copy(w.root)
            self.assertEqual(dst.name, "w-mock")
            self.assertTrue((dst / "bible.md").exists())
            self.assertEqual(mock_copy(dst), dst)
        finally:
            shutil.rmtree(tmp)


if __name__ == "__main__":
    unittest.main()
