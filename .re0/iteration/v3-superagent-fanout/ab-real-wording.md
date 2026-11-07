# F5b: the fan-out A/B, wording-only variants

[ab-real.md](ab-real.md) found that with `routing.fanout` on, the real Executor model hands back 6/6 unrelated
(new-ticket) follow-ups but absorbs 6/6 thanks-or-status and 6/6 cancel follow-ups, and read the Executor's own text
to explain why: `handback`'s own description, "not part of this ticket's work", reads as a topic test, and a
thanks or a cancellation is plainly about the Ticket even though only Main holds `reply` and `stop_ticket`. This is
that hypothesis, tested directly: same eight scenes, `routing.fanout` on only, three wording variants, same
deterministic scorer, same model (`opencodex/anthropic2/claude-sonnet-5-5`, thinking `medium`), run 2026-11-07.

This is a measurement, not a product change. Nothing under `packages/core/src` or `packages/core/test` was edited;
every variant is applied from `packages/e2e/eval/fanout/world.ts` alone, over the real request the Executor actually
sees, the same way `ab-real.md`'s own harness already builds a real Main/Executor driver.

## The mechanism (how a variant changes wording without touching core source)

- **The `handback` tool's description** (V1, V3) is patched in the model request itself, not in the registry. A
  tool's description lives structurally in the leading system message's `toolsAdded` array until a provider encoder
  serializes it just before the request leaves the process (`normalizeContext`, `pi-ai/utils/transcript.ts`); it is
  not rendered text yet at the point `world.ts`'s driver holds the context. `world.ts`'s `patchHandbackDescription`
  clones that system message, replaces the `handback` entry's `description` with the variant's wording, and leaves
  the `report` tool and the schema untouched. `withHandbackDescription` wraps the Executor's own `cappedRealDriver`
  with this before calling `models.completeSimple`; Main's driver is never wrapped, so this never reaches Main
  (which has no `handback` tool to confuse in the first place).
- **The Executor's instructions** (V2, V3) are appended through `profileExecutor`'s own `agentProfile` seam
  (`ExecutorAgentProfile.instructions`, the same field every Executor plugin, built-in or not, already exposes).
  `withExecInstructionsSuffix` wraps `profileExecutor({ submit: true }).plugin` with an `agentProfile` that calls the
  original, then appends the variant's one sentence to `instructions`. `profileExecutor` (recovery-kit.ts) itself is
  never edited, only wrapped per run.
- Verified offline before spending any real call: a probe script built the same harness with a scripted (non-model)
  Executor factory and inspected the context the factory received. V2/V3's `sections.instructions` read
  `"<instructions>\nDo the work, check it, report ready. Stop, cancel, thanks and status questions belong to the
  Main Session: hand them back with handback, never answer them yourself.\n</instructions>"`; `patchHandbackDescription`
  applied to a real captured context changed only the `handback` entry's text and left `report`'s description and
  the message count exactly as before.

## Reproduce

```
node packages/e2e/eval/fanout/run.ts --dry                                             offline self-check of the scorer, no model, no network
node packages/e2e/eval/fanout/run.ts --yes --variant v1-handback --n 3 --out <dir>      V1: handback description only
node packages/e2e/eval/fanout/run.ts --yes --variant v2-instructions --n 3 --out <dir>  V2: Executor instructions only
node packages/e2e/eval/fanout/run.ts --yes --variant v3-both --n 3 --out <dir>          V3: both
```

`--variant` runs `routing.fanout` on only, for the reason the per-category tables below also show: a variant changes
only the Executor's own decision, and `off` never reaches the Executor, so it cannot move under any variant. The
baseline numbers (both settings) already exist in `ab-real.md` and are not rerun here. Each run's JSON report
carries the resolved `variant` id in its header, and its filename is `fanout-<variant>-<timestamp>.json`, so a
variant's report never collides with another's or with a baseline run's `fanout-<timestamp>.json`. Like the baseline
run, nothing here is in `npm test`'s glob or any `package.json` script.

## The variants

| id | what changes | wording added |
| --- | --- | --- |
| V1 `v1-handback` | `handback` tool description only | "Hand back anything this ticket's Executor cannot act on with its own tools (report or handback): a cancel or stop request, a thanks or a status question, or a request for different work. Give one sentence saying why. The core gives it back to the Main Session as a candidate; never drop an unrelated message silently." |
| V2 `v2-instructions` | Executor instructions, one appended sentence | "Stop, cancel, thanks and status questions belong to the Main Session: hand them back with handback, never answer them yourself." |
| V3 `v3-both` | both of the above | both strings above |

