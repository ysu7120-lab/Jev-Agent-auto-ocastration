#!/usr/bin/env python3
"""Measure what one JAO routing call to Jev costs.

Sends the spec's question set with prompts of several lengths, with and
without the `recent` context, in both locales, and records the billable
input tokens Jev reports (`usage.input_tokens`) and the latency. Output
tokens are free on Jev, so cost = input_tokens × price per token.

    python eval/run_cost.py --env-file .env            # writes eval/cost-report.md + .json
    python eval/run_cost.py --env-file .env --repeats 5

Only the standard library is used. The key is read, never printed.
"""
from __future__ import annotations

import argparse
import json
import statistics
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPEC = ROOT / "spec"
sys.path.insert(0, str(ROOT / "eval"))
from run_eval import build_request, load_json, read_key  # noqa: E402  (same helpers as the accuracy runner)

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

# TypeSafe list price (docs.typesafe.ai/models, 2026-11): $0.042 per million input tokens, output free.
PRICE_PER_M_INPUT = 0.042
MAX_REQUEST_CHARS = 12000  # the plugin cuts the request text here (hooks/jev.ts)

KO_SHORT = "회원가입 API에 이메일 인증 기능 추가해줘"
KO_RECENT = [
    "로그인 500 에러 원인 찾아줘",
    "그 수정 테스트도 추가해줘",
    "README 설치 섹션 줄여줘",
    "이번 스프린트 우선순위 정하자",
]
KO_PARA = (
    "현재 회원가입 흐름은 이메일 입력 후 바로 계정이 생성되는 구조다. 여기에 인증 메일을 보내고, 메일의 링크를 24시간 안에 누르면 "
    "계정이 활성화되도록 바꿔 달라. 인증 전 계정은 로그인은 되지만 결제·게시 기능은 막아야 하고, 인증 메일 재발송은 10분에 한 번으로 제한한다. "
    "토큰은 DB에 해시로 저장하고 만료 시 자동 삭제. 기존 사용자는 모두 인증된 것으로 간주한다. 테스트까지 작성해 달라."
)
EN_SHORT = "Add email verification to the signup API"
EN_RECENT = ["Find the cause of the login 500", "Add tests for that fix", "Shorten the README install section", "Let's prioritize this sprint"]


def repeat_to(text: str, chars: int) -> str:
    out = text
    while len(out) < chars:
        out += "\n" + text
    return out[:chars]


def cases(locale: str) -> list[dict]:
    short, recent, para = (KO_SHORT, KO_RECENT, KO_PARA) if locale == "ko" else (EN_SHORT, EN_RECENT, KO_PARA)
    return [
        {"id": "min", "label": "최소 (2자)", "text": "안녕" if locale == "ko" else "hi", "recent": []},
        {"id": "short", "label": f"짧은 요청 ({len(short)}자)", "text": short, "recent": []},
        {"id": "short+recent", "label": f"짧은 요청 + 직전 4개", "text": short, "recent": recent},
        {"id": "para", "label": f"문단 ({len(para)}자)", "text": para, "recent": []},
        {"id": "para+recent", "label": "문단 + 직전 4개", "text": para, "recent": recent},
        {"id": "long", "label": "긴 요청 (1,500자)", "text": repeat_to(para, 1500), "recent": []},
        {"id": "xlong", "label": "매우 긴 요청 (6,000자)", "text": repeat_to(para, 6000), "recent": []},
        {"id": "cap", "label": f"상한 ({MAX_REQUEST_CHARS:,}자, 플러그인 절단 길이)", "text": repeat_to(para, MAX_REQUEST_CHARS), "recent": []},
    ]


def call(base_url: str, key: str, body: bytes, timeout: float = 30.0) -> tuple[dict, int]:
    req = urllib.request.Request(
        f"{base_url.rstrip('/')}/v1/systemone", data=body, method="POST",
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
    )
    t0 = time.time()
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8")), round((time.time() - t0) * 1000)
        except urllib.error.HTTPError as e:
            if e.code in (429, 529) and attempt < 2:
                time.sleep(1.5 * (attempt + 1))
                t0 = time.time()
                continue
            raise
    raise RuntimeError("unreachable")


