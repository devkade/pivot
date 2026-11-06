# Metric cross-checks

Scripts that test whether the planned metrics can be measured from existing benchmark data or from the deployment snapshot.
They are one-off checks, not part of `npm test` or CI. Findings and caveats: `.re0/iteration/v3-superagent-fanout/metrics-benchmark-crosscheck.md`.

| Script | Checks | Needs |
|---|---|---|
| `summary-coverage.ts` | How many open Tickets and how much of the overflow notice survive Main's compaction summary | `node` 24, the repo checkout |
| `stall-detector-rebench.py` | Precision and recall of two stall heuristics on SWE-rebench trajectories; submitted-but-unresolved rate | network (datasets-server) |
| `routing-lexical-by-tickets.py` | Whether a routing score moves with the number of open Tickets | CLINC150 (`routing/external/fetch.sh`) |
| `unhandled-triggers.py` | Triggers that got no action in the Main conversation | a read-only snapshot of `pivot.sqlite` |

Run `node summary-coverage.ts` from the repository root.
