
import json, sys, collections
from pathlib import Path
HERE = Path(__file__).resolve().parent
exp = json.loads((HERE / "expected.json").read_text(encoding="utf-8"))
runs = {}
for f in sorted(HERE.glob("out_*.txt")):
    got = {}
    for line in f.read_text(encoding="utf-8").splitlines():
        parts = line.strip().replace(":", "\t").split("\t")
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
