"""구조화 출력(JSON) 스키마. 모든 객체는 additionalProperties: false, 모든 속성 required."""


def obj(props, **extra):
    return {"type": "object", "properties": props, "required": list(props), "additionalProperties": False, **extra}


S = {"type": "string"}
I = {"type": "integer"}


def arr(items):
    return {"type": "array", "items": items}


INNER_STORY = obj({
    "id": S,                      # S01, S02 ...
    "title": S,
    "genre": {"type": "string", "enum": ["무협", "역사", "기타"]},
    "era": S,                     # 시대·장소
    "episodes": I,                # 이 이야기에 쓸 회차 수
    "premise": S,                 # 줄거리 씨앗
    "link_to_frame": S,           # 바깥 이야기와의 연결 고리(단서·거울·반전)
})

MASTER_PLAN = obj({
    "logline": S,
    "ending": S,
    "parts": arr(obj({
        "no": I,
        "title": S,
        "episodes": I,
        "frame_arc": S,           # 이 부에서 바깥 이야기가 어디서 어디로 가는지
        "turning_point": S,       # 부 끝의 전환점
        "inner_stories": arr(INNER_STORY),
    })),
})

EPISODE_PLAN = obj({
    "no": I,
    "type": {"type": "string", "enum": ["frame", "inner", "mixed"]},
    "story_id": S,                # 안쪽 이야기 id, 바깥 회차면 ""
    "title": S,
    "beats": arr(S),              # 이 회의 핵심 사건 3~6개
    "hook_open": S,               # 첫 장면의 긴장
    "cliffhanger": S,             # 회차 끝 절단
    "plant": arr(S),              # 새로 심을 떡밥
    "payoff": arr(S),             # 이번에 회수할 떡밥(가능하면 T번호 포함)
})

PART_PLAN = obj({
    "part": I,
    "episodes": arr(EPISODE_PLAN),
})

EXTRACT = obj({
    "one_line": S,
    "summary": S,
    "night": I,                   # 작중 몇 번째 밤인지(모르면 직전 값)
    "frame_status": S,            # 바깥 이야기의 현재 상황과 긴장
    "character_updates": arr(obj({"name": S, "status": S, "location": S, "note": S})),
    "new_facts": arr(S),          # 앞으로 지켜야 할 확정 사실
    "threads_planted": arr(obj({"desc": S, "payoff_hint": S})),
    "threads_resolved": arr(obj({"id": S, "how": S})),
    "inner_story": obj({"story_id": S, "status": {"type": "string", "enum": ["진행", "완결", "없음"]}, "note": S}),
    "cliffhanger": S,
})

CHECK = obj({
    "verdict": {"type": "string", "enum": ["pass", "revise"]},
    "issues": arr(obj({
        "severity": {"type": "string", "enum": ["critical", "minor"]},
        "type": {"type": "string", "enum": ["continuity", "plan", "maturity", "history", "hook", "style", "other"]},
        "where": S,
        "problem": S,
        "fix": S,
    })),
})
