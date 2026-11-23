"""연재 엔진: 전체 구성 → 부별 회차 계획 → 회차마다 집필 · 점검 · (고쳐 쓰기) · 기록."""
import copy
import re

from . import checks, prompts, schemas
from .llm import Call, usage_cost
from .textutil import clean_episode, count_chars


class EngineError(Exception):
    pass


def _block(text, ttl=None):
    b = {"type": "text", "text": text}
    if ttl:
        b["cache_control"] = {"type": "ephemeral", "ttl": ttl}
    return b


def _bullets(items, empty="없음"):
    items = [i for i in items if i]
    return "\n".join(f"  - {i}" for i in items) if items else f"  - {empty}"


class Engine:
    def __init__(self, work, llm, log=print, show_text=False, progress=None):
        self.work, self.llm, self.log, self.show_text = work, llm, log, show_text
        self.progress = (log is print) if progress is None else progress
        self.cfg = work.config
        self.system = prompts.system_prompt(self.cfg["maturity"])
        self.run_usd = 0.0

    # ------------------------------------------------------------------ 호출
    def _call(self, kind, blocks, task, *, effort, schema=None, max_tokens=32000, meta=None, episode=None,
              on_text=None):
        call = Call(kind=kind, system=self.system, blocks=blocks + [_block(task)], effort=effort,
                    max_tokens=max_tokens, schema=schema, meta=meta or {}, on_text=on_text)
        res = self.llm.run(call)
        usd = usage_cost(res.usage, self.cfg["pricing_usd_per_mtok"])
        self.run_usd += usd
        self.work.add_usage({"kind": kind, "episode": episode, "model": res.model, **res.usage,
                             "usd": round(usd, 5), "prompt_version": prompts.PROMPT_VERSION})
        return res

    # ------------------------------------------------------------------ 자료 블록
    def _render_master(self, m):
        lines = ["## 전체 연재 구성", f"한 줄 소개: {m['logline']}", f"결말: {m['ending']}"]
        for part, (s, e) in zip(m["parts"], self._part_ranges(m)):
            lines += ["", f"### 제{part['no']}부 「{part['title']}」 ({s}~{e}화)",
                      f"바깥 전개: {part['frame_arc']}", f"전환점: {part['turning_point']}", "안쪽 이야기:"]
            for st in part["inner_stories"]:
                lines.append(f"- {st['id']} 「{st['title']}」 [{st['genre']} / {st['era']}] {st['episodes']}화 — "
                             f"{st['premise']} (연결: {st['link_to_frame']})")
        return "\n".join(lines)

    def _block_a(self, with_master=True):
        """작품 내내 거의 바뀌지 않는 앞부분: 설정집 + 전체 구성(1시간 캐시)."""
        text = "## 설정집\n\n" + self.work.bible().strip()
        m = self.work.master()
        if with_master and m:
            text += "\n\n" + self._render_master(m)
        return _block(text, ttl="1h" if with_master and m else None)

    def _render_state(self, s):
        done = {sid for sid, v in s["inner_stories"].items() if v.get("status") == "완결"}
        lines = ["## 현재 기록(연속성)", f"- 작중 시점: {s['night']}번째 밤",
                 f"- 바깥 이야기 현황: {s['frame_status'] or '연재 시작 전'}", "", "### 인물"]
        chars = [c for c in s["characters"] if not any(c["name"].startswith(f"[{sid}]") for sid in done)]
        lines += [f"- {c['name']} [{c['status']}] {c['location']} — {c['note']} (최근 {c['last_seen']}화)"
                  for c in chars] or ["- 아직 기록 없음(설정집 참조)"]
        open_t = [t for t in s["threads"] if t["status"] == "open"]
        lines += ["", "### 미회수 떡밥"]
        lines += [f"- {t['id']} ({t['planted']}화): {t['desc']} → 회수 구상: {t['payoff_hint']}" for t in open_t] or ["- 없음"]
        lines += ["", "### 안쪽 이야기 진행"]
        lines += [f"- {sid}: {v['status']} (최근 {v['last']}화) {v.get('note', '')}".rstrip()
                  for sid, v in sorted(s["inner_stories"].items())] or ["- 아직 없음"]
        lines += ["", "### 확정 사실"]
        lines += [f"- ({f['no']}화) {f['text']}" for f in s["facts"]] or ["- 아직 없음"]
        return "\n".join(lines)

    def _render_summaries(self, sums):
        if not sums:
            return "## 지난 회차 요약\n- 아직 없음(첫 회)"
        k = self.cfg["context"]["recent_summaries"]
        old, recent = sums[:-k] if len(sums) > k else [], sums[-k:]
        lines = ["## 지난 회차 요약"]
        lines += [f"- {x['no']}화 「{x['title']}」: {x['one_line']}" for x in old]
        for x in recent:
            lines += [f"### {x['no']}화 「{x['title']}」", x["summary"], f"(끝 장면: {x['cliffhanger']})"]
        return "\n".join(lines)

    def _render_part(self, pno, plan):
        part = self.work.master()["parts"][pno - 1]
        lines = [f"## 이번 부 계획 — 제{pno}부 「{part['title']}」"]
        for e in plan["episodes"]:
            tag = e["type"] + (f"/{e['story_id']}" if e["story_id"] else "")
            lines.append(f"- {e['no']}화 [{tag}] 「{e['title']}」: " + " / ".join(e["beats"]) + f" ⟶ 끝: {e['cliffhanger']}")
        return "\n".join(lines)

    def _block_b(self, no):
        """회차마다 바뀌는 자료: 요약 + 기록 + 이번 부 계획 + 직전 원문(5분 캐시, 같은 회의 점검·기록이 재사용)."""
        pno, _, _ = self.part_of(no)
        parts = [self._render_summaries(self.work.summaries()), self._render_state(self.work.state()),
                 self._render_part(pno, self.work.part(pno))]
        k = self.cfg["context"]["recent_full"]
        recent = [n for n in range(max(1, no - k), no)]
        if recent:
            parts.append("## 직전 회차 원문")
            for n in recent:
                title = self.work.episode_meta(n).get("title", "")
                parts.append(f"### {n}화 「{title}」\n\n{self.work.episode_text(n).strip()}")
        return _block("\n\n".join(parts), ttl="5m")

    # ------------------------------------------------------------------ 계획
    def _part_ranges(self, m):
        out, s = [], 1
        for p in m["parts"]:
            out.append((s, s + p["episodes"] - 1))
            s += p["episodes"]
        return out

    def part_of(self, no):
        m = self.work.master()
        for p, (s, e) in zip(m["parts"], self._part_ranges(m)):
            if s <= no <= e:
                return p["no"], s, e
        raise EngineError(f"{no}화는 전체 구성 범위 밖입니다(전체 {self._part_ranges(m)[-1][1]}화).")

    def plan_master(self, force=False):
        if self.work.master() and not force:
            return self.work.master()
        c = self.cfg
        self.log("전체 연재 구성을 설계합니다…")
        task = prompts.MASTER_TASK.format(target=c["target_episodes"], arc_min=c["arc_size"]["min"],
                                          arc_max=c["arc_size"]["max"])
        res = self._call("master", [self._block_a(with_master=False)], task, effort=c["effort"]["plan"],
                         schema=schemas.MASTER_PLAN,
                         meta={"target_episodes": c["target_episodes"], "arc_min": c["arc_size"]["min"],
                               "arc_max": c["arc_size"]["max"]})
        m = self._normalize_master(res.data)
        self.work.save_master(m)
        self.log(f"  {len(m['parts'])}부 · {sum(p['episodes'] for p in m['parts'])}화로 구성했습니다.")
        return m

    def _normalize_master(self, m):
        m = copy.deepcopy(m)
        if not m["parts"]:
            raise EngineError("전체 구성에 부가 없습니다.")
        seen = set()
        for i, p in enumerate(m["parts"], 1):
            p["no"] = i
            p["episodes"] = max(1, int(p["episodes"]))
            for st in p["inner_stories"]:
                if st["id"] in seen or not re.fullmatch(r"S\d{2,}", st["id"]):
                    st["id"] = f"S{len(seen) + 1:02d}"
                    while st["id"] in seen:
                        st["id"] = f"S{int(st['id'][1:]) + 1:02d}"
                seen.add(st["id"])
        diff = self.cfg["target_episodes"] - sum(p["episodes"] for p in m["parts"])
        if diff:
            self.log(f"  (회차 수 합계를 목표에 맞추려고 마지막 부를 {diff:+d}화 조정했습니다)")
            m["parts"][-1]["episodes"] = max(1, m["parts"][-1]["episodes"] + diff)
        return m

    def plan_part(self, pno, force=False):
        if self.work.part(pno) and not force:
            return self.work.part(pno)
        m = self.work.master()
        part = m["parts"][pno - 1]
        _, start, end = self.part_of(sum(p["episodes"] for p in m["parts"][:pno - 1]) + 1)
        count = end - start + 1
        mix = self.cfg["episode_mix"]
        stories = "; ".join(f"{s['id']} 「{s['title']}」({s['genre']}, {s['episodes']}화): {s['premise']} / 연결: "
                            f"{s['link_to_frame']}" for s in part["inner_stories"]) or "없음(바깥 이야기만)"
        task = prompts.PART_TASK.format(part=pno, title=part["title"], start=start, end=end, count=count,
                                        frame_arc=part["frame_arc"], turning_point=part["turning_point"],
                                        stories=stories, mix_frame=mix["frame"], mix_inner=mix["inner"],
                                        mix_mixed=mix["mixed"])
        blocks = [self._block_a(), _block(self._render_summaries(self.work.summaries()) + "\n\n" +
                                          self._render_state(self.work.state()))]
        self.log(f"제{pno}부 「{part['title']}」 회차 계획({start}~{end}화)을 세웁니다…")
        meta = {"part": pno, "start": start, "end": end, "inner_stories": part["inner_stories"]}
        for attempt in range(2):
            res = self._call("part", blocks, task, effort=self.cfg["effort"]["plan"], schema=schemas.PART_PLAN,
                             meta=meta)
            eps = res.data["episodes"]
            if len(eps) >= count:
                break
            self.log(f"  회차가 {len(eps)}개뿐이라 다시 요청합니다…")
        else:
            raise EngineError(f"제{pno}부 계획이 {count}화를 채우지 못했습니다. 다시 실행해 보세요.")
        valid = {s["id"] for s in part["inner_stories"]}
        eps = eps[:count]
        for i, e in enumerate(eps):
            e["no"] = start + i
            if e["type"] == "frame":
                e["story_id"] = ""
            elif e["story_id"] not in valid:
                self.log(f"  주의: {e['no']}화의 안쪽 이야기 id '{e['story_id']}' 가 이 부의 구성에 없습니다.")
        plan = {"part": pno, "episodes": eps}
        self.work.save_part(pno, plan)
        return plan

    def episode_plan(self, no):
        pno, start, _ = self.part_of(no)
        plan = self.work.part(pno) or self.plan_part(pno)
        return plan["episodes"][no - start]

    # ------------------------------------------------------------------ 회차
    def _len_cfg(self):
        lc = self.cfg["episode_chars"]
        return lc, ("공백 포함" if lc.get("count_spaces", True) else "공백 제외")

    def _write_draft(self, no, ep, blocks):
        lc, label = self._len_cfg()
        story_line = ""
        if ep["story_id"]:
            st = next((s for p in self.work.master()["parts"] for s in p["inner_stories"] if s["id"] == ep["story_id"]),
                      None)
            if st:
                story_line = f"- 안쪽 이야기: {st['id']} 「{st['title']}」 [{st['genre']} / {st['era']}]\n"
        task = prompts.EPISODE_TASK.format(
            no=no, title=ep["title"], type_desc=prompts.TYPE_DESC[ep["type"]], story_line=story_line,
            hook_open=ep["hook_open"], beats=_bullets(ep["beats"]), cliffhanger=ep["cliffhanger"],
            plant=", ".join(ep["plant"]) or "없음", payoff=", ".join(ep["payoff"]) or "없음",
            min_chars=lc["min"], max_chars=lc["max"], target_chars=(lc["min"] + lc["max"]) // 2, count_label=label,
            opening=prompts.OPENING_FIRST if no == 1 else prompts.OPENING_NEXT)
        self.log(f"{no}화 「{ep['title']}」 집필 중…")
        res = self._call("episode", blocks, task, effort=self.cfg["effort"]["write"], max_tokens=64000,
                         episode=no, on_text=self._progress(), meta={"no": no, "min_chars": lc["min"],
                                                                      "max_chars": lc["max"]})
        if self.progress and not self.show_text:
            print()
        return clean_episode(res.text)

    def _progress(self):
        buf = {"n": 0, "shown": 0}

        def on_text(chunk):
            if not self.progress:
                return
            if self.show_text:
                print(chunk, end="", flush=True)
                return
            buf["n"] += len(chunk)
            if buf["n"] - buf["shown"] >= 500:
                buf["shown"] = buf["n"]
                print(f"\r  …{buf['n']:,}자", end="", flush=True)
        return on_text

    def _check(self, no, text, blocks, code_issues):
        findings = "\n".join(f"- [{i['severity']}] {i['problem']}" for i in code_issues) or "- 없음"
        task = prompts.CHECK_TASK.format(no=no, code_findings=findings, draft=text)
        self.log(f"  {no}화 점검 중…")
        res = self._call("check", blocks, task, effort=self.cfg["effort"]["check"], schema=schemas.CHECK,
                         max_tokens=16000, episode=no, meta={"no": no})
        return res.data

    def _revise(self, no, text, blocks, issues, note=""):
        lc, label = self._len_cfg()
        listed = "\n".join(f"- [{i['severity']}/{i['type']}] {i['problem']}" + (f" (해당: {i['where']})" if i.get("where") else "")
                           + (f" → {i['fix']}" if i.get("fix") else "") for i in issues) or "- (작가 메모 참고)"
        task = prompts.REVISE_TASK.format(no=no, min_chars=lc["min"], max_chars=lc["max"], count_label=label,
                                          current_chars=count_chars(text, lc.get("count_spaces", True)),
                                          note=(f"- 작가 메모: {note}\n" if note else ""), issues=listed, draft=text)
        self.log(f"  {no}화 고쳐 쓰는 중…")
        res = self._call("revise", blocks, task, effort=self.cfg["effort"]["write"], max_tokens=64000, episode=no,
                         on_text=self._progress(), meta={"no": no, "draft": text})
        if self.progress and not self.show_text:
            print()
        return clean_episode(res.text)

    def _extract(self, no, ep, text, blocks, state):
        task = prompts.EXTRACT_TASK.format(no=no, night=state["night"], text=text)
        self.log(f"  {no}화 기록 정리 중…")
        open_ids = [t["id"] for t in state["threads"] if t["status"] == "open"]
        res = self._call("extract", blocks, task, effort=self.cfg["effort"]["extract"], schema=schemas.EXTRACT,
                         max_tokens=16000, episode=no, meta={"no": no, "story_id": ep["story_id"],
                                                             "open_threads": open_ids})
        return res.data

    @staticmethod
    def apply_extract(state, no, data):
        s = copy.deepcopy(state)
        s["night"] = data["night"] if data["night"] >= s["night"] else s["night"]
        s["frame_status"] = data["frame_status"]
        by_name = {c["name"]: c for c in s["characters"]}
        for u in data["character_updates"]:
            c = by_name.get(u["name"])
            if c is None:
                c = by_name[u["name"]] = {"name": u["name"]}
                s["characters"].append(c)
            c.update({"status": u["status"], "location": u["location"], "note": u["note"] or c.get("note", ""),
                      "last_seen": no})
        s["facts"] += [{"no": no, "text": f} for f in data["new_facts"] if f.strip()]
        for t in data["threads_planted"]:
            s["thread_seq"] += 1
            s["threads"].append({"id": f"T{s['thread_seq']:03d}", "desc": t["desc"], "payoff_hint": t["payoff_hint"],
                                 "planted": no, "status": "open"})
        by_id = {t["id"]: t for t in s["threads"]}
        for r in data["threads_resolved"]:
            t = by_id.get(r["id"].strip())
            if t and t["status"] == "open":
                t.update({"status": "resolved", "resolved_in": no, "how": r["how"]})
        st = data["inner_story"]
        if st["story_id"] and st["status"] != "없음":
            prev = s["inner_stories"].get(st["story_id"], {})
            s["inner_stories"][st["story_id"]] = {"status": st["status"], "first": prev.get("first", no), "last": no,
                                                  "note": st["note"]}
        return s

    def write_next(self):
        target = self.cfg["target_episodes"]
        no = self.work.written() + 1
        if no > target:
            raise EngineError(f"목표 {target}화를 모두 썼습니다. 더 쓰려면 work.json 의 target_episodes 와 전체 구성을 늘리세요.")
        self.plan_master()
        ep = self.episode_plan(no)
        state = self.work.state()
        if no == 1 and not self.work.p("memory", "snapshots", "0000.json").exists():
            self.work.snapshot(0, state)
        blocks = [self._block_a(), self._block_b(no)]

        text, stage = self.work.draft(no)
        if text is None:
            text = self._write_draft(no, ep, blocks)
            stage = {"revisions": 0}
            self.work.save_draft(no, text, stage)
        else:
            self.log(f"{no}화 작업 중이던 초안에서 이어 갑니다.")

        if "check" not in stage:
            code = checks.run_all(text, self.cfg, state)
            stage["check"] = self._check(no, text, blocks, code)
            stage["code_issues"] = code
            self.work.save_draft(no, text, stage)

        while stage["revisions"] < self.cfg["auto_revise"]:
            todo = [i for i in stage["code_issues"] + stage["check"]["issues"] if i["severity"] == "critical"]
            if stage.get("note"):
                todo = todo or [{"severity": "critical", "type": "other", "problem": "작가 요청에 따른 수정", "where": "",
                                 "fix": ""}]
            if not todo:
                break
            text = self._revise(no, text, blocks, todo, note=stage.get("note", ""))
            stage["revisions"] += 1
            stage.setdefault("revised_for", []).extend(todo)
            stage["code_issues"] = checks.run_all(text, self.cfg, state)
            stage["check"] = {"verdict": "revised", "issues": [i for i in stage["check"]["issues"]
                                                                if i["severity"] != "critical"]}
            stage.pop("note", None)
            self.work.save_draft(no, text, stage)

        data = self._extract(no, ep, text, blocks, state)
        new_state = self.apply_extract(state, no, data)
        lc, _ = self._len_cfg()
        remaining = [i for i in stage["code_issues"] + stage["check"]["issues"]]
        meta = {"no": no, "title": ep["title"], "type": ep["type"], "story_id": ep["story_id"],
                "chars_with_spaces": count_chars(text, True), "chars_without_spaces": count_chars(text, False),
                "revisions": stage["revisions"], "revised_for": stage.get("revised_for", []),
                "open_issues": remaining, "needs_review": any(i["severity"] == "critical" for i in remaining),
                "summary": data["summary"], "prompt_version": prompts.PROMPT_VERSION}
        sums = [x for x in self.work.summaries() if x["no"] < no]
        sums.append({"no": no, "title": ep["title"], "one_line": data["one_line"], "summary": data["summary"],
                     "cliffhanger": data["cliffhanger"]})
        self.work.save_summaries(sums)
        self.work.save_state(new_state)
        self.work.snapshot(no, new_state)
        self.work.save_episode(no, text, meta)
        self.work.clear_draft(no)
        n = meta["chars_with_spaces"] if lc.get("count_spaces", True) else meta["chars_without_spaces"]
        flag = "  ⚠ 검토 필요" if meta["needs_review"] else ""
        self.log(f"✓ {no}화 완성 — {n:,}자, 고쳐 쓰기 {stage['revisions']}회{flag}")
        return meta

    def write(self, count=1, max_usd=None):
        done = []
        for _ in range(count):
            if self.work.written() >= self.cfg["target_episodes"]:
                self.log("목표 회차를 모두 썼습니다.")
                break
            done.append(self.write_next())
            if max_usd is not None and self.run_usd >= max_usd:
                self.log(f"이번 실행 비용이 한도(${max_usd:.2f})에 닿아 멈춥니다. (사용: ${self.run_usd:.2f})")
                break
        return done

    def revise_latest(self, note):
        no = self.work.written()
        if no == 0:
            raise EngineError("고칠 회차가 없습니다.")
        text = self.work.episode_text(no)
        prev = self.work.load_snapshot(no - 1)
        self.work.save_state(prev)
        self.work.save_summaries([x for x in self.work.summaries() if x["no"] < no])
        self.work.delete_episode(no)
        self.work.save_draft(no, text, {"revisions": 0, "note": note, "check": {"verdict": "pass", "issues": []},
                                        "code_issues": []})
        old = self.cfg["auto_revise"]
        self.cfg["auto_revise"] = max(old, 1)
        try:
            return self.write_next()
        finally:
            self.cfg["auto_revise"] = old

    def rollback(self, to):
        last = self.work.written()
        if not 0 <= to < last:
            raise EngineError(f"0~{last - 1} 사이 회차로만 되돌릴 수 있습니다.")
        state = self.work.load_snapshot(to)
        for n in range(last + 1, to, -1):
            self.work.delete_episode(n)
        self.work.save_state(state)
        self.work.save_summaries([x for x in self.work.summaries() if x["no"] <= to])
        self.log(f"{to + 1}~{last}화를 지우고 {to}화 직후 기록으로 되돌렸습니다.")
