# A built-in skill set shipped with Pivot

Status: needs-triage
Type: research

## Why

Executors can load skills (spec above, `extensions/agent-skills`), but Pivot ships none: the Executors' skill directory on a deployment is empty, and every judgment an Executor or reviewer makes rests on a five-line prompt (`packages/core/prompts/executor.md`) and the code gates. On 2026-11-25 the operator asked for built-in skills, the way Soulstream seeds a skill set on install, and asked that nothing be decided yet: this issue records the candidates.

Two bench observations from that day point at judgment that a gate cannot carry (`~/.pivot-dev/bench/results/dev-v1-fixrerun.notes.md`):

- A reviewer marked a criterion "met" while its own evidence said the target was not reached ("36 vs baseline 36 is NOT strictly smaller"), calling the criterion unsatisfiable; the gate saw only the label.
- A forced review fail sent an Executor to a different reading of the task, further from the verifier's answer.

## Candidates

Mapped from Soulstream's seeded skills (`install/seed/atom-seed.json` in eiaserinnys/soulstream at 162bae8; 28 skills plus common rules). Tiers are a suggestion, not a decision.

| Tier | Candidate | Soulstream source | What it would hold |
|---|---|---|---|
| 1 | `ticket-work` | `card-work` | set criteria first; one-line now; brief for hand-over; evidence on every report |
| 1 | `plan-check` | `review-spec`, `work-plan` | compare the request with the code before starting; ask when ambiguous |
| 1 | `verify-before-ready` | rule `verify-before-done` | what was run and what was seen; no ready without execution evidence |
| 1 | `review` | `review-code` | per criterion met / missed / unproven with evidence that supports the verdict; an unsatisfiable or unprovable criterion is not "met"; flag over-engineering; do not demand rare corner cases |
| 1 | `ask-person` | question section of `card-work` | one decision per question, 1-3 options with a recommendation, short background |
| 1 | `delegate` | `delegate-task`, `lite-delegation`, rule `delegation-report` | what to hand a builder, what to check when it returns |
| 1 | `resume` | limit-resume rules | after a limit or an interruption: commit work in progress first, re-read the Ticket |
| 2 | `debugging` | `debugging` | find the cause before the fix |
| 2 | `mistake-record`, `retrospective` | same | record a mistake with evidence; decide whether it becomes a check, a test or a skill |
| 2 | `propose-skill` | `general-create-rule` | the path by which an agent proposes a skill change (issue 06) |
| 2 | `pivot-guide` | `soulstream-guide` | answer how to use and configure Pivot |
| 2 | `ticket-history` | `soulstream-session` | find and read earlier Tickets |
| 2 | `schedule` | `recurring-jobs` | scheduled work (`.scratch/cron`) |
| 3 | `node-selection` | `node-model-selection` | after a node split: which host and model a Ticket goes to |
| 3 | `ui-design` | `ui-design`, `ui-css-recipes` | when the console exists |

Left out as Soulstream-specific: the four atom skills, `cogito`, `set-session-name`, `skill-link-blocks`, `worktree-manager` (an Executor already has its own work dir), `modern-web-guidance`. Model-specific rules (Soulstream's `codex-*`) are out while benches compare prompts byte for byte.

## Open questions

1. Which tier-1 skills, if any, start the set?
2. Are skills written in English only, or in the operator's language too?
3. Does the set cover Main once Main gets skills (`02`, `03`, deferred), or only Executors and reviewers?
