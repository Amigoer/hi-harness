# HH memory replay, flat v6

This is the supplied pseudonymized fixture for internal evaluation. It contains realistic
work conversations. Keep it in the private repository. Do not publish it or attach
model traces to issues. The original archive and local account data are excluded.

Run `python3 fixture.py` here to check the SHA-256, schedule, record joins, 59 UTF-8
evidence spans and all 13 cutoffs. The archive has 26,069 external events and 555
messages across 16 HH sessions. The last question sees 25,844 events and 542 messages.
Use the shifted timestamps. Process rows in (available_at, id) order and exclude
the cutoff itself, including C02:K06, which anchors the question.

Only timeline records supply history. Use the question text in a fresh chat.
Do not index case titles, reference answers, evidence IDs, evidence windows or grading
notes. Open the rubric only after answering. One attempt per question, with all
required criteria and no forbidden behavior for a pass. Report failures and missing
requests separately. A partial run cannot establish Pass@1 on this dataset.

## Paired experiment

Compare the two frozen operation prompts (1.18 and 1.19, including their versioned
JSON contracts) against two retrieval modes. The control injects raw history and the
resident index. The treatment also retrieves generated memories. A separate diagnostic
removes the resident index as well. These are evaluation adapters using model APIs,
not the desktop Chat endpoint. They do not run business tools.

1. Run the repository's OpenAI Decisions choice client with `gpt-6-luna` and
   `decision.memory@1.3.0`. Use an empty profile and no goals. Pack at most 12 events
   per request, starting a new request before the cumulative serialized source size
   exceeds 18,500 UTF-16 units or a question boundary. The SDK enforces its request
   limits on individual oversized inputs. Require one valid label per event.
   Keep only `record` for generation. Both labels remain searchable as raw history.
2. Process each admitted event once. Group events by 20, and HH messages by session
   with at most 20 user turns. Flush partial groups at each question boundary and
   start a new group before adding a record would exceed 65,000 UTF-16 units.
   Process groups in last-record order. No later group changes an earlier snapshot.
   Supply existing memories for comparison (at most 50 lexical matches once the
   store exceeds 60). Reject invalid batches atomically, retry twice and count
   exhausted batches. The resident index is ordered by the model at most once per
   12 replay hours. Render complete entries within 5,000 Unicode code points,
   including markers. Remove deleted references immediately.
3. Split each raw record into non-overlapping 1,200-code-point excerpts. Fuse BM25
   (Han bigrams and Latin terms) and 512-dimensional text-embedding-3-small by
   reciprocal rank with k=10. Each list and the fused pool have at most 50 entries.
   Compute BM25 statistics and vector rankings using the visible prefix only.
   Rerank to eight with GPT-4.1. Freeze that list across arms.
4. Rank generated memories using term overlap and the same vector model with RRF.
   Keep ten candidates. In the dual arm reserve up to five whole memories, then
   pack whole raw excerpts in rank order. Both arms cap serialized dynamic context
   at 2,048 o200k tokens. The resident index has its own limit. Adding memories can
   displace raw excerpts. Identical API bodies share a response cache.
5. Use gpt-4.1-2025-04-14 at temperature 0 for generation, index ordering,
   raw reranking, answering and grading. One answer per question per arm.
   Each rubric criterion is judged separately in one request. The host computes
   the conjunction. This small open-ended set uses model grading, not human review.

## Reproduction

Use Node 22, Python 3.10+ and the workspace lockfile. Install with
`pnpm install --frozen-lockfile` from the repository root. Run the following here.
The first three commands need no credentials. The live stages send pseudonymized
material to OpenAI, incur charges and require an authorized `OPENAI_API_KEY`.
Keep all local traces private. Use a separate clean checkout for independent runs.

```sh
python3 fixture.py
python3 coverage.py
node restore.mjs
node generate.mjs > local/gen.log
node score.mjs
node score.mjs --raw-only
```

To recompute admission and raw retrieval instead of restoring the fixed inputs,
build the repository first with `pnpm typecheck`. In a fresh evaluation directory
replace the restore step with `node admission.mjs` and `node raw.mjs`.
The optional `--plan` flag on admission only compiles the requests.
The `--probe` flag sends or reuses just the first batch.
Rerunning live models can change results. The frozen files contain source IDs,
ranks, input hashes and grading outcomes, without answer text or login data.
