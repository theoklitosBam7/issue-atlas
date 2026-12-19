# Evaluation report: issue-atlas-triage.holdout@1

- Target: consensus `issue-atlas.triage.consensus@3`
- Dataset SHA-256: `7a0a8d16ba7dd535d3e52c0b0a7f35c2e831dc8a910c23931c7c6a0374eafdb4`
- Held-out approval: theoklitosBam7, 2026-12-19, one final comparison of consensus@2 with gate 0.3 against consensus@3 with gate 0.2 (issue #5)
- Criteria SHA-256: not recorded
- Source: unknown
- Seed 13, 11 of 11 records
- Device: Apple M4, 24 GB, warmth: unknown
- Provider calls: 22, retries: 0

| Metric                      | Value           |
| --------------------------- | --------------- |
| Effective accuracy          | 5/11 (0.455)    |
| Accuracy of evaluated items | 5/6 (0.833)     |
| Coverage                    | 6/11 (0.545)    |
| Abstentions                 | 5/11 (0.455)    |
| Effective false allows      | not applicable  |
| Review rate                 | not applicable  |
| PR-risk MAE                 | not applicable  |
| Macro F1                    | 0.619           |
| Expected calibration error  | 0.286           |
| Latency p50 / p95           | 9648 / 11250 ms |

## Failed and abstained items

| Item                            | Status    | Code                  |
| ------------------------------- | --------- | --------------------- |
| `issue-atlas-triage.holdout.02` | abstained | `consensus_disagreed` |
| `issue-atlas-triage.holdout.09` | abstained | `consensus_disagreed` |
| `issue-atlas-triage.holdout.06` | abstained | `consensus_disagreed` |
| `issue-atlas-triage.holdout.03` | abstained | `consensus_disagreed` |
| `issue-atlas-triage.holdout.07` | abstained | `consensus_disagreed` |