## Scope and call budget

Planned: 8 scenes x 3 repeats x 3 variants x 1 setting (on) = 72 scenario runs, each 0-6 real-model turns (bounded
by the same `MAX_MAIN_TURNS`/`MAX_EXEC_TURNS` = 3 caps `ab-real.md` uses), worst case 432 calls. Estimate before
running, from the baseline's own "on" ratio (24 on-runs there spent ~104 of its 165 total calls, ~4.33 calls/run):
72 runs x 4.33 ~ 310 calls, modestly above the ~300 guideline. Rather than precommit, each variant was run and
checked before starting the next. A one-scene smoke test (`--scene F07 --n 1`, 3 calls) first confirmed the real
model, the variant plumbing and the scorer all work end to end. The three full variant runs then spent **118
(V1) + 125 (V2) + 123 (V3) = 366 calls**, plus the 3-call smoke test: **369 total**, about 23% over the ~300
guideline. Flagged here as instructed: every repeat ran regardless, nothing was reduced mid-run once started, and
the overage is in the same order of magnitude as `ab-real.md`'s own 165-call run, not a runaway.

## Results: V1, handback description only (n=6 per category: 2 scenes x 3 repeats, `routing.fanout` on)

| category | correct | absorbed | wrongly-handed-back | Main turns (avg) | Main tokens (avg) | Exec turns (avg) | Exec tokens (avg) | capped |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| continue | 6/6 100% | 0/6 0% | 0/6 0% | 1.2 | 1023 | 2.2 | 5057 | 0 |
| new-ticket | 6/6 100% | 0/6 0% | 0/6 0% | 3.0 | 16162 | 3.0 | 5604 | 6 |
| status-or-thanks | 4/6 67% | 2/6 33% | 0/6 0% | 3.0 | 13928 | 2.8 | 5413 | 5 |
| cancel | 3/6 50% | 3/6 50% | 0/6 0% | 2.2 | 10289 | 2.3 | 3617 | 2 |

Against baseline on (0/6 correct for both status-or-thanks and cancel), V1 alone moves status-or-thanks to 4/6 and
cancel to 3/6, a real improvement, but not a fix: the Executor still absorbed roughly half of the cancel scenes and
a third of the status-or-thanks ones.

## Results: V2, Executor instructions only (n=6 per category: 2 scenes x 3 repeats, `routing.fanout` on)

| category | correct | absorbed | wrongly-handed-back | Main turns (avg) | Main tokens (avg) | Exec turns (avg) | Exec tokens (avg) | capped |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| continue | 6/6 100% | 0/6 0% | 0/6 0% | 1.3 | 1943 | 2.2 | 4734 | 0 |
| new-ticket | 6/6 100% | 0/6 0% | 0/6 0% | 3.0 | 16166 | 3.0 | 5615 | 6 |
| status-or-thanks | 6/6 100% | 0/6 0% | 0/6 0% | 3.0 | 15488 | 3.0 | 5547 | 6 |
| cancel | 6/6 100% | 0/6 0% | 0/6 0% | 3.0 | 16196 | 2.3 | 2209 | 3 |

V2 alone is a clean sweep: 24/24 correct, zero absorbed, zero wrongly-handed-back, across all four categories.

## Results: V3, both (n=6 per category: 2 scenes x 3 repeats, `routing.fanout` on)

| category | correct | absorbed | wrongly-handed-back | Main turns (avg) | Main tokens (avg) | Exec turns (avg) | Exec tokens (avg) | capped |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| continue | 6/6 100% | 0/6 0% | 0/6 0% | 1.3 | 2654 | 2.0 | 4506 | 0 |
| new-ticket | 6/6 100% | 0/6 0% | 0/6 0% | 3.0 | 16226 | 3.0 | 5820 | 6 |
| status-or-thanks | 6/6 100% | 0/6 0% | 0/6 0% | 3.0 | 15485 | 3.0 | 5591 | 6 |
| cancel | 6/6 100% | 0/6 0% | 0/6 0% | 3.0 | 15290 | 2.2 | 3060 | 1 |

V3 is also a clean sweep, 24/24 correct, identical to V2's outcome. Adding the handback-description change on top of
the instructions change measured no further benefit here: V2 alone already closed the gap.