def usd(tokens: float) -> float:
    return tokens / 1_000_000 * PRICE_PER_M_INPUT


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--env-file")
    p.add_argument("--repeats", type=int, default=3)
    p.add_argument("--model", default="jev-latest")
    p.add_argument("--base-url", default="https://api.typesafe.ai")
    p.add_argument("--out", default=str(ROOT / "eval" / "cost-report.md"))
    p.add_argument("--json", default=str(ROOT / "eval" / "cost-report.json"))
    args = p.parse_args()

    key = read_key(args.env_file)
    if not key:
        print("TYPESAFE_API_KEY not found (environment or --env-file)", file=sys.stderr)
        return 2

    rows = []
    answered_model = ""
    for locale in ("ko", "en"):
        intents = load_json(SPEC / f"intents.{locale}.json")
        for case in cases(locale):
            body = build_request(intents, args.model, case["text"], case["recent"])
            toks, lats = [], []
            for _ in range(args.repeats):
                data, ms = call(args.base_url, key, body)
                answered_model = data.get("model", answered_model)
                toks.append(int((data.get("usage") or {}).get("input_tokens") or 0))
                lats.append(ms)
            row = {
                "locale": locale, "id": case["id"], "label": case["label"], "chars": len(case["text"]),
                "recent": len(case["recent"]), "questions": len(json.loads(body)["questions"]),
                "body_bytes": len(body), "tokens_mean": statistics.mean(toks), "tokens_min": min(toks), "tokens_max": max(toks),
                "ms_mean": statistics.mean(lats), "ms_max": max(lats), "usd": usd(statistics.mean(toks)),
            }
            rows.append(row)
            print(f"{locale} {case['label']:<34} tokens={row['tokens_mean']:>7.0f}  ${row['usd']:.6f}  {row['ms_mean']:>5.0f}ms (max {row['ms_max']})  q={row['questions']}")

    ko = {r["id"]: r for r in rows if r["locale"] == "ko"}
    en = {r["id"]: r for r in rows if r["locale"] == "en"}
    # The question set is the fixed part of every call: what the 2-char prompt costs.
    fixed_ko, fixed_en = ko["min"]["tokens_mean"], en["min"]["tokens_mean"]
    recent_delta = ko["short+recent"]["tokens_mean"] - ko["short"]["tokens_mean"]
    per_1k_chars = (ko["xlong"]["tokens_mean"] - ko["para"]["tokens_mean"]) / ((ko["xlong"]["chars"] - ko["para"]["chars"]) / 1000)
    typical = ko["short+recent"]["tokens_mean"]  # a normal turn: short prompt, continuity on

    def per_day(n: int, calls_per_turn: float = 1.0) -> float:
        return usd(typical) * n * calls_per_turn * 30

    summary = {
        "model": answered_model, "price_per_m_input_usd": PRICE_PER_M_INPUT, "repeats": args.repeats,
        "fixed_tokens_ko": fixed_ko, "fixed_tokens_en": fixed_en, "recent_delta_tokens": recent_delta,
        "tokens_per_1k_chars_ko": per_1k_chars, "typical_tokens": typical, "typical_usd": usd(typical),
        "usd_per_1000_routings": usd(typical) * 1000,
        "monthly_usd": {"30_per_day": per_day(30), "100_per_day": per_day(100), "300_per_day": per_day(300)},
        "monthly_usd_with_subagent_calls": {"30_per_day": per_day(30, 1.5), "100_per_day": per_day(100, 1.5), "300_per_day": per_day(300, 1.5)},
        "cap_usd": ko["cap"]["usd"],
    }

    lines = [
        f"# Jev 라우팅 비용 실측 ({answered_model}, {args.repeats}회 평균)",
        "",
        f"- 단가: 입력 100만 토큰당 ${PRICE_PER_M_INPUT} (출력 무료, docs.typesafe.ai/models)",
        f"- 질문 세트 고정 비용: ko {fixed_ko:,.0f} 토큰 / en {fixed_en:,.0f} 토큰 (2자 프롬프트 기준)",
        f"- 직전 요청 4개(continuity) 추가 비용: +{recent_delta:,.0f} 토큰",
        f"- 프롬프트 1,000자당: 약 {per_1k_chars:,.0f} 토큰 (한국어)",
        f"- **일반적인 턴 1회(짧은 요청 + 직전 4개): {typical:,.0f} 토큰 = ${usd(typical):.6f}** → 1,000회 ${usd(typical) * 1000:.3f}",
        f"- 상한(12,000자) 요청: {ko['cap']['tokens_mean']:,.0f} 토큰 = ${ko['cap']['usd']:.5f}",
        "",
        "| 로케일 | 케이스 | 글자 수 | 질문 수 | 입력 토큰(평균) | 1회 비용 | 지연 평균 | 지연 최대 |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for r in rows:
        lines.append(f"| {r['locale']} | {r['label']} | {r['chars']:,} | {r['questions']} | {r['tokens_mean']:,.0f} | ${r['usd']:.6f} | {r['ms_mean']:.0f} ms | {r['ms_max']} ms |")
    lines += [
        "",
        "## 월 비용 추정 (턴당 1회 호출, 짧은 요청 + 직전 4개 기준)",
        "",
        "| 하루 요청 수 | 월 비용 | 서브에이전트 분류 포함(턴당 1.5회) |",
        "|---|---|---|",
    ]
    for n, k in ((30, "30_per_day"), (100, "100_per_day"), (300, "300_per_day")):
        lines.append(f"| {n} | ${summary['monthly_usd'][k]:.3f} | ${summary['monthly_usd_with_subagent_calls'][k]:.3f} |")
    report = "\n".join(lines) + "\n"
    Path(args.out).write_text(report, encoding="utf-8")
    Path(args.json).write_text(json.dumps({"summary": summary, "rows": rows}, ensure_ascii=False, indent=2), encoding="utf-8")
    print("\n" + "\n".join(lines[:9]))
    print(f"\nreport → {Path(args.out).relative_to(ROOT)} · {Path(args.json).relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
