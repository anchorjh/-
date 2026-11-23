"""명령어 진입점. 사용법은 `python novel.py --help`."""
import argparse
import csv
import os
import re
import shutil
import sys
from pathlib import Path

from .llm import ClaudeLLM, LLMError, MockLLM
from .pipeline import Engine, EngineError
from .store import Work

HERE = Path(__file__).resolve().parent.parent
DEFAULT_WORK = HERE / "works" / "jeongisu"


def mock_copy(work_dir: Path) -> Path:
    """연습 모드는 원본 작품을 건드리지 않도록 '<작품>-mock' 사본에서 돈다."""
    if work_dir.name.endswith("-mock"):
        return work_dir
    dst = work_dir.with_name(work_dir.name + "-mock")
    if not dst.exists():
        dst.mkdir(parents=True)
        for f in ("work.json", "bible.md"):
            shutil.copy(work_dir / f, dst / f)
    return dst


def status(engine: Engine) -> str:
    w, c = engine.work, engine.cfg
    n, total = w.written(), c["target_episodes"]
    lines = [f"《{c['title']}》 — {n} / {total}화"]
    m = w.master()
    if not m:
        lines.append("전체 구성: 아직 없음 (write 또는 plan 을 실행하면 먼저 설계합니다)")
    else:
        lines.append(f"전체 구성: {len(m['parts'])}부")
        if n < total:
            pno, s, e = engine.part_of(n + 1)
            lines.append(f"현재: 제{pno}부 「{m['parts'][pno - 1]['title']}」 ({s}~{e}화)"
                         + ("" if w.part(pno) else " — 회차 계획 전"))
            if w.part(pno):
                ep = w.part(pno)["episodes"][n + 1 - s]
                lines.append(f"다음 회: {n + 1}화 [{ep['type']}{'/' + ep['story_id'] if ep['story_id'] else ''}] 「{ep['title']}」")
    st = w.state()
    open_t = sum(1 for t in st["threads"] if t["status"] == "open")
    review = [str(i) for i in range(1, n + 1) if w.episode_meta(i).get("needs_review")]
    lines.append(f"작중: {st['night']}번째 밤 · 미회수 떡밥 {open_t}개 · 검토 필요 회차: {', '.join(review) + '화' if review else '없음'}")
    log = w.usage_log()
    if log:
        total_usd = sum(r["usd"] for r in log)
        per_ep = {}
        for r in log:
            if r.get("episode"):
                per_ep[r["episode"]] = per_ep.get(r["episode"], 0) + r["usd"]
        avg = sum(per_ep.values()) / len(per_ep) if per_ep else 0
        mode = " (연습 모드 — 가짜 수치)" if all(r.get("model") == "mock" for r in log) else ""
        lines.append(f"누적 비용(추정): ${total_usd:.2f} · 회차당 평균 ${avg:.2f}{mode}")
    return "\n".join(lines)


