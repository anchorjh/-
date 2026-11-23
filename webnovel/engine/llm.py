"""Claude 호출 계층. 실제 호출(ClaudeLLM)과 API 키 없이 구조를 시험하는 연습 모드(MockLLM)."""
import json
from dataclasses import dataclass, field
from typing import Callable, Optional


class LLMError(Exception):
    pass


class LLMRefusal(LLMError):
    pass


class LLMTruncated(LLMError):
    pass


@dataclass
class Call:
    kind: str                       # master | part | episode | check | revise | extract
    system: str
    blocks: list                    # user 메시지의 content 블록들
    effort: str = "medium"
    max_tokens: int = 32000
    schema: Optional[dict] = None   # 있으면 JSON 구조화 출력
    meta: dict = field(default_factory=dict)   # 기록·연습 모드용 부가 정보
    on_text: Optional[Callable[[str], None]] = None


@dataclass
class Result:
    text: str
    data: Optional[dict]
    usage: dict
    model: str


def usage_cost(usage: dict, pricing: dict) -> float:
    """토큰 사용량을 달러로 환산(가격표는 work.json 에서 바꿀 수 있는 추정치)."""
    m = 1_000_000
    inp = pricing["input"]
    return (usage.get("input_tokens", 0) * inp
            + usage.get("output_tokens", 0) * pricing["output"]
            + usage.get("cache_read_input_tokens", 0) * pricing["cache_read"]
            + usage.get("cache_write_5m_tokens", 0) * inp * 1.25
            + usage.get("cache_write_1h_tokens", 0) * inp * 2.0) / m


class ClaudeLLM:
    FALLBACK_BETA = "server-side-fallback-2026-07-01"

    def __init__(self, model="claude-opus-5-5", fallbacks=True, client=None):
        import anthropic  # 연습 모드에서는 설치하지 않아도 되도록 여기서 불러온다
        self.anthropic = anthropic
        self.client = client or anthropic.Anthropic(max_retries=4, timeout=1200.0)
        self.model = model
        self.fallbacks = fallbacks

    def run(self, call: Call) -> Result:
        output_config = {"effort": call.effort}
        if call.schema:
            output_config["format"] = {"type": "json_schema", "schema": call.schema}
        params = dict(
            model=self.model,
            max_tokens=call.max_tokens,
            system=call.system,
            messages=[{"role": "user", "content": call.blocks}],
            output_config=output_config,
        )
        if self.fallbacks:
            # 안전 분류기가 거절하면 서버가 권장 모델로 같은 요청을 다시 실행한다.
            params["betas"] = [self.FALLBACK_BETA]
            params["fallbacks"] = "default"
        a = self.anthropic
        try:
            with self.client.beta.messages.stream(**params) as stream:
                for chunk in stream.text_stream:
                    if call.on_text:
                        call.on_text(chunk)
                msg = stream.get_final_message()
        except a.AuthenticationError as e:
            raise LLMError("API 키가 올바르지 않습니다. ANTHROPIC_API_KEY 를 확인하세요.") from e
        except a.PermissionDeniedError as e:
            raise LLMError(f"이 API 키로는 {self.model} 을(를) 쓸 수 없습니다: {e.message}") from e
        except a.BadRequestError as e:
            raise LLMError(f"요청 오류: {e.message}") from e
        except a.RateLimitError as e:
            raise LLMError("사용량 한도에 걸렸습니다. 잠시 뒤 다시 실행하면 이어서 진행합니다.") from e
        except a.APIStatusError as e:
            raise LLMError(f"API 오류({e.status_code}): {e.message}. 다시 실행하면 이어서 진행합니다.") from e
        except a.APIConnectionError as e:
            raise LLMError("네트워크 오류입니다. 다시 실행하면 이어서 진행합니다.") from e

        if msg.stop_reason == "refusal":
            cat = getattr(msg.stop_details, "category", None) if msg.stop_details else None
            raise LLMRefusal(f"모델이 이 요청을 거절했습니다(분류: {cat}). 설정집이나 계획의 해당 대목을 확인하세요.")
        if msg.stop_reason == "max_tokens":
            raise LLMTruncated("출력이 최대 길이에서 잘렸습니다.")

        text = "".join(b.text for b in msg.content if b.type == "text")
        data = None
        if call.schema:
            try:
                data = json.loads(text)
            except json.JSONDecodeError as e:
                raise LLMError(f"JSON 해석 실패: {e}") from e
        return Result(text=text, data=data, usage=self._usage(msg.usage), model=msg.model)

    @staticmethod
    def _usage(u) -> dict:
        cc = getattr(u, "cache_creation", None)
        if cc:
            w5 = cc.ephemeral_5m_input_tokens or 0
            w1 = cc.ephemeral_1h_input_tokens or 0
        else:
            w5, w1 = u.cache_creation_input_tokens or 0, 0
        return {
            "input_tokens": u.input_tokens or 0,
            "output_tokens": u.output_tokens or 0,
            "cache_read_input_tokens": u.cache_read_input_tokens or 0,
            "cache_write_5m_tokens": w5,
            "cache_write_1h_tokens": w1,
        }


