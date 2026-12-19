# Triage evaluation

The datasets in [`eval/datasets`](../eval/datasets) measure the readiness answer of template `issue-atlas.triage@2`. Each record holds the state that the API sends for one issue and the readiness label that a person chose.

## Datasets

| Split    | Version                        | Records | ready | needs_design | waits |
| -------- | ------------------------------ | ------- | ----- | ------------ | ----- |
| Dev      | `issue-atlas-triage.dev@1`     | 25      | 16    | 2            | 7     |
| Held-out | `issue-atlas-triage.holdout@1` | 11      | 6     | 2            | 3     |

- 22 records are open issues of Markdown Studio, issue-atlas and css-modules-types-generator on 19 December 2026.
- 14 records have the `reconstructed` tag. They are closed issues of Markdown Studio, tb-pi-package and issue-atlas, rebuilt as they stood just after they were created. The relations show a dependency as open when it closed later. Issue-atlas #1 and #2 use their original text.
- The app's own excerpt and relation code built each state. A person chose each label from the state alone, before any model ran, and a second reviewer confirmed it. Each record has the `reviewed` tag. Records that two labels could fit have the `ambiguous` tag.
- The five Markdown Studio issues from the earlier model trials (193, 194, 196, 197 and 198) are in the dev split.

Limits: 7 of the 10 `waits` records come from one Markdown Studio migration chain, with the same "Blocked by" format. Only 4 records are `needs_design`.

Follow the [review rules of Verdict Kit](https://github.com/theoklitosBam7/tb-verdict-kit/blob/main/docs/evaluation.md#review-rules): increase the version when you change a record, and run the held-out split only once, with the maintainer's approval.

## Dev results, 19 December 2026

Ollama on an Apple M4 with 24 GB, seed 13, `--repeat 3`. The reports are in [`eval/reports/2026-12-19`](../eval/reports/2026-12-19).

| Model                      | Revision       | Accuracy | Errors                                             | Margin min / median | Below 0.3 | Latency p50 |
| -------------------------- | -------------- | -------- | -------------------------------------------------- | ------------------- | --------- | ----------- |
| `d3:4b`                    | `510b1771140e` | 25/25    | none                                               | 0.184 / 0.862       | 3 of 25   | 3.1 s       |
| `nimble:9b`                | `13ae0a506102` | 24/25    | #194 as waits (margin 0.046)                       | 0.046 / 0.880       | 2 of 25   | 3.8 s       |
| `nemotron-3.5-decision:8b` | `3da74824e8a8` | 25/25    | none                                               | 0.031 / 0.991       | 1 of 25   | 6.5 s       |
| `strands-decider:2b`       | `fd88a2b3ab3f` | 23/25    | #196 as ready, #198 as needs_design (0.299, 0.482) | 0.210 / 0.583       | 8 of 25   | 1.2 s       |

The margin is the gap between the two most likely answers, as the gate computes it. "Below 0.3" counts records whose readiness answer the current gate sends to review. The errors and the issue numbers are Markdown Studio's.

- **The answers do not vary between runs.** All three runs gave the same answer for each record, for all four models. With the same input, a fresh call returns the same probabilities. Ollama also returns a stored answer for an identical prompt in a few milliseconds, so the latency comes from the first run of each report. A one-character change to the state moves the probabilities by up to 0.013.
- **Markdown Studio #194 is the hardest record.** Every model gives it a low margin, because it links to open #193 under related work. `nimble:9b` calls it waits.
- **`strands-decider:2b` gives low margins on correct answers.** 8 of its 25 answers are below 0.3, and both of its errors are above 0.29.

## Choices from the dev split

- **The second opinion pairs `d3:4b` with `nemotron-3.5-decision:8b`**, in consensus profile `issue-atlas.triage.consensus@3`. It answered every dev record correctly and had the widest margins. It is the slowest model, at about 6.5 s per call, and both models together need about 13 GB. Both models were correct on every dev record, so this split cannot show the second opinion catching a `d3:4b` error. `strands-decider:2b` stays in the first-step cascade, where Verdict Kit calibrated it.
- **The gate's readiness margin is 0.2.** With `d3:4b`, only Markdown Studio #194 (0.184) needs review. At 0.3, the correct answers for #198 (0.271) and #176 (0.228) needed review too. The error of `nimble:9b` (0.046) and the near-tie of `nemotron-3.5-decision:8b` on #194 (0.031) also need review. The errors of `strands-decider:2b` (0.299 and 0.482) pass at 0.2.

## Held-out comparison, 19 December 2026

The maintainer approved one run of the held-out split to compare the old setup (consensus `@2` with `strands-decider:2b`, gate margin 0.3) with the new one (consensus `@3` with `nemotron-3.5-decision:8b`, gate margin 0.2). The reports are in [`eval/reports/2026-12-19`](../eval/reports/2026-12-19), in the `holdout-*` folders and `margins-holdout.json`.

| Setup                            | Agreed | Correct when agreed | Disagreed | Latency p50 |
| -------------------------------- | ------ | ------------------- | --------- | ----------- |
| `@2`, `strands-decider:2b`       | 6      | 5                   | 5         | 4.4 s       |
| `@3`, `nemotron-3.5-decision:8b` | 6      | 5                   | 5         | 9.6 s       |

- **Both setups give the same readiness answers.** All three models gave the same readiness for each of the 11 records. Every disagreement was about effort. The eval report does not list member answers, so they come from the same consensus calls, made once more.
- **All three models call both RFCs ready**: Markdown Studio #111 and css-modules-types-generator #5, which have the `needs_design` and `ambiguous` labels. `d3:4b` answered the other 9 records correctly.
- **The 0.2 margin lets one more error through.** `d3:4b` answered #111 wrongly with a margin of 0.214. The 0.3 gate sends it to review, and the 0.2 gate does not. Both gates let #5 through, at a margin of 0.600. No correct answer was below 0.3.
- **The maintainer kept the margin at 0.2 and kept `nemotron-3.5-decision:8b`.** The held-out split is too small to change a choice made on the dev split, and Verdict Kit's review rules do not allow tuning on held-out results.

To record the margins again, run:

```sh
DECISION_TEMPLATE_DIR=templates OLLAMA_ALLOWED_MODELS=d3:4b,nimble:9b,nemotron-3.5-decision:8b,strands-decider:2b \
  node eval/margins.mjs eval/datasets/issue-atlas-triage.dev.v1.jsonl margins.json d3:4b nimble:9b nemotron-3.5-decision:8b strands-decider:2b
```
