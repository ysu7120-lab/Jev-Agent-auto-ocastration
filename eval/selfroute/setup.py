"""Build the self-routing experiment: prompts without labels, two rule texts, expected destinations, a scorer."""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = Path(r"C:/workspace/Jev-Agent-auto-ocastration")

# destination = what a user's hand-written harness rule decides: who handles the request
KIND_TO_DEST = {"research": "scout", "build": "worker", "analyze": "expert",
                "chat": "direct", "lookup": "direct", "edit": "direct", "plan": "direct", "operate": "direct"}

cases = [json.loads(l) for l in (ROOT / "eval/prompts.ko.jsonl").read_text(encoding="utf-8").splitlines() if l.strip() and not l.startswith("#")]
(HERE / "prompts.txt").write_text("\n".join(f"{i+1}\t{c['text']}" for i, c in enumerate(cases)) + "\n", encoding="utf-8")
(HERE / "expected.json").write_text(json.dumps({str(i+1): KIND_TO_DEST[c["kind"]] for i, c in enumerate(cases)}, ensure_ascii=False, indent=1), encoding="utf-8")

# Rule A — the kind of line users put in CLAUDE.md today (short, by topic words)
rule_a = (
    "요청을 처리할 담당을 정한다. 조사·검색·자료 수집이 필요하면 scout(haiku), 코드나 문서를 만드는 일이면 worker(sonnet), "
    "분석·리뷰·원인 파악이면 expert(opus), 그 밖의 간단한 요청은 direct(메인이 직접)."
)
(HERE / "rule_A.txt").write_text(rule_a, encoding="utf-8")

# Rule B — JAO's Korean definitions for the same four destinations, taken from spec/intents.ko.json
intents = json.loads((ROOT / "spec/intents.ko.json").read_text(encoding="utf-8"))
crit = intents["questions"]["kind"]["criteria"]
rule_b = (
    intents["questions"]["kind"]["instructions"] + "\n\n"
    "담당은 넷이다.\n"
    f"- scout: research — {crit['research']}\n"
    f"- worker: build — {crit['build']}\n"
    f"- expert: analyze — {crit['analyze']}\n"
    f"- direct: 그 외 전부 — chat({crit['chat']}) · lookup({crit['lookup']}) · edit({crit['edit']}) · plan({crit['plan']}) · operate({crit['operate']})\n"
)
(HERE / "rule_B.txt").write_text(rule_b, encoding="utf-8")

(HERE / "score.py").write_text('''
import json, sys, collections
from pathlib import Path
HERE = Path(__file__).resolve().parent
exp = json.loads((HERE / "expected.json").read_text(encoding="utf-8"))
runs = {}
for f in sorted(HERE.glob("out_*.txt")):
    got = {}
    for line in f.read_text(encoding="utf-8").splitlines():
        parts = line.strip().replace(":", "\\t").split("\\t")
        if len(parts) >= 2 and parts[0].strip().isdigit():
            got[parts[0].strip()] = parts[-1].strip().lower()
    runs[f.stem] = got
print(f"{'run':<22}{'answered':>9}{'correct':>9}{'acc':>7}")
acc = {}
for name, got in runs.items():
    ok = sum(1 for k, v in exp.items() if got.get(k) == v)
    acc[name] = ok / len(exp)
    print(f"{name:<22}{len(got):>9}{ok:>9}{ok/len(exp):>7.0%}")
# consistency: agreement between repeats of the same condition
print()
conds = collections.defaultdict(list)
for name in runs: conds[name.rsplit("_", 1)[0]].append(name)
for cond, names in conds.items():
    if len(names) >= 2:
        a, b = runs[names[0]], runs[names[1]]
        agree = sum(1 for k in exp if a.get(k) == b.get(k))
        print(f"{cond:<22} repeat agreement {agree}/{len(exp)}   mean acc {sum(acc[n] for n in names)/len(names):.0%}")
print()
print("misses by run (n: expected -> got):")
for name, got in runs.items():
    miss = [f"{k}:{exp[k]}->{got.get(k,'?')}" for k in exp if got.get(k) != exp[k]]
    print(f"- {name}: {', '.join(miss) if miss else 'none'}")
''', encoding="utf-8")
print("prompts:", len(cases), "| rule_A chars:", len(rule_a), "| rule_B chars:", len(rule_b))
print("expected distribution:", collections.Counter(KIND_TO_DEST[c["kind"]] for c in cases) if (collections := __import__("collections")) else "")
