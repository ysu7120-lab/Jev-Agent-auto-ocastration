#!/usr/bin/env python3
"""Break a Claude Code session's token spend into main loop vs subagents, and
estimate what the subagents' work would have cost had the main model done it.

Reads the session transcript (`<session>.jsonl`) and its `subagents/*.jsonl`
under ~/.claude/projects/<project>/, sums `message.usage` once per API message,
prices them with a list-price table, and compares:

  actual        main-model requests + each subagent at its own model's prices
  counterfactual the subagent's tokens at the MAIN model's prices, plus the
                 "carry": the context the subagent accumulated would have
                 stayed in the main conversation and been re-read (as cache
                 reads) on every later main request

    python tools/session_cost.py                      # latest session of this project
    python tools/session_cost.py --session e7cd       # by id prefix
    python tools/session_cost.py --compare-session 2879   # also show another session's first-turn context size

Prices are API list prices (USD per million tokens). Subscription plans do not
bill per token; the numbers show relative size. Edit PRICES to match your bill.
Only the standard library is used. Reads only.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

# input, output, cache_read, cache_write — USD per million tokens. Where a cache
# price is not published, cache_read = 10% of input and cache_write = 125%.
PRICES = {
    "claude-fable-5-2": (8.0, 40.0, 0.20, 10.0),
    "claude-fable-5-1": (10.0, 50.0, 1.00, 12.5),
    "claude-fable-5": (10.0, 50.0, 1.00, 12.5),
    "claude-opus-5-5": (4.0, 20.0, 0.20, 5.0),
    "claude-opus-5": (5.0, 25.0, 0.50, 6.25),
    "claude-sonnet-5-5": (2.0, 10.0, 0.10, 2.5),
    "claude-sonnet-5": (2.0, 10.0, 0.20, 2.5),
    "claude-haiku-5-5": (0.10, 0.50, 0.01, 0.125),
    "claude-haiku-4-5": (1.0, 5.0, 0.10, 1.25),
}


def price_of(model: str) -> tuple[float, float, float, float]:
    for key, p in PRICES.items():
        if model.startswith(key):
            return p
    return PRICES["claude-sonnet-5-5"]


def project_dir(cwd: Path) -> Path:
    return Path.home() / ".claude" / "projects" / re.sub(r"[:\\/]", "-", str(cwd.resolve()))


def usage_of(transcript: Path) -> tuple[dict, list[dict]]:
    """Per-model token sums (deduplicated by API message id) and the per-request list in order."""
    seen: set[str] = set()
    per_model: dict[str, dict] = {}
    requests: list[dict] = []
    for line in transcript.open(encoding="utf-8"):
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        if row.get("type") != "assistant":
            continue
        msg = row.get("message") or {}
        u = msg.get("usage")
        mid = msg.get("id") or row.get("requestId") or row.get("uuid")
        if not u or not mid or mid in seen:
            continue
        seen.add(mid)
        model = msg.get("model") or "?"
        rec = {
            "model": model, "ts": row.get("timestamp") or "",
            "input": int(u.get("input_tokens") or 0),
            "cache_read": int(u.get("cache_read_input_tokens") or 0),
            "cache_write": int(u.get("cache_creation_input_tokens") or 0),
            "output": int(u.get("output_tokens") or 0),
        }
        rec["context"] = rec["input"] + rec["cache_read"] + rec["cache_write"]
        requests.append(rec)
        m = per_model.setdefault(model, {"requests": 0, "input": 0, "cache_read": 0, "cache_write": 0, "output": 0})
        m["requests"] += 1
        for k in ("input", "cache_read", "cache_write", "output"):
            m[k] += rec[k]
    return per_model, requests


def cost(tokens: dict, model: str) -> float:
    pi, po, pr, pw = price_of(model)
    return (tokens["input"] * pi + tokens["output"] * po + tokens["cache_read"] * pr + tokens["cache_write"] * pw) / 1e6


def total(per_model: dict) -> dict:
    out = {"input": 0, "cache_read": 0, "cache_write": 0, "output": 0, "requests": 0}
    for m in per_model.values():
        for k in out:
            out[k] += m[k]
    return out


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--project")
    p.add_argument("--session", help="session id prefix (default: most recently modified)")
    p.add_argument("--compare-session", help="another session id prefix: print its first-request context size")
    p.add_argument("--out", help="write the markdown report here too")
    args = p.parse_args()

    pdir = project_dir(Path(args.project or os.getcwd()))
    sessions = sorted(pdir.glob("*.jsonl"), key=lambda q: q.stat().st_mtime, reverse=True)
    session = next((s for s in sessions if not args.session or s.stem.startswith(args.session)), None)
    if not session:
        print("session not found under", pdir)
        return 1

    main_models, main_reqs = usage_of(session)
    main_model = max(main_models, key=lambda m: main_models[m]["requests"]) if main_models else "?"
    main_tokens = total(main_models)
    main_cost = sum(cost(t, m) for m, t in main_models.items())
    pi, po, pr, pw = price_of(main_model)

    lines = [f"# 세션 비용 분해 — {session.stem[:8]} (메인 모델 {main_model})", ""]
    lines += [
        "## 메인 루프", "",
        f"- API 요청 {main_tokens['requests']}회 · 입력 {main_tokens['input']:,} · 캐시 읽기 {main_tokens['cache_read']:,} · 캐시 쓰기 {main_tokens['cache_write']:,} · 출력 {main_tokens['output']:,} 토큰",
        f"- 추정 비용 **${main_cost:.2f}** (정가 기준). 캐시 읽기가 입력 쪽 토큰의 {main_tokens['cache_read'] / max(1, main_tokens['input'] + main_tokens['cache_read'] + main_tokens['cache_write']):.0%} — 컨텍스트가 매 요청 다시 읽히는 비용이다.",
        f"- 마지막 요청의 컨텍스트 크기: {main_reqs[-1]['context']:,} 토큰" if main_reqs else "",
        "",
    ]

    # subagents
    sub_dir = pdir / session.stem / "subagents"
    agents = []
    for meta_path in sorted(sub_dir.glob("agent-*.meta.json"), key=lambda q: q.stat().st_mtime) if sub_dir.exists() else []:
        agent_id = meta_path.name[len("agent-"):-len(".meta.json")]
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        t_path = meta_path.with_name(f"agent-{agent_id}.jsonl")
        if not t_path.exists():
            continue
        per_model, reqs = usage_of(t_path)
        if not reqs:
            continue
        tokens = total(per_model)
        model = max(per_model, key=lambda m: per_model[m]["requests"])
        actual = sum(cost(t, m) for m, t in per_model.items())
        as_main = cost(tokens, main_model)
        end_ts = reqs[-1]["ts"]
        later = sum(1 for r in main_reqs if r["ts"] > end_ts) if end_ts else 0
        peak_ctx = max(r["context"] for r in reqs)
        carry = peak_ctx * later * pr / 1e6
        agents.append({
            "id": agent_id[:8], "type": meta.get("agentType", "?"), "desc": meta.get("description", ""), "model": model,
            "requests": tokens["requests"], "tokens": tokens, "peak_ctx": peak_ctx, "first_ctx": reqs[0]["context"],
            "actual": actual, "as_main": as_main, "later": later, "carry": carry,
        })

    if agents:
        lines += [
            "## 서브에이전트 — 실제 비용 vs 메인 모델이 직접 했을 때", "",
            "| 에이전트 | 모델 | 요청 | 입력+캐시 | 출력 | 최대 컨텍스트 | 실제 비용 | 메인이 직접(같은 토큰) | + 컨텍스트 지속(후속 요청 수) | 절감 |",
            "|---|---|---|---|---|---|---|---|---|---|",
        ]
        sum_actual = sum_as_main = sum_carry = 0.0
        for a in agents:
            t = a["tokens"]
            cf = a["as_main"] + a["carry"]
            sum_actual += a["actual"]; sum_as_main += a["as_main"]; sum_carry += a["carry"]
            lines.append(
                f"| {a['type']} · {a['desc'][:28]} | {a['model'].replace('claude-', '')} | {a['requests']} | {t['input'] + t['cache_read'] + t['cache_write']:,} | {t['output']:,} | {a['peak_ctx']:,} | ${a['actual']:.3f} | ${a['as_main']:.3f} | ${a['carry']:.3f} ({a['later']}) | ${cf - a['actual']:.3f} (×{cf / a['actual'] if a['actual'] else 0:.1f}) |"
            )
        cf_total = sum_as_main + sum_carry
        lines += [
            "",
            f"- 서브에이전트 실제 비용 합계 **${sum_actual:.3f}** · 메인 모델이 직접 했다면 **${cf_total:.3f}** (같은 토큰 ${sum_as_main:.3f} + 컨텍스트 지속 ${sum_carry:.3f}) → 절감 **${cf_total - sum_actual:.3f}**, {cf_total / sum_actual if sum_actual else 0:.1f}배",
            f"- 세션 전체: 실제 ${main_cost + sum_actual:.2f} vs 메인 단독 가정 ${main_cost + cf_total:.2f}",
            "",
            "계산 방법: '메인이 직접' = 서브에이전트의 입력·캐시·출력 토큰에 메인 모델 단가 적용. '컨텍스트 지속' = 서브에이전트가 쌓은 최대 컨텍스트가 메인 대화에 남아 그 뒤 메인 요청마다 캐시 읽기로 다시 읽힌다고 가정(요청 수 × 최대 컨텍스트 × 캐시 읽기 단가). 실제로는 압축 전까지 더 비싼 비캐시 읽기도 섞이므로 보수적인 추정이다. 서브에이전트 첫 요청의 컨텍스트가 그 에이전트의 고정 비용이다.",
            "",
        ]
        lines += ["### 고정 컨텍스트 (첫 요청의 입력+캐시 토큰)", ""]
        for a in agents:
            lines.append(f"- {a['type']} ({a['model'].replace('claude-', '')}): {a['first_ctx']:,} 토큰")
    else:
        lines += ["(이 세션에는 서브에이전트 기록이 없다)", ""]

    if args.compare_session:
        other = next((s for s in sessions if s.stem.startswith(args.compare_session)), None)
        if other:
            om, oreqs = usage_of(other)
            if oreqs:
                lines += ["", f"### 비교: 세션 {other.stem[:8]} 의 첫 요청 컨텍스트", "", f"- {oreqs[0]['context']:,} 토큰 (모델 {oreqs[0]['model']}) — 완전한 세션 하나가 첫 턴에 싣는 고정 컨텍스트"]

    report = "\n".join(l for l in lines if l is not None) + "\n"
    print(report)
    if args.out:
        Path(args.out).write_text(report, encoding="utf-8")
        print("report →", args.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
