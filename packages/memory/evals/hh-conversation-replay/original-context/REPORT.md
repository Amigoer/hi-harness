# Original recall after a Top 5 hit

**Keep on-demand expansion as the next experiment.** Compact previews with two neighbors on each side of an opened hit (D) passed 7/14 questions, up from 5/14 with the current tool (A). Tool output fell 44.6% and total Chat input fell 8.0%. The original 13 questions account for **one** additional pass. The other gain comes from a synthetic question designed to exercise this behavior. This evaluation leaves product defaults unchanged.

## What changed

All arms use the same original-only hybrid retriever and fresh Chat sessions. The agent chooses its own search terms and which hits to open. No generated memories, profile injection, graph traversal or second-stage reranking participate.

| Arm | Search preview                                                       | On opening a result                                                 |
| --- | -------------------------------------------------------------------- | ------------------------------------------------------------------- |
| A   | Current runtime result, 4,000 content-character budget plus metadata | Original chunk                                                      |
| C   | Best matching utterance per hit                                      | Original chunk                                                      |
| N   | C plus one neighboring utterance on each side, centers first         | Original chunk                                                      |
| D   | C                                                                    | Original chunk plus up to two utterances on each side of the anchor |

For C/N/D the anchor maximizes weighted query-token overlap inside the hit, with ties going to the first utterance. Each preview utterance is capped at 200 Unicode code points. Preview JSON is capped at 3,000 per search. N deduplicates shared messages. D skips utterances already overlapping the chunk, clips each added neighbor to 200 and bounds the expanded document at 3,000 before the normal range read. This is a per-call budget. Multiple calls can consume more.

## Results from 56 independent Chat requests

| Arm | Frozen 13 | Synthetic C21 |       Pass@1 | Required spans after search → after reads (of 49) | All spans present | Searches / reads | Tool tokens |
| --- | --------: | ------------: | -----------: | ------------------------------------------------: | ----------------: | ---------------: | ----------: |
| A   |      5/13 |          Fail | 5/14 (35.7%) |                                           21 → 21 |              5/14 |          56 / 30 |      83,847 |
| C   |      6/13 |          Fail | 6/14 (42.9%) |                                           13 → 17 |              5/14 |          56 / 39 |      40,550 |
| N   |      5/13 |          Fail | 5/14 (35.7%) |                                           22 → 28 |              6/14 |          56 / 38 |      88,932 |
| D   |      6/13 |          Pass | 7/14 (50.0%) |                                           14 → 23 |              8/14 |          49 / 34 |      46,427 |

| Arm | Search tokens | Read tokens | Chat input including cache | Cached input | Chat output |
| --- | ------------: | ----------: | -------------------------: | -----------: | ----------: |
| A   |        76,306 |       7,541 |                  3,507,549 |    2,888,960 |       9,154 |
| C   |        33,987 |       6,563 |                  3,368,711 |    2,806,144 |       8,976 |
| N   |        81,123 |       7,809 |                  3,255,255 |    2,650,112 |       9,262 |
| D   |        30,953 |      15,474 |                  3,227,877 |    2,643,200 |       8,538 |

Tool tokens count serialized tool outputs with o200k_base. Chat usage comes from each run's final runtime usage event across agent steps. These measures overlap. Exclude judging and offline indexing from these totals. They do not measure billed cost.

### Where the gains came from

- **A → D** gained C14 and C21 with no losses in this run. On the frozen 13 alone, A → D moved from 38.5% to 46.2%, from 19/44 to 18/44 required spans, and from 77,176 to 45,624 tool tokens. More questions had all their evidence (5 → 7), even though total span coverage fell. C14 passed under C, N and D. It does not isolate a benefit from D's extra neighbors.
- **C → D** gained C07 and C21 and lost C01. In C01 the D agent never searched, so the two arms never reached the point where their tool behavior differs. On the original 13 the two arms tie at 6/13. C has the lowest tool cost.
- **Fixed searches and ranks.** Re-rendering C's actual Top 5 results with N raises search coverage from 13 to 20 spans. In live Chat, C → N lost C18 and gained no passes. N exposed the most evidence but spent 6.1% more tool tokens than A.
- **Fixed D reads.** Masking just the neighbor bytes in D's actual tool outputs leaves 17/49 spans. The six additional spans are C03 (+1), C07 (+1) and C21 (+4). This measures added evidence only. It cannot predict how an agent would act with different results.
- **Remaining failures.** D returned no complete required spans on C01, C02, C12, C16 and C17. C03 had 1/5. C13 failed on attribution even with 3/3. A missing full span can reflect query choice, ranking, clipping or a partial quotation. It does not by itself establish a ranking miss.

