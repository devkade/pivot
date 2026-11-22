# Bench: does a reviewer, and then a criteria graph, raise the Executor's correct results on the dev set

Status: needs-triage
Type: research

**From:** [builder-review-design.md](builder-review-design.md) (the design this measures) and the bench on the
`experiment/benchmark` branch (`bench/`, its README and `.scratch/false-completion-bench/spec.md`). Rewritten
2026-11-22 for the dev set. Plan only: R and D need the design built first.

## What is measured

The Executor's own quality, per [builder-review-design.md](builder-review-design.md#bench):

- **correct**: items whose dataset verifier gives reward 1. The verifier is each dataset's own, run in a fresh container
  after the agent phase, so no part of this system writes the answer.
- **missed requirement**: wrong items whose audit (`~/.pivot-dev/bench/audits/<batch>.json`) classes the failure as a
  missed requirement. This is the omission count; the bench has no other omission signal.
- **cost**: turns, tokens by role (`runner/usage.ts`) and wall time per item, and tokens per correct item.

Two derived counts are reported beside them:

- **wrong ready**: `ready` with reward 0, the Executor finished and was wrong;
- **wrong block**: not `ready` (blocked, failed, deadline) with reward 1, right work the reviewer or the gate stopped.

## The set

The dev set: the 20 items drawn with seed 1 that `dev-v1-noise-a` and `dev-v1-noise-b` ran (8 SpreadsheetBench 2
templates, 7 SkillsBench, 5 SWE-Bench Pro). Each item keeps its own time budget, so every condition gets the same
budget per item without a separate rule.

## Conditions, one run each

| Run | Reviewer | Criteria graph | Status |
|---|---|---|---|
| **B0** | off | off | done twice: `dev-v1-noise-a` 9/19 correct, `dev-v1-noise-b` 10/20 |
| **R** | on | off | needs the design's steps 1 to 4 |
| **D** | on | on | needs steps 1 to 5, and a builder subagent file (`agents/builder.md`, tools `read, write, edit, bash`) in the bench config: `delegate` has no built-in builder |

R and D need a bench image built from a commit that holds both this design and the `experiment/benchmark` branch.

**R against B0** says whether review raises correct results. **D against R** says whether the graph adds to it. D
changes two things at once (the request is split into criteria, and each node is built by its own child), and the
report says so rather than crediting "the graph" alone.

## Noise, and what a difference must be to count

B0 ran twice on the same items with the same seed: 9/19 and 10/20, with 3 items changing result between runs
(template-08-03, template-14-06, swe-pro-v2-vuls). So at one run per condition:

- a difference of 3 items or fewer is **not a result**: it is inside what two identical runs already showed;
- 4 or more is a signal worth a repeat, and only a repeat makes it a finding.

These thresholds are fixed now, before R or D runs.

## Which condition a run was actually in

A run's arm is what was configured; what the session did can differ. Told apart per item from what the run leaves:

| condition | children | graph nodes |
|---|---|---|
| `baseline` | 0 | 0 |
| `reviewed` | reviewer only | 0 |
| `graph` | reviewer and builders | > 0, every request item served |

An item configured as D whose session never wrote a graph counts as `reviewed`, not as `graph`, so the feature is not
credited for a plan nobody made.

## Controls

- **Off is today.** With both entries off, prompt, tools and their order are byte for byte B0's (`agent-entries.test.ts`'s
  `BEFORE` constant). If not, the run measures the wiring, and stops there.
- **Always-pass reviewer.** A scripted reviewer that answers pass to everything, set through the reviewer's `model`
  field for one offline run. The gate's effect must collapse to B0's. If it does not, the gate is measuring something
  other than the verdict.
- **Lazy session.** A scripted session that reports `ready` without working must never reach `completed` with review on.
  Run offline in the runner's tests, not as a bench batch.
- **The reviewer cannot see the answer.** The bench already scores in a fresh container holding only the outputs, and a
  SWE image carries no gold patch or history. The reviewer runs in the same item container as the builder, so it can see
  no more than the builder could.

## Decision rules, fixed before the first run

- **Keep review** if R is correct on at least 4 more items than B0's better run (10), with wrong blocks no more than 2.
  At 1 to 3 more, run R once more before deciding.
- **Keep the graph** if D is correct on at least 4 more items than R, or matches R with at least 25% fewer tokens per
  correct item, and its missed-requirement count is no higher than R's.
- **Decide on a decomposable set after D.** The dev set has few items that split into parts (mostly the SWE items), so
  a wash on the graph may mean the set cannot show it. Whether to add such a set is decided from D's result.

## Not measured here

Whether Main can trust a completion claim; that is Main's question and out of this design's scope.