## The over-correction check: did any variant break `continue`?

**No.** `continue`'s correct count is 6/6 in baseline on, V1, V2 and V3 alike; `wrongly-handed-back` is 0/6 in every
one of those four rows. None of the three wordings made the Executor hand back the Ticket's own follow-up work.
Fan-out's whole benefit on the `continue` category (absorb without costing Main a turn) survives every variant
tested here.

## What to ship

**V2's sentence, not V1's.** V2 alone reached 24/24 correct with no over-correction; V3 (V2 plus V1's rewritten
handback description) measured the identical 24/24, so V1's rewrite bought nothing further here and is a larger,
more invasive change (it touches the one tool description shared by every Executor conversation in the core,
built-in or plugin) for no measured gain. Ship V2's sentence alone.

- **The handback tool description**, if a future measurement still wants the V1 rewording, is
  `packages/core/src/tools.ts`, the `handbackTool`'s `description` field, lines 291-298 (the exact string patched
  for V1/V3 here is lines 32-33 of `packages/e2e/eval/fanout/world.ts`). Not recommended to ship on this evidence.
- **The Executor instructions sentence** (V2, recommended) has two real destinations, because this eval's fixture
  Executor (`profileExecutor`, `packages/core/test/recovery-kit.ts`) is not the one instructions ship to:
  - The production built-in Executor's instructions are the `INSTRUCTIONS` array in
    `packages/core/src/builtin-executor.ts`, lines 31-36. That text already has a handback-related line ("A message
    you are handed may be outside this ticket's work. Do not drop it silently: call `handback`...") that keeps the
    same topic framing this whole investigation found wrong; shipping V2 there means adding (or replacing that line
    with) a sentence naming stop, cancel, thanks and status questions by category, the same as the one tested here:
    "Stop, cancel, thanks and status questions belong to the Main Session: hand them back with handback, never
    answer them yourself."
  - Any other Executor plugin wired through `options.executors` supplies its own `agentProfile.instructions`
    (`plugin-sdk`'s `plugin.ts`, `agentProfile?(assignment): ExecutorAgentProfile`); this measurement says nothing
    about what such a plugin's own text should say, only that the sentence needs to reach whichever Executor's
    instructions the person is actually running (ADR 0011's point that an Executor plugin owns its own agent).
  - `EXECUTOR_INSTRUCTIONS` in `packages/core/src/messages.ts` (lines 31-32) is still dead code, unwired to any
    conversation, exactly as `ab-real.md` found; it is not one of the two places above and editing it alone would
    ship nothing.

## What this does not cover

- **One model, one provider.** Same as `ab-real.md`: `opencodex/anthropic2/claude-sonnet-5-5` for both Main and
  Executor, thinking `medium`. A different Executor model could read either wording differently, and this was not
  re-run against a second model or provider.
- **A tool-less Executor.** `profileExecutor`'s fixture Executor has only `report` and `handback`, no file or shell
  tool. V2's instructions sentence was tested on this fixture's `agentProfile`, not on the production built-in
  Executor's own `INSTRUCTIONS` text (see "what to ship" above): the wording that worked here is a recommendation
  for that file, not itself a measurement of it.
- **Scripted people, no Discord.** Every Ticket brief and every follow-up is the same fixed text `ab-real.md` used;
  no person, no messenger beyond the in-process fake. `~/.pivot/bot` and the live host were never touched: this run
  only reads `config.json`/`auth.json` through `@pivot/host`'s own loader, the same as the baseline and status
  evals.
- **n=6 per category per variant** (2 scenes x 3 repeats), same as the baseline. V2's and V3's 6/6 rows have Wilson
  intervals as wide as the baseline's own 0/6 and 6/6 rows (roughly 61-100%); the separation from baseline's 0/6 to
  V2's 6/6, identical across both scenes in every category, is the finding, not the point estimate's precision.
- **The turn cap** (3 Main, 3 Executor turns, same as baseline) was hit on most `new-ticket` and `status-or-thanks`
  runs across all three variants, the same pattern `ab-real.md` saw at baseline; the classifying tool call (whether
  `handback` was present) always landed before the cap in every run reported above, so the cap did not affect any
  outcome, only some of the trailing token totals.
- **A deterministic scorer, not a judge.** `classify.ts`/`score.ts` are entirely unchanged from `ab-real.md`; nothing
  about a variant's wording touches the scorer, and no model judged any transcript.
