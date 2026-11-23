"""실제 SDK 로 요청을 만들되, 네트워크 대신 가짜 응답을 돌려주는 테스트.
요청 형식(대체 모델 설정, 구조화 출력, 캐시 표시)과 응답 처리(거절·잘림·사용량)를 확인한다."""
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

try:
    import anthropic
    import httpx2
except ImportError:  # SDK 가 없으면 건너뛴다
    anthropic = None

from engine.llm import Call, ClaudeLLM, LLMRefusal, LLMTruncated, usage_cost  # noqa: E402


def sse(text, stop_reason="end_turn", stop_details=None):
    events = [
        ("message_start", {"type": "message_start", "message": {
            "id": "msg_1", "type": "message", "role": "assistant", "model": "claude-opus-5-5", "content": [],
            "stop_reason": None, "stop_sequence": None,
            "usage": {"input_tokens": 100, "output_tokens": 1, "cache_read_input_tokens": 4000,
                      "cache_creation_input_tokens": 300,
                      "cache_creation": {"ephemeral_5m_input_tokens": 200, "ephemeral_1h_input_tokens": 100}}}}),
        ("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}),
    ]
    for i in range(0, len(text), 7):
        events.append(("content_block_delta", {"type": "content_block_delta", "index": 0,
                                                "delta": {"type": "text_delta", "text": text[i:i + 7]}}))
    delta = {"stop_reason": stop_reason, "stop_sequence": None}
    if stop_details:
        delta["stop_details"] = stop_details
    events += [("content_block_stop", {"type": "content_block_stop", "index": 0}),
               ("message_delta", {"type": "message_delta", "delta": delta, "usage": {"output_tokens": 50}}),
               ("message_stop", {"type": "message_stop"})]
    return "".join(f"event: {e}\ndata: {json.dumps(d, ensure_ascii=False)}\n\n" for e, d in events)


@unittest.skipIf(anthropic is None, "anthropic SDK 미설치")
class ClaudeLLMTests(unittest.TestCase):
    def make(self, body):
        self.requests = []

        def handler(request):
            self.requests.append(request)
            return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=body.encode("utf-8"))

        client = anthropic.Anthropic(api_key="test-key", max_retries=0,
                                     http_client=anthropic.DefaultHttpxClient(transport=httpx2.MockTransport(handler)))
        return ClaudeLLM(model="claude-opus-5-5", fallbacks=True, client=client)

    def call(self, **kw):
        blocks = [{"type": "text", "text": "설정집", "cache_control": {"type": "ephemeral", "ttl": "1h"}},
                  {"type": "text", "text": "기록", "cache_control": {"type": "ephemeral", "ttl": "5m"}},
                  {"type": "text", "text": "할 일"}]
        return Call(kind="episode", system="시스템", blocks=blocks, effort="high", max_tokens=64000, **kw)

    def test_request_shape_and_text(self):
        llm = self.make(sse("담은 침전 문턱에서 멈추었다."))
        got = []
        res = llm.run(self.call(on_text=got.append))
        self.assertEqual(res.text, "담은 침전 문턱에서 멈추었다.")
        self.assertEqual("".join(got), res.text)
        req = self.requests[0]
        body = json.loads(req.content)
        self.assertEqual(body["model"], "claude-opus-5-5")
        self.assertEqual(body["fallbacks"], "default")
        self.assertIn("server-side-fallback-2026-07-01", req.headers.get("anthropic-beta", ""))
        self.assertEqual(body["output_config"], {"effort": "high"})
        self.assertTrue(body["stream"])
        self.assertEqual(body["messages"][0]["content"][0]["cache_control"]["ttl"], "1h")
        for banned in ("temperature", "top_p", "top_k", "thinking"):
            self.assertNotIn(banned, body)
        self.assertEqual(res.usage, {"input_tokens": 100, "output_tokens": 50, "cache_read_input_tokens": 4000,
                                     "cache_write_5m_tokens": 200, "cache_write_1h_tokens": 100})

    def test_structured_output(self):
        llm = self.make(sse('{"verdict": "pass", "issues": []}'))
        schema = {"type": "object", "properties": {"verdict": {"type": "string"}}, "required": ["verdict"],
                  "additionalProperties": False}
        res = llm.run(self.call(schema=schema))
        self.assertEqual(res.data, {"verdict": "pass", "issues": []})
        body = json.loads(self.requests[0].content)
        self.assertEqual(body["output_config"]["format"], {"type": "json_schema", "schema": schema})

    def test_refusal(self):
        llm = self.make(sse("", stop_reason="refusal", stop_details={"type": "refusal", "category": None}))
        with self.assertRaises(LLMRefusal):
            llm.run(self.call())

    def test_truncated(self):
        llm = self.make(sse("잘린 글", stop_reason="max_tokens"))
        with self.assertRaises(LLMTruncated):
            llm.run(self.call())

    def test_cost(self):
        u = {"input_tokens": 1_000_000, "output_tokens": 1_000_000, "cache_read_input_tokens": 1_000_000,
             "cache_write_5m_tokens": 1_000_000, "cache_write_1h_tokens": 1_000_000}
        self.assertAlmostEqual(usage_cost(u, {"input": 4.0, "output": 20.0, "cache_read": 0.2}),
                               4 + 20 + 0.2 + 5 + 8)


if __name__ == "__main__":
    unittest.main()
