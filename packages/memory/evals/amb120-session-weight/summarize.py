"""Recompute the paired ablation from the two recorded CSVs. No model calls."""
import csv
from collections import Counter
from math import comb
from pathlib import Path


def load(name):
    with Path(__file__).with_name(name).open(encoding="utf-8", newline="") as file:
        return list(csv.DictReader(file))


def summarize():
    cases = load("cases.csv")
    evidence = load("evidence.csv")
    counts = {r["case_id"]: int(r["annotated_turns"]) for r in cases}
    keys = {(r["case_id"], r["turn_id"]) for r in evidence}
    assert len(cases) == len(counts) == 120
    assert len(evidence) == len(keys) == 232
    # One case has no annotation; drop zero counts so the check also holds before Python 3.10.
    assert Counter(r["case_id"] for r in evidence) == Counter({k: v for k, v in counts.items() if v})

    def compare(label, on, off):
        gains = off - on
        losses = on - off
        print(f"{label:23s} on={len(on):3d}  off={len(off):3d}  "
              f"off-only={len(gains):2d}  on-only={len(losses):2d}")
        return gains, losses

    for field in ("original_rank", "replay_best_rank", "live_best_rank", "visible"):
        arms = []
        for arm in ("on", "off"):
            hits = set()
            for row in evidence:
                value = row[f"{arm}_{field}"]
                if field == "visible":
                    assert value in ("0", "1")
                    hit = value == "1"
                else:
                    assert not value or 1 <= int(value) <= 50
                    hit = bool(value)
                if hit:
                    hits.add((row["case_id"], row["turn_id"]))
            arms.append(hits)
        gains, losses = compare(field, *arms)
        if field == "original_rank":
            print("  Cases with evidence entering or leaving Top50:",
                  ", ".join(sorted({cid for cid, _ in gains | losses})))
    for queries, counterfactual in (("on", "on_queries_off_hit"), ("off", "off_queries_on_hit")):
        assert all(row[counterfactual] in ("0", "1") for row in evidence)
        observed = {(r["case_id"], r["turn_id"]) for r in evidence if r[f"{queries}_live_best_rank"]}
        crossed = {(r["case_id"], r["turn_id"]) for r in evidence if r[counterfactual] == "1"}
        compare(f"fixed {queries}-arm queries", *((observed, crossed) if queries == "on" else (crossed, observed)))
    assert all(row[f"{arm}_pass"] in ("0", "1") for arm in ("on", "off") for row in cases)
    gains, losses = compare("Pass@1", *(
        {r["case_id"] for r in cases if r[f"{arm}_pass"] == "1"} for arm in ("on", "off")
    ))
    print("  Off-only:", ", ".join(sorted(gains)))
    print("  On-only: ", ", ".join(sorted(losses)))
    n = len(gains) + len(losses)
    p = min(1, 2 * sum(comb(n, k) for k in range(min(len(gains), len(losses)) + 1)) / 2**n)
    print(f"  Exact paired two-sided McNemar p={p:.4f}")


if __name__ == "__main__":
    summarize()
