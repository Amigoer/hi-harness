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
