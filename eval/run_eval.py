#!/usr/bin/env python3
"""JAO evaluation runner.

Two jobs, both read the standard from spec/:

  python eval/run_eval.py --vectors
      Runs the pure routing policy (a Python mirror of hooks/policy.ts) over
      spec/vectors.json and reports which conformance vectors pass.

  python eval/run_eval.py [--env-file PATH] [--locale ko|en] [--limit N] [--out eval/report.md]
      Sends every prompt in eval/prompts.<locale>.jsonl to Jev with the spec's
      question set, applies the routing policy, and reports kind accuracy, a
      confusion matrix, placement agreement, mean confidence and latency.
      Needs TYPESAFE_API_KEY in the environment or in --env-file (a .env file;
      the key is read, never printed).

Only the standard library is used.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPEC = ROOT / "spec"
KINDS = ["chat", "lookup", "edit", "build", "analyze", "research", "plan", "operate"]

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")  # Windows consoles default to a legacy code page


# --------------------------------------------------------------------------- #
# Policy — a line-by-line mirror of plugins/jao-orchestrator/hooks/policy.ts
# --------------------------------------------------------------------------- #
def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def effort_rank(effort, order):
    if not isinstance(effort, str):
        return None
    if effort == "max":
        return len(order)
    return order.index(effort) if effort in order else None


def higher_effort(a, b, order):
    return a if order.index(a) >= order.index(b) else b


def shift_tier(tier, by, policy):
    order = policy["tierOrder"]
    top = len(order) - 1 if policy["apexEnabled"] else max(0, order.index("deep"))
    index = min(top, max(0, order.index(tier) + by))
    return order[index]


def tier_at_least(tier, floor, policy):
    order = policy["tierOrder"]
    return tier if order.index(tier) >= order.index(floor) else floor


def decide(a: dict, policy: dict):
    """JAO-SPEC §5 steps 1-9, 11. Returns None for 'no decision'."""
    kind = a.get("kind")
    if kind not in KINDS:
        return None
    advisory = a.get("kindConf") is None
    t = policy["thresholds"]
    if not advisory and a["kindConf"] < t["minKindConfidence"]:
        return None
    depth = a.get("depth")
    flags = {
        "heavy": (a.get("heavy") or 0) >= t["heavy"],
        "risky": (a.get("risky") or 0) >= t["risky"],
        "prose": (a.get("prose") or 0) >= t["prose"],
        "offTopic": a.get("continuity") is not None and a["continuity"] < t["offTopic"],
        "deep": depth is not None and depth >= t["depthUp"],
        "shallow": depth is not None and depth <= t["depthDown"],
    }
    base = policy["kinds"][kind]
    placement, tier, role, effort = base["placement"], base["tier"], base["role"], base["effort"]
    if depth is not None and a.get("depthConf") is not None and a["depthConf"] >= t["minDepthConfidence"]:
        ladder = policy["modifiers"]["depth"]["effortByScore"]
        effort = ladder[min(len(ladder) - 1, max(0, math.floor(depth + 0.5)))]
    when = dict(base.get("roleWhen") or {})
    if base.get("proseRole") and "prose" not in when:
        when["prose"] = base["proseRole"]
    for key in ("prose", "heavy", "deep", "offTopic"):
        if flags[key] and when.get(key):
            role = when[key]
            break
    if any(flags[f] for f in base["delegateWhen"]):
        placement = "delegate"
    if flags["offTopic"]:
        off = policy["modifiers"]["offTopic"]
        if kind in off["substantialKinds"] and not flags["shallow"]:
            placement = off["substantialPlacement"]
        elif kind in off["lightKinds"]:
            placement = off["lightPlacement"]
    if flags["deep"]:
        tier = shift_tier(tier, +1, policy)
    elif flags["shallow"]:
        tier = shift_tier(tier, -1, policy)
    confirm = False
    if flags["risky"]:
        rule = policy["modifiers"]["risky"]
        tier = tier_at_least(tier, rule["tier"], policy)
        effort = higher_effort(effort, rule["minEffort"], policy["effortOrder"])
        placement = rule["placement"]
        confirm = rule["confirm"]
    if base.get("neverDelegate"):
        placement = "inline"
    if placement == "inline":
        role = None
    unknown_role = role if role and role not in policy["roles"] else None
    if unknown_role:
        role = None
        if placement in ("delegate", "background"):
            placement = "inline"
    return {
        "kind": kind, "kindConf": a.get("kindConf"), "advisory": advisory,
        "depth": depth, "depthConf": a.get("depthConf"), "flags": flags,
        "placement": placement, "role": role,
        "agent": policy["roles"][role]["agent"] if role else None,
        "tier": tier, "model": policy["tiers"][tier], "effort": effort, "confirm": confirm, "raw": a,
        **({"unknownRole": unknown_role} if unknown_role else {}),
    }


def main_effort_for(d: dict, current: dict, policy: dict):
    """JAO-SPEC §5 step 10."""
    if not policy["main"]["routeEffort"]:
        return None
    cur = current.get("mainEffort")
    if isinstance(cur, (int, float)) and not isinstance(cur, bool):
        return None
    delegating = d["placement"] in ("delegate", "background")
    wanted = policy["main"]["delegateEffort"] if delegating else d["effort"]
    confidence = d["kindConf"] if delegating else d["depthConf"]
    order = policy["effortOrder"]
    cur_rank = effort_rank(cur, order)
    want_rank = order.index(wanted)
    if cur_rank is not None and want_rank == cur_rank:
        return None
    downgrade = cur_rank is not None and want_rank < cur_rank
    if confidence is None:
        return None if downgrade else wanted
    bar = policy["thresholds"]["minDowngradeConfidence"] if downgrade else policy["thresholds"]["minUpgradeConfidence"]
    return wanted if confidence >= bar else None


# --------------------------------------------------------------------------- #
# Vectors
# --------------------------------------------------------------------------- #
def run_vectors(policy: dict) -> int:
    vectors = load_json(SPEC / "vectors.json")["cases"]
    failures = 0
    for case in vectors:
        d = decide(case["answers"], policy)
        exp = case["expect"]
        problems = []
        if exp.get("decided") is False:
            if d is not None:
                problems.append(f"expected no decision, got {d['placement']}")
        elif d is None:
            problems.append("expected a decision, got none")
        else:
            for key in ("placement", "role", "tier", "model", "effort", "confirm"):
                if key in exp and d[key] != exp[key]:
                    problems.append(f"{key}: expected {exp[key]!r}, got {d[key]!r}")
            if "offTopic" in exp and d["flags"]["offTopic"] != exp["offTopic"]:
                problems.append(f"offTopic: expected {exp['offTopic']}, got {d['flags']['offTopic']}")
            if "mainEffort" in exp:
                got = main_effort_for(d, case["current"], policy)
                if got != exp["mainEffort"]:
                    problems.append(f"mainEffort: expected {exp['mainEffort']!r}, got {got!r}")
        status = "PASS" if not problems else "FAIL"
        failures += bool(problems)
        print(f"{status}  {case['id']}" + ("" if not problems else "  — " + "; ".join(problems)))
    print(f"\n{len(vectors) - failures}/{len(vectors)} vectors pass")
    return 1 if failures else 0


# --------------------------------------------------------------------------- #
# Live evaluation against Jev
# --------------------------------------------------------------------------- #
def read_key(env_file: str | None) -> str | None:
    key = os.environ.get("TYPESAFE_API_KEY")
    if key:
        return key.strip().strip('"').strip("'")
    if env_file:
        for line in Path(env_file).read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line.startswith("TYPESAFE_API_KEY="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    return None


def build_request(intents: dict, model: str, request: str, recent: list[str]) -> bytes:
    state = {"request": request, "recent": recent} if recent else {"request": request}
    questions = {}
    for qid, q in intents["questions"].items():
        if any(k not in state for k in q.get("requires_state", [])):
            continue
        body = {"type": q["type"], "instructions": q["instructions"]}
        if "criteria" in q:
            body["criteria"] = q["criteria"]
        questions[qid] = body
    return json.dumps({"model": model, "state": state, "questions": questions}, ensure_ascii=False).encode("utf-8")


def parse_answers(data: dict) -> dict | None:
    ans = data.get("answers") or {}
    kind = ans.get("kind") or {}
    if not isinstance(kind.get("choice"), str):
        return None
    num = lambda v: v if isinstance(v, (int, float)) and math.isfinite(v) else None  # noqa: E731
    return {
        "kind": kind["choice"], "kindConf": num(kind.get("confidence")), "probabilities": kind.get("probabilities"),
        "depth": num((ans.get("depth") or {}).get("score")), "depthConf": num((ans.get("depth") or {}).get("confidence")),
        "heavy": num((ans.get("heavy") or {}).get("noul")), "risky": num((ans.get("risky") or {}).get("noul")),
        "prose": num((ans.get("prose") or {}).get("noul")), "continuity": num((ans.get("continuity") or {}).get("noul")),
    }


def call_jev(base_url: str, key: str, body: bytes, timeout: float = 20.0):
    req = urllib.request.Request(
        f"{base_url.rstrip('/')}/v1/systemone", data=body, method="POST",
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
    )
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code in (429, 529) and attempt < 2:
                time.sleep(1.5 * (attempt + 1))
                continue
            raise
    return None


def run_live(args, policy: dict) -> int:
    key = read_key(args.env_file)
    if not key:
        print("TYPESAFE_API_KEY not found (set it in the environment or pass --env-file)", file=sys.stderr)
        return 2
    intents = load_json(SPEC / f"intents.{args.locale}.json")
    prompts_path = ROOT / "eval" / (args.prompts or f"prompts.{args.locale}.jsonl")
    cases = [json.loads(l) for l in prompts_path.read_text(encoding="utf-8").splitlines() if l.strip() and not l.startswith("#")]
    if args.limit:
        cases = cases[: args.limit]
    model = args.model or intents.get("jev_model", "jev-latest")

    rows, confusion = [], defaultdict(Counter)
    kind_hits = placement_hits = placement_total = 0
    lat, confs, tokens, answered_model = [], [], 0, ""
    for case in cases:
        recent = case.get("recent") or []
        body = build_request(intents, model, case["text"], recent)
        t0 = time.time()
        try:
            data = call_jev(args.base_url, key, body)
        except urllib.error.HTTPError as e:
            print(f"HTTP {e.code} on {case['text'][:40]!r}: {e.read()[:200]!r}", file=sys.stderr)
            continue
        ms = round((time.time() - t0) * 1000)
        answered_model = data.get("model", answered_model)
        tokens += int((data.get("usage") or {}).get("input_tokens") or 0)
        a = parse_answers(data)
        d = decide(a, policy) if a else None
        got_kind = a["kind"] if a else "?"
        exp_kind = case["kind"]
        confusion[exp_kind][got_kind] += 1
        kind_ok = got_kind == exp_kind
        kind_hits += kind_ok
        exp_place = case.get("placement")
        got_place = d["placement"] if d else "none"
        place_ok = None
        if exp_place:
            placement_total += 1
            place_ok = got_place == exp_place
            placement_hits += place_ok
        lat.append(ms)
        if a and a["kindConf"] is not None:
            confs.append(a["kindConf"])
        rows.append({
            "text": case["text"], "exp_kind": exp_kind, "kind": got_kind, "kind_ok": kind_ok,
            "conf": a["kindConf"] if a else None, "depth": a["depth"] if a else None,
            "heavy": a["heavy"] if a else None, "risky": a["risky"] if a else None, "prose": a["prose"] if a else None,
            "continuity": a["continuity"] if a else None,
            "exp_place": exp_place, "placement": got_place, "place_ok": place_ok,
            "role": d["role"] if d else None, "model": d["model"] if d else None, "effort": d["effort"] if d else None,
            "ms": ms,
        })
        mark = "✓" if kind_ok else "✗"
        print(f"{mark} [{ms:4d}ms] {case['text'][:36]:<38} {got_kind:<9} {(a['kindConf'] if a else 0):.2f} → {got_place:<10} {d['role'] or '-' if d else '-':<7} {(d['model'] + '/' + d['effort']) if d else ''}")

    n = len(rows)
    if n == 0:
        print("no results")
        return 1
    mean = lambda xs: sum(xs) / len(xs) if xs else 0.0  # noqa: E731
    cost = tokens / 1_000_000 * 0.042
    lines = [
        f"# JAO 평가 보고 ({args.locale}, {answered_model})",
        "",
        f"- 프롬프트: {n}개 · 질문 세트 v{intents['version']} · 정책 v{policy['version']}",
        f"- **kind 정확도: {kind_hits}/{n} = {kind_hits / n:.1%}**",
        f"- 배치 일치율: {placement_hits}/{placement_total} = {(placement_hits / placement_total) if placement_total else 0:.1%} (기대 배치가 적힌 항목만)",
        f"- 평균 kind 신뢰도: {mean(confs):.2f} · 지연 평균 {mean(lat):.0f} ms (최대 {max(lat)} ms)",
        f"- 입력 토큰 합계: {tokens:,} → 비용 약 ${cost:.4f} (${cost / n:.5f}/건)",
        "",
        "## 혼동 행렬 (행: 기대, 열: 분류)",
        "",
        "| 기대 \\ 분류 | " + " | ".join(KINDS) + " |",
        "|---|" + "---|" * len(KINDS),
    ]
    for k in KINDS:
        if confusion[k]:
            lines.append(f"| **{k}** | " + " | ".join(str(confusion[k].get(c, 0)) if confusion[k].get(c) else "·" for c in KINDS) + " |")
    lines += ["", "## 항목별 결과", "", "| ✓ | 프롬프트 | 기대 | 분류 | 신뢰도 | depth | heavy | risky | prose | 배치(기대) | 역할 | 모델/effort | ms |", "|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
    f2 = lambda v: "·" if v is None else f"{v:.2f}"  # noqa: E731
    for r in rows:
        lines.append(
            f"| {'✓' if r['kind_ok'] else '✗'} | {r['text'][:60].replace('|', '/')} | {r['exp_kind']} | {r['kind']} | {f2(r['conf'])} | {f2(r['depth'])} | {f2(r['heavy'])} | {f2(r['risky'])} | {f2(r['prose'])} | "
            f"{r['placement']}{'' if r['exp_place'] is None else (' (' + r['exp_place'] + ')')} | {r['role'] or '-'} | {(r['model'] + '/' + r['effort']) if r['model'] else '-'} | {r['ms']} |"
        )
    misses = [r for r in rows if not r["kind_ok"]]
    if misses:
        lines += ["", "## 오분류", ""]
        for r in misses:
            lines.append(f"- `{r['text'][:80]}` — 기대 **{r['exp_kind']}**, 분류 **{r['kind']}** ({f2(r['conf'])})")
    report = "\n".join(lines) + "\n"
    out = (Path(args.out) if args.out else ROOT / "eval" / f"report.{args.locale}.md").resolve()
    out.write_text(report, encoding="utf-8")
    print("\n" + "\n".join(lines[:7]))
    shown = out.relative_to(ROOT) if out.is_relative_to(ROOT) else out
    print(f"\nreport → {shown}")
    return 0


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--vectors", action="store_true", help="run the conformance vectors only (no network)")
    p.add_argument("--env-file", help=".env file holding TYPESAFE_API_KEY")
    p.add_argument("--locale", default="ko", choices=["ko", "en"])
    p.add_argument("--prompts", help="prompts file under eval/ (default prompts.<locale>.jsonl)")
    p.add_argument("--limit", type=int)
    p.add_argument("--model", help="Jev model id (default: the question set's jev_model)")
    p.add_argument("--base-url", default="https://api.typesafe.ai")
    p.add_argument("--policy", help="routing policy JSON (default spec/routing-policy.default.json)")
    p.add_argument("--out", help="report path")
    args = p.parse_args()
    policy = load_json(Path(args.policy) if args.policy else SPEC / "routing-policy.default.json")
    if args.vectors:
        return run_vectors(policy)
    return run_live(args, policy)


if __name__ == "__main__":
    raise SystemExit(main())