### C21 as a diagnostic

All four first searches used `agentloop` and returned the same five chunks. The intended utterance ranked **second**. In the [synthetic conversation](../cases/C21.json), the vendor and purpose are two utterances earlier, and the example is two later. A returned 2/5 spans after four searches and two reads (6,671 tokens). N eventually exposed 5/5, but the answer omitted the vendor link and mischaracterized the purpose. D returned the five spans together in one search and one read (803 tokens). The answer connected the product to the Alibaba presentation, agent evaluation and the missing order number in an exchange request. These are facts within the fictional case.

## Protocol and limitations

- Baseline `03737f6` after #211. The authorized flat v6 archive supplies 13 questions. The extension appends six fictional messages after the last original cutoff. It verifies the original records and questions are identical. Only records strictly earlier than the question are visible, including during expansion.
- 26,630 timeline records, 28,215 nonblank chunks (1,200 characters, no overlap), 33,052 local GTE vector segments. All arms use the same frozen vectors, FTS5 BM25 and production `recallMemory` with hybrid Top 5 and the default GTE floor of 0.75. Event vectors expire after seven days. Session vectors and keyword history remain eligible. The largest eligible scan was 16,895 under the 30,000 cap. This run does not measure the effect of increasing that cap.
- Real HH Chat API and Codex agent, one send per question per arm, `gpt-6.2-sol`, up to four searches and three reads. C12-N and C02-A needed a fresh runtime after initialization timed out before send. No submitted answer was retried. All 56 traces were checked against their returned bytes. A process-local hook connects Chat to a replay index instead of a live account database. C/N/D render evaluation-only responses over the single authorized timeline. This does not test live ingestion, multi-account permissions, or desktop delivery.
- Only the judge receives the reference and rubric. One `gpt-6-luna` evaluation per question grades four anonymized answers in seeded shuffled order. Every required criterion must hold and every forbidden error must be absent. Coverage counts each of the 49 required source spans once per question when the union of returned UTF-8 bytes covers it. The other 15 annotated spans are excluded. Coverage and answer correctness are scored independently.
- Single trial with model and judge variance. Compare C and D on repeated paired runs and new conversations before adopting a default. Separate failures to search from failures after a relevant hit.

## Reproduce

From the parent evaluation directory, run `python3 original-context/report.py` to validate [public per-case counts](results.json) and recompute both splits and paired changes. Run `python3 test_fixture.py` for the archive tests. With the workspace built, run `node --test original-context/frame.test.mjs` for synthetic context boundaries. These commands need no private archive or model requests.

For an authorized full replay use a fresh checkout, Node 22.23.2, pnpm 10.32.1, Python 3.10+ and an authenticated Codex CLI (recorded version 0.174.0-alpha.17) with the indicated models. The script submits history excerpts and questions to the configured models. Follow the [archive setup](../README.md) and set `ABD_HH_HOME` to an absolute local HH home with the towing/gte-small-zh model available. From the repository root run

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm --filter @hh/prompts build
node scripts/build/copy-assets.mjs
cd packages/memory/evals/hh-conversation-replay
bash original-context/replay.sh
```

The runner refuses an existing `local/abd` to avoid mixing trials. The hook checks the compiled handler shape and fails on incompatible changes. The local report is written to `local/abd/live/results.json`. Keep the authorized ZIP, derived index, answers, grades and traces local. To re-audit a completed run without model calls run

```sh
node original-context/check.mjs
python3 original-context/analyze.py
python3 original-context/report.py --local
```