class MockLLM:
    """API 키 없이 파이프라인 전체를 돌려 보는 가짜 모델. 문학적 품질은 시험하지 못한다.

    script 로 특정 회차의 점검 결과를 바꿀 수 있다: {"check": {3: "revise"}}
    """

    model = "mock"

    def __init__(self, script=None):
        self.script = script or {}
        self.calls = []

    def run(self, call: Call) -> Result:
        self.calls.append(call)
        fn = getattr(self, "_" + call.kind)
        out = fn(call.meta)
        if isinstance(out, dict):
            text, data = json.dumps(out, ensure_ascii=False), out
        else:
            text, data = out, None
            if call.on_text:
                call.on_text(text)
        prompt_len = sum(len(b.get("text", "")) for b in call.blocks) + len(call.system)
        usage = {"input_tokens": prompt_len // 2, "output_tokens": len(text) // 2,
                 "cache_read_input_tokens": 0, "cache_write_5m_tokens": 0, "cache_write_1h_tokens": 0}
        return Result(text=text, data=data, usage=usage, model=self.model)

    # --- 종류별 가짜 응답 ---
    def _master(self, m):
        total, lo, hi = m["target_episodes"], m["arc_min"], m["arc_max"]
        size = (lo + hi) // 2
        parts, left, no, sid = [], total, 1, 1
        while left > 0:
            n = left if left <= hi else (left - lo if left - size < lo else size)
            stories = []
            for g in ("무협", "역사"):
                stories.append({"id": f"S{sid:02d}", "title": f"연습 이야기 {sid}", "genre": g, "era": "연습 시대",
                                "episodes": max(3, n // 3), "premise": "연습용 줄거리", "link_to_frame": "연습용 연결"})
                sid += 1
            parts.append({"no": no, "title": f"제{no}부", "episodes": n, "frame_arc": "연습용 바깥 전개",
                          "turning_point": "연습용 전환점", "inner_stories": stories})
            left -= n
            no += 1
        return {"logline": "연습용 한 줄 소개", "ending": "연습용 결말", "parts": parts}

    def _part(self, m):
        eps, ids = [], [s["id"] for s in m["inner_stories"]] or [""]
        for i, no in enumerate(range(m["start"], m["end"] + 1)):
            t = "frame" if i % 5 == 0 else ("mixed" if i % 5 == 4 else "inner")
            eps.append({"no": no, "type": t, "story_id": "" if t == "frame" else ids[(i // 4) % len(ids)],
                        "title": f"연습 회차 {no}", "beats": ["사건 하나", "사건 둘", "사건 셋"],
                        "hook_open": "첫 장면 긴장", "cliffhanger": "끝 장면 절단",
                        "plant": [f"{no}화 떡밥"], "payoff": []})
        return {"part": m["part"], "episodes": eps}

    def _episode(self, m):
        target = (m["min_chars"] + m["max_chars"]) // 2
        no = m["no"]
        verbs = ["걸음을 멈추었다", "등잔을 끌어당겼다", "붓을 내려놓았다", "문을 밀었다", "칼자루를 쥐었다",
                 "소매를 걷었다", "고개를 들었다", "숨을 골랐다", "창호지 너머를 보았다", "부채를 접었다"]
        who = ["담은", "왕은", "상선은", "설아는", "차무겸은", "늙은 객주는", "소년 검객은"]
        paras, i = [], 0
        while sum(len(p) for p in paras) < target:
            s = [f"{no}화의 {i + 1}번째 장면에서 {who[(i + k) % len(who)]} {verbs[(i * 3 + k) % len(verbs)]}." for k in range(3)]
            s.append(f"\"{i + 1}번째 밤의 이야기는 아직 끝나지 않았습니다.\"")
            paras.append(" ".join(s))
            i += 1
        return "\n\n".join(paras) + "\n"

    def _check(self, m):
        verdict = self.script.get("check", {}).get(m["no"], "pass")
        issues = [] if verdict == "pass" else [{"severity": "critical", "type": "continuity", "where": "연습",
                                                "problem": "연습용 설정 충돌", "fix": "연습용 수정"}]
        return {"verdict": verdict, "issues": issues}

    def _revise(self, m):
        return m["draft"].rstrip("\n") + "\n\n(연습 모드에서 고친 문단.)\n"

    def _extract(self, m):
        no = m["no"]
        resolved = [{"id": m["open_threads"][0], "how": "연습 회수"}] if no % 3 == 0 and m["open_threads"] else []
        return {
            "one_line": f"{no}화 한 줄 요약", "summary": f"{no}화 줄거리 요약입니다.", "night": no,
            "frame_status": f"{no}번째 밤, 왕은 아직 이야기를 원한다",
            "character_updates": [{"name": "담", "status": "생존", "location": "침전", "note": f"{no}화 기록"}],
            "new_facts": [f"{no}화에서 확정된 사실"],
            "threads_planted": [{"desc": f"{no}화 떡밥", "payoff_hint": "나중에"}],
            "threads_resolved": resolved,
            "inner_story": {"story_id": m.get("story_id", ""), "status": "진행" if m.get("story_id") else "없음", "note": ""},
            "cliffhanger": "연습용 절단",
        }
