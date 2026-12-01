# Brief: benchmark situations for Pivot's agent and super-agent structures

Run id: 01a1ceb1-1f09-726d-ae36-fa2e86825b8b. Started 2026-11-12 19:42 local. Session dir: doc/ulw-research/benchmark-situations.

## Core question
User (Korean): "Explain more clearly; for each finding, how was the information gathered? Are other elements missing? From dissecting the benchmarks, which scenarios can be adopted in the agent / super-agent structure?"

Three sub-questions:
1. Provenance: for each headline finding in `.re0/iteration/v4-measurement/benchmark-situations.md`, exactly how was it collected (file, method, sample) and does it survive a recount?
2. Missing elements: benchmark families and benchmark-design elements the first pass did not cover.
3. Adoption: which situations fit Pivot's current structure (Router + Main Session routes every Trigger, Executor per Ticket, Watchdog) vs the super-agent structure (fan-out to owner Executor, ownership/handback, release of unread inputs, Gate/Eval/Mandate proactive intake, observe mode), and at which layer.

## Axes
| Axis | Territory | Question | Coverage criterion | Owner |
|---|---|---|---|---|
| AX1 provenance | downloaded data in $TMPDIR/pivot-bench-situations, first-pass transcripts, papers | how each finding was obtained; recount | every headline number traced to file+method or marked paper-only | pool provenance-a, provenance-b |
| AX2 missing families | multi-agent/orchestration benchmarks & failure taxonomies; long-horizon/async/human-collab benchmarks | which situations they construct that the 57-item list lacks | each candidate: primary source read or DEAD END | pool families-ma, families-lh |
| AX3 benchmark validity (counter) | benchmark-quality critiques | which first-pass conclusions weaken | each critique tied to a situation/finding | pool validity |
| AX4 adoption mapping | this repo (GLOSSARY, core, eval harness, superagent analysis) | layer + structure fit + build cost per situation | every situation in benchmark-situations.md mapped with code anchor | pool adoption |

## Canonical entities
Pivot repo at HEAD 42d990f (worktree pivot-benchmark). Super-agent = DeepSeek super-agent prototype as analysed in `.re0/research/agent-systems/deepseek-super-agent/structure-analysis.md` and Pivot's fan-out experiment (`.re0/iteration/v3-superagent-fanout/plan.md`, `report.md`).

## Expected truths
- First-pass counts were made by subagents from real files (spot-checked 3 of them).
- Multi-agent failure taxonomies (e.g. MAST) exist and construct coordination failures absent from our list. [LEAD from memory, unverified]

## Precision stakes / contested claims
Numbers will steer which episodes Pivot builds; a wrong base rate (e.g. 49% wrong self-completions) would mis-prioritise. Contested: "stall is not repetition", "Add is hardest", "text-only judges <70% precision".

## Deliverable
lane: edit-existing (+ new md)
state: none
formats: md (answered_by: default) — Korean report `.re0/iteration/v4-measurement/benchmark-scenarios-adoption.md`, plus chat summary (post)
destination: repo .re0 notes (answered_by: default)
audience: the Pivot maintainer, standard length (answered_by: default)
template: existing .re0 Korean note style (answered_by: default)

## Gate journal
static/layout/visual: not_run (Markdown/chat deliverable; HTML checker and visual gates do not apply). proofread: pass after checking every relative link resolves and every [S#] is within S1-S51.
