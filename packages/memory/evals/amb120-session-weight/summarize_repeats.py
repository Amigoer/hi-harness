"""Recompute the paired amb120 results from the published per-question counts."""
import csv
import json
import random
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def load(stem):
    with (ROOT / (stem + ".csv")).open() as f:
        return list(csv.DictReader(f))


def interval(draws):
    # Empirical 2.5% and 97.5% quantiles of 20,000 bootstrap draws.
    draws.sort()
    return [round(draws[int(p * (len(draws) - 1))], 3) for p in (0.025, 0.975)]


def summarize():
    data = [{k: int(v) if k != "case_id" else v for k, v in row.items()}
            for row in load("repeats")]
    by_case = defaultdict(list)
    for row in data:
        by_case[row["case_id"]].append(row)
    assert len(by_case) == 120 and all(sorted(x["round"] for x in rows) == [1, 2, 3]
                                       for rows in by_case.values())
    rounds = []
    for r in (1, 2, 3):
        rows = [row for row in data if row["round"] == r]
        totals = {k: sum(z[k] for z in rows) for k in rows[0] if k not in ("case_id", "round")}
        assert totals["gt"] == 232
        totals.update(on_only=sum(z["on_pass"] > z["off_pass"] for z in rows),
                      off_only=sum(z["on_pass"] < z["off_pass"] for z in rows))
        rounds.append(totals)
    # Keep all six observations of a sampled question together in each draw.
    cases = []
    for key in sorted(by_case):
        rows = by_case[key]
        passes = sum(z["on_pass"] - z["off_pass"] for z in rows)
        hits = sum(z[src + "_queries_on_hits"] - z[src + "_queries_off_hits"]
                   for z in rows for src in ("on", "off"))
        cases.append((passes, hits, sum(2*z["gt"] for z in rows)))
    rng = random.Random(105120)
    pass_draws, recall_draws = [], []
    for _ in range(20000):
        sample = rng.choices(cases, k=len(cases))
        passes, hits, evidence = map(sum, zip(*sample))
        pass_draws.append(100 * passes / 360)
        recall_draws.append(100 * hits / evidence)
    votes = load("repeat_judge")
    assert all(v["original"] == str(next(z[v["arm"] + "_pass"] for z in by_case[v["case_id"]]
                                         if z["round"] == 1)) for v in votes)
    audit = Counter(v["arm"] for v in votes if len({v["original"], v["extra1"], v["extra2"]}) > 1)
    return {"rounds": rounds,
            "pass_delta_pp_ci": interval(pass_draws), "matched_recall_delta_pp_ci": interval(recall_draws),
            "pass_varies_over_three": {a: sum(len({z[a+"_pass"] for z in rows}) > 1
                                               for rows in by_case.values()) for a in ("on", "off")},
            "graded_answers_in_audit": len(votes),
            "fixed_answer_grades_vary": {a: audit[a] for a in ("on", "off")},
            "new_answers_pass_varies_audit_subset": {
                a: sum(len({z[a+"_pass"] for z in by_case[v["case_id"]]}) > 1
                       for v in votes if v["arm"] == a) for a in ("on", "off")
            },
            "three_run_pass_hist": {a: sorted(Counter(sum(z[a+"_pass"] for z in rows)
                                                       for rows in by_case.values()).items()) for a in ("on","off")}}


if __name__ == "__main__":
    print(json.dumps(summarize(), indent=2))
