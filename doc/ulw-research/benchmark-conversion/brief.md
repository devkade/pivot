# Brief: recent, maintained benchmarks for the Pivot conversion

Run: 2026-11-13, session dir doc/ulw-research/benchmark-conversion.

## Question
Which publicly available agent benchmarks are (a) recent (first released 2025-2026) and (b) still maintained through 2026 (commits, releases, leaderboards, dataset updates), and a better fit than the candidates already surveyed for converting into Pivot runs (Main decides, Executor works with bash/read/write/edit in a workspace, the dataset's own verifier scores)?

## Axes
| Axis | Territory | Coverage criterion |
|---|---|---|
| AX1 | 2026-active benchmarks whose world is files/shell/container with a deterministic verifier | each: first release date, last 2026 update, verifier, cost, licence |
| AX2 | 2026-active benchmarks with a supervisor/human-in-the-loop or multi-agent shape that maps to Main+Executor | same |
| AX3 | contamination-resistant or continuously refreshed benchmarks (live/fresh instance mining) | refresh mechanism + evidence it runs in 2026 |
| AX4 | 2026 audits/errata for candidates we already plan to use (SpreadsheetBench, SWE-bench-tasks, Terminal-Bench 2.0, tau2, BFCL, ImpossibleBench, InterventionBench, AppWorld) | each: audit found or none, plus maintenance proof |

## Prior work (read first, do not redo)
.re0/research/benchmarks/transform-cli-worlds.md, .re0/research/benchmarks/transform-simulated-worlds.md, .re0/research/benchmarks/transform-file-worlds.md, .re0/research/benchmarks/transform-method-and-prior-art.md and `.re0/iteration/v4-measurement/benchmark-conversion.md`.

## Deliverable
Ranked shortlist of recent+maintained candidates, with a recommendation for the core-metric benchmark (false completion rate). Korean summary by the lead; axis records in English.
