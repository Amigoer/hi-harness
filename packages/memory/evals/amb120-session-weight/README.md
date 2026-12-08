# Session weighting on LoCoMo amb120

[中文实验报告及翻转题分析](README.zh-CN.md)

This is a recorded retrieval and question-answering experiment, with an evaluation-only ranking hook. Runtime defaults and public APIs are unchanged.

## Three-repeat follow-up

Three new full runs per arm scored 102/101/99 with weighting and 104/101/100 without it (302 vs 305 of 360; −0.83 percentage points; paired question-bootstrap 95% interval −4.44 to +2.78). Replaying the same adaptive searches added 11 of 1,392 gold-turn observations (+0.79 pp; interval −0.69 to +2.35). Both arms exposed 459/696 full annotated turns. **Leave the bonus off by default for new evaluations.** Preserve the historical 105 configuration and keep the hook available for experiments. No change to the shipping Runtime.

[Three-run report and judge audit (Chinese)](repeats.zh-CN.md) · [360 paired rows](repeats.csv) · [regrades of 60 fixed answers](repeat_judge.csv). Run `python3 summarize_repeats.py` to reproduce per-round scores, matched-query recall, paired intervals and verdict changes offline.

## Intervention and controls

After BM25/vector rank fusion, group eligible chunks by their source session. Sum the five largest chunk scores per session (or all if fewer). Rank sessions by this sum descending, breaking ties by session ID. Each eligible chunk receives an additive bonus of `0.5 / (10 + sessionRank)`, where the first session has rank 1. The disabled arm skips the bonus. Both arms then run the same remaining ranking stages. No new candidate or model call is introduced. [The hook](session-weight.mjs) uses the original experiment's `hit.memoryId` as the session ID for these directly ingested conversations.

Both arms used the same [Linger benchmark revision](https://github.com/simplexai-labs/linger/tree/d4dd925502d4540788a31a8f43ac97996a3c29c7/apps/node-services/scripts/memory-benchmark), amb120 case order, ten conversation histories, 272 directly indexed sessions and 940 chunks. The frozen index used `towing/gte-small-zh`. The hi harness adapter used English BM25 and vector retrieval, a fused pool of at most 50 chunks, Luna reranking and the original search/read tools. Reranking, answering and official judging used `gpt-5.6-luna`. No memories were regenerated. Each arm produced one fresh answer per question with adaptive tool calls. The earlier 105/120 score identifies the configuration; the contemporaneous enabled arm is the comparator.

## Historical single-run results

| Metric                                                                |          Enabled |         Disabled |      Effect of enabling |
| --------------------------------------------------------------------- | ---------------: | ---------------: | ----------------------: |
| Gold turns in Top50, verbatim question                                |          191/232 |          197/232 |     −6 turns (−2.59 pp) |
| Gold turns in Top50, same 252 historical search calls, union per case |          206/232 |          206/232 |                       0 |
| Gold turns in Top50, this run's adaptive searches, union per case     |          213/232 |          205/232 |                +8 turns |
| Gold turns fully visible in search/read text                          |          149/232 |          157/232 |                −8 turns |
| End-to-end Pass@1                                                     | 103/120 (85.83%) | 100/120 (83.33%) | +3 questions (+2.50 pp) |

Eight questions passed only with weighting, five only without it (paired exact two-sided McNemar p=0.581). Both arms completed all questions. Reranking fell back to coarse order on 0/264 calls with weighting and 1/260 without. The enabled experiment issued 107 reads and the disabled experiment issued 115. Adaptive searches and answers can vary between runs. The gain in Pass@1 is an observation from one pair of runs; it does not establish a reliable uplift or justify changing the product default.

For context, an earlier comparison using the same layout recorded 94/120 with Linger retrieval, 96/120 with hi harness coarse retrieval, 99/120 with Linger retrieval plus Luna, and 105/120 with hi harness plus Luna. These are different pipelines. The paired on/off experiment above isolates the configured session-weight change; the 105 vs 94 gap does not.

## Verify the recorded results

From this directory:

```sh
node --test session-weight.test.mjs
python3 summarize.py
```

[cases.csv](cases.csv) contains all 120 case IDs, annotation counts, official first-answer verdicts and search/read counts. [evidence.csv](evidence.csv) has one row per (case, annotated dialogue turn); 119 cases have evidence annotations. Ranks are 1-based before Luna reranking. A blank indicates absence from Top50. For repeated searches the best rank is the minimum within the question. Visibility requires the complete annotated utterance in the correct source's returned text; alternate wording or a neighboring utterance can still support an answer. Evidence metrics use 232 turns; Pass@1 includes the case without an annotation.

The commands aggregate recorded outputs and test the ranking rule offline. They do not rerun the external models. The private environment and credentials are not required. The LoCoMo dataset SHA-256 was `79fa87e90f04081343b8c8debecb80a9a6842b76a7aa537dc9fdf651ea698ff4`; the frozen chunk index fingerprint was `35c0bcb0f876c187a898030871d43afc481d8b8343d93b38e69923c59617323f`.

## Why the two metrics move in opposite directions

Weighting concentrated the fixed-question Top50 into 22.86 sessions on average, down from 24.97. All four newly admitted gold turns were in sessions ranked 1–7. The ten displaced gold turns were in sessions ranked 13–26. [Boundary data](boundary.csv) distinguishes the within-HH chunk ranks before truncation from the final pre-Luna pool ranks (blank means absent).

We also replayed the 524 live searches under both settings. Each original arm exactly reproduced its logged candidate order. Using the **same 260 disabled-arm queries**, enabling weighting raised coverage from 205 to 209/232. Using the **same 264 enabled-arm queries**, it raised coverage from 210 to 213/232. In contrast it lowered coverage by six on the verbatim questions. The extra columns in `evidence.csv` are binary counterfactual hits: `on_queries_off_hit` uses the enabled arm's queries with the bonus disabled, and vice versa.

Ten of the thirteen questions with flipped grades had the same set of gold turns in the two live candidate pools. This does not imply identical rankings, non-gold context, reads, answers or judge behavior. The crossed replay identifies a conditional effect on **retrieval**. It does not re-estimate Pass@1 with model choices held fixed. See the [case analysis](README.zh-CN.md) for examples in both directions.