def export(engine: Engine) -> Path:
    w = engine.work
    out = w.p("out")
    if out.exists():
        shutil.rmtree(out)
    (out / "회차").mkdir(parents=True)
    rows, whole = [], []
    for n in range(1, w.written() + 1):
        meta, body = w.episode_meta(n), w.episode_text(n).strip()
        title = meta.get("title", "")
        safe = re.sub(r'[\\/:*?"<>|\s]+', "_", title).strip("_")[:40]
        text = f"제{n}화. {title}\n\n{body}\n"
        (out / "회차" / f"{n:04d}_{safe}.txt").write_text(text, encoding="utf-8")
        whole.append(text)
        rows.append([n, title, meta.get("type", ""), meta.get("chars_with_spaces", ""),
                     meta.get("chars_without_spaces", ""), "예" if meta.get("needs_review") else ""])
    (out / "전체원고.txt").write_text(f"{engine.cfg['title']}\n\n\n" + "\n\n\n".join(whole), encoding="utf-8")
    with (out / "목록.csv").open("w", encoding="utf-8-sig", newline="") as f:
        cw = csv.writer(f)
        cw.writerow(["회차", "제목", "유형", "공백 포함", "공백 제외", "검토 필요"])
        cw.writerows(rows)
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(prog="novel.py", description="액자식 무협·역사 웹소설 연재 엔진")
    ap.add_argument("--work", default=str(DEFAULT_WORK), help="작품 폴더 (기본: works/jeongisu)")
    ap.add_argument("--mock", action="store_true", help="API 키 없이 연습 모드로 실행 (작품 사본 '<작품>-mock' 사용)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status", help="진행 상황과 누적 비용")
    p = sub.add_parser("plan", help="전체 연재 구성 설계")
    p.add_argument("--force", action="store_true", help="이미 있어도 다시 설계")
    p = sub.add_parser("plan-part", help="부 단위 회차 계획")
    p.add_argument("part", type=int)
    p.add_argument("--force", action="store_true")
    p = sub.add_parser("write", help="다음 회차 집필(계획이 없으면 먼저 세움)")
    p.add_argument("-n", "--count", type=int, default=1, help="이어서 쓸 회차 수")
    p.add_argument("--max-usd", type=float, default=None, help="이번 실행의 비용 한도(달러, 추정)")
    p.add_argument("--show", action="store_true", help="쓰는 글을 화면에 그대로 보여 주기")
    p = sub.add_parser("revise", help="마지막 회차를 메모대로 고쳐 쓰기")
    p.add_argument("--note", required=True)
    p = sub.add_parser("rollback", help="N화 직후로 되돌리기(N+1화부터 삭제)")
    p.add_argument("to", type=int)
    p.add_argument("--yes", action="store_true")
    sub.add_parser("export", help="연재용 텍스트 파일 만들기(out/)")
    a = ap.parse_args(argv)

    work_dir = Path(a.work).resolve()
    mock = a.mock or os.environ.get("WEBNOVEL_MOCK") == "1"
    if mock:
        work_dir = mock_copy(work_dir)
        print(f"[연습 모드] 가짜 모델로 실행합니다. 작업 폴더: {work_dir}")
    work = Work(work_dir)
    if mock:
        llm = MockLLM()
    elif a.cmd in ("status", "export", "rollback"):
        llm = None
    else:
        if not (os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN")):
            print("ANTHROPIC_API_KEY 가 설정되어 있지 않습니다. README 의 'API 키' 항목을 보거나 --mock 으로 연습해 보세요.")
            return 2
        llm = ClaudeLLM(model=work.config["model"], fallbacks=work.config["fallbacks"])
    eng = Engine(work, llm, show_text=getattr(a, "show", False))

    try:
        if a.cmd == "status":
            print(status(eng))
        elif a.cmd == "plan":
            eng.plan_master(force=a.force)
            print(status(eng))
        elif a.cmd == "plan-part":
            eng.plan_master()
            eng.plan_part(a.part, force=a.force)
            print(f"plan/part_{a.part:02d}.json 에 저장했습니다.")
        elif a.cmd == "write":
            eng.write(a.count, max_usd=a.max_usd)
            print()
            print(status(eng))
        elif a.cmd == "revise":
            eng.revise_latest(a.note)
        elif a.cmd == "rollback":
            if not a.yes and input(f"{a.to + 1}화부터 지웁니다. 계속할까요? [y/N] ").strip().lower() != "y":
                print("취소했습니다.")
                return 1
            eng.rollback(a.to)
        elif a.cmd == "export":
            print(f"{export(eng)} 에 만들었습니다.")
    except (EngineError, LLMError) as e:
        print(f"\n멈춤: {e}")
        if eng.run_usd:
            print(f"(이번 실행 비용 추정: ${eng.run_usd:.2f})")
        return 1
    except KeyboardInterrupt:
        print("\n중단했습니다. 다시 실행하면 작업 중이던 회차부터 이어 갑니다.")
        return 130
    return 0


if __name__ == "__main__":
    sys.exit(main())
