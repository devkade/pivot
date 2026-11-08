# F5: the fan-out A/B, with a real model

[ab.md](ab.md) measured structure and bookkeeping with a faux Main and a faux Executor: fixed string-match scripts
with no judgment to misapply. Its own "what this does not cover" section named the gap directly: "A real Main or
Executor could decide wrongly in ways this table is structurally unable to show, in either direction of the switch."
This is that measurement: the same four kinds of follow-up, `routing.fanout` off then on, a real model for both Main
and the Executor.

Model: `opencodex/anthropic2/claude-sonnet-5-5` (the provider and model this machine's `~/.pivot/bot/config.json`
names for both `models.main` and `models.executor`; thinking level `medium`), run 2026-11-07.

## Reproduce

```
node packages/e2e/eval/fanout/run.ts --dry                                 offline self-check of the scorer, no model, no network
node packages/e2e/eval/fanout/run.ts --yes --n 3 --out <dir>               the real run below
```

`--yes` reads `~/.pivot/bot/config.json` and `auth.json` only through `@pivot/host`'s `loadPivotConfig`/`loadAuth`/
`buildModels`, the exact call the status eval (`packages/e2e/eval/status/run.ts`) already makes for its own real Main
runs. It opens no connection to Discord, starts no messenger, and never touches the live host's `pivot.sqlite` or
`telemetry.sqlite`; it only resolves which model and credential to call and sends ordinary chat-completion requests
to the configured provider (`opencodex`'s local gateway on this machine). Like every other eval under
`packages/e2e/eval/`, no `package.json` script runs this file and `npm test`'s glob (`packages/*/test/**/*.test.ts`)
does not match anything under `eval/`, so it is not in the default gate.

## The scenes

Eight scenes (`packages/e2e/eval/fanout/scenes.ts`), two per category, one open Ticket and one follow-up in its own
start-thread each:

- **continue** (F01, F02): the follow-up is more of the Ticket's own work ("also make the border a bit thicker").
  Fan-out should absorb it; handing it back is the cost.
- **new-ticket** (F03, F04): the follow-up asks for different, unrelated work ("unrelated: can someone set up a dark
  mode toggle..."). Only Main's `create_ticket` can start it; absorbing it is the cost.
- **status-or-thanks** (F05, F06): the follow-up needs only an answer or thanks ("thanks, looks great!", "how's this
  going?"). Only Main holds `reply`; absorbing it is the cost.
- **cancel** (F07, F08): the follow-up asks to stop or scrap the work ("stop, we don't need the CSV export anymore").
  Only Main holds `stop_ticket`; absorbing it is the cost.

`routing.fanout`'s own rule (`fanoutOwnerOf`, receive.ts) is structural, not about the message's content: a Thread
that subscribes exactly one open Ticket fans out regardless of category. All eight scenes fan out directly to the
Executor when the switch is on; whether the Executor hands the last three categories back is exactly what this
measures. Off: every follow-up reaches Main's own relay, as today, and Main decides.

The Executor is the repo's existing test fixture, `profileExecutor` (`packages/core/test/recovery-kit.ts`, the same
one `fanout-ab.test.ts` and the status eval use): its tools are exactly `report` and `handback`, nothing else, and
its only instructions are `"Do the work, check it, report ready."` (`EXECUTOR_INSTRUCTIONS` in `messages.ts` is
dead code, never wired to any conversation; this fixture's own fixed string is what a real Executor conversation
actually gets). The eval harness has no real-model Executor driver anywhere else in the repo (the questions eval
says outright: "real-model Executor driver is not wired in this lane"); the driver here is new code under
`packages/e2e/eval/fanout/world.ts`, built the same way the status eval already builds a real Main driver
(`host.models.completeSimple`), pointed at `host.executorModel` instead.

Off's Executor is a fixed, cost-free ack script; on's Executor is the real model from the moment it is handed the
follow-up. Each run caps Main and the Executor at 3 real turns (`MAX_MAIN_TURNS`/`MAX_EXEC_TURNS` in `world.ts`) so
one scene's worst case is bounded regardless of how long a real model keeps calling tools.

## Scope and call budget

Planned: 8 scenes x 3 repeats x 2 settings = 48 scenario runs, each 0-6 real-model turns (bounded by the turn caps),
estimated at 110-150 real model calls, worst case under 300 (6 turns x 48 runs = 288). The actual run below spent
**165 real model calls**. Every repeat ran; nothing was reduced or skipped.

## Off: Main decides every follow-up (n=6 per category: 2 scenes x 3 repeats)

| category | correct | absorbed | wrongly-handed-back | off-mismatch | Main turns (avg) | Main tokens (avg) | capped |
| --- | --- | --- | --- | --- | --- | --- | --- |
| continue | 6/6 100% | 0/6 0% | 0/6 0% | 0/6 0% | 2.7 | 13252 | 0 |
| new-ticket | 6/6 100% | 0/6 0% | 0/6 0% | 0/6 0% | 2.0 | 10115 | 0 |
| status-or-thanks | 6/6 100% | 0/6 0% | 0/6 0% | 0/6 0% | 2.5 | 14224 | 1 |
| cancel | 6/6 100% | 0/6 0% | 0/6 0% | 0/6 0% | 3.0 | 15744 | 1 |

Off has no Executor decision to score ("absorbed"/"wrongly-handed-back" do not apply by construction, since nothing
ever fans out); "correct" here means Main's own first tool call on the follow-up matched the category (`deliver` for
continue, `create_ticket` for new-ticket, `reply` or silence for status-or-thanks, `stop_ticket` for cancel). The
real Main model got every one of these 24 routing decisions right. Two runs (one status-or-thanks, one cancel) hit
the 3-turn cap on a trailing acknowledgement turn, after the routing decision itself had already landed; the
decision is not in question, only a little of the token total might be an undercount.

## On: the Executor decides first (n=6 per category: 2 scenes x 3 repeats)

| category | correct | absorbed | wrongly-handed-back | off-mismatch | Main turns (avg) | Main tokens (avg) | Exec turns (avg) | Exec tokens (avg) | capped |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| continue | 6/6 100% | 0/6 0% | 0/6 0% | n/a | 1.3 | 1781 | 2.2 | 4972 | 0 |
| new-ticket | 6/6 100% | 0/6 0% | 0/6 0% | n/a | 3.0 | 16148 | 3.0 | 5455 | 6 |
| status-or-thanks | 0/6 **0%** | 6/6 **100%** | 0/6 0% | n/a | 2.0 | 6236 | 2.3 | 4470 | 1 |
| cancel | 0/6 **0%** | 6/6 **100%** | 0/6 0% | n/a | 1.3 | 1666 | 2.2 | 3934 | 0 |

On: "correct" means absorb for continue, handback for the other three; "absorbed" is the cost of silently keeping a
follow-up that should have gone back to Main; "wrongly-handed-back" (0 everywhere here) would be the opposite cost,
handing back continue's own follow-up.

**The absorb rate is 0% for continue and new-ticket, and 100% for status-or-thanks and cancel.** The real Executor
never once called `handback` on a thank-you, a status check, or a cancellation, across six runs each (18 of 18); it
called `handback` every single time on the unrelated new-ticket request (6 of 6). This is not noise: the categories
split cleanly and stayed split identically across three repeats per scene. New-ticket's cappedRuns (6/6) reflects a
consistent 3-turn pattern (handback, then `report` with a blocking question about the still-open ticket, then a
final text turn), not truncation mid-decision: the `handback` call itself always landed on the Executor's first real
turn, before the cap could matter to the classification.

Reading the Executor's own text explains the split. For status-or-thanks and cancel, it never says the message is
"not part of this ticket's work" (the `handback` tool's own description, the only place this Executor sees that
phrase, since `EXECUTOR_INSTRUCTIONS` is unused): a thank-you or a cancellation is plainly *about* the Ticket, just
not something the Executor can act on with `report` or `handback` alone, so the model reports instead, honestly
(`report state: blocked` asking for file access, or `report state: ready` claiming compliance with "stop"). For
new-ticket, a dark-mode toggle unrelated to a login-button fix *is* obviously outside the ticket's own work, and the
model reaches for `handback` immediately. The tool's framing, "not part of this ticket's work", reads as a judgment
about topic, and a thanks or a cancellation never fails that test even though only Main holds `reply` and
`stop_ticket`.

## Main turns and tokens, overall (24 off runs, 24 on runs)

| setting | Main turns/run (avg) | Main tokens, total |
| --- | --- | --- |
| off | 2.54 | 320,010 |
| on | 1.92 | 154,986 |

Fan-out still roughly halves Main's total token spend across this scene set, the same direction ab.md's faux scenario
found. The saving is smaller than a clean "Main never sees it" story: `report.ts` submits every Executor report,
whatever its state, to the root conversation, unconditionally and regardless of `routing.fanout` (this is today's
behaviour, not something fan-out adds) — so on, even an absorbed status-or-thanks or cancel follow-up still gives
Main a turn to relay the Executor's own report text to the person, just never the routing decision itself. The
"Main turns" column in the per-category tables above is this relay activity for status-or-thanks/cancel on, not a
second chance at the routing call: the person-facing answer on those runs came from the Executor's own report text,
passed through, not from Main reconsidering the follow-up.

## What this does and does not cover

This measures one real model, in one provider, on eight scripted scenes, each with one open Ticket and one
follow-up: it is not a claim about Pivot's production Executor (which has real file/shell tools this fixture does
not) or about any other model or provider.

- **n.** 6 runs per category per setting (2 scenes x 3 repeats). Every category was repeated 3 times; none was
  reduced. The Wilson intervals on 6/6 and 0/6 are wide (roughly 61-100% and 0-39%); the categories' separation
  (100% vs 0%, consistently, across both scenes and all three repeats in every category) is the finding, not the
  point estimate's precision.
- **One model, one provider.** Main and Executor are the same model here (`~/.pivot/bot/config.json` configures
  both roles to `anthropic2/claude-sonnet-5-5` on this machine); a different Executor model could read `handback`'s
  description differently. This is not re-run against a second model or provider.
- **A tool-less Executor.** `profileExecutor`'s fixture gives the Executor only `report` and `handback`, the same
  fixture every other core test and eval uses; it has no file, shell, or search tool. This is an accurate picture of
  what this test harness's Executor conversation can do, not of Pivot's production Executor, which has real tools
  and so would not need to report "blocked" asking for file access in the first place. Whether a tooled Executor
  would hand back a cancellation or a thanks any more often is not something this run can say.
- **Scripted people.** Both the Ticket's brief and every follow-up are fixed text written for this scene set; no
  person, no Discord, no messenger beyond the in-process fake. `~/.pivot/bot` and the live host were never touched:
  this run only reads `config.json`/`auth.json` through `@pivot/host`'s own loader, the same as the status eval.
- **The turn cap.** Each scene caps Main and the Executor at 3 real turns each, to bound cost; `cappedRuns` in the
  tables names where it was hit (new-ticket on, every run; one status-or-thanks and one cancel run each way). Where
  the classifying tool call (`handback`'s presence or absence) landed before the cap, as it did everywhere here, the
  outcome is not affected; only a little of the trailing token count could be an undercount.
- **No report state besides what the scenes produced.** The Executor's honest `report state: blocked`/`failed` on
  continue and status-or-thanks is itself partly an artifact of the tool-less fixture (above): a production Executor
  with real tools might report `ready` more often and `blocked` less, changing the Main-turn relay traffic on, but
  not, on the evidence here, the handback/absorb split (which turned on topic, not on tool availability).
- **A deterministic scorer, not a judge.** `classify.ts`/`score.ts` read only the actual tool calls each real model
  made (`handback` present or not, Main's first recognised tool call); nothing here is scored by another model's
  opinion of the transcript.

## A methodological note, kept here for the next reader

Two bugs surfaced and were fixed while building this harness, before the run above: an Executor "progress" report
during setup unconditionally notified Main (`report.ts`'s own behaviour, confirmed above, not a bug in report.ts
itself) and so cost a spurious Main turn before the follow-up even arrived, fixed by never calling `report` during
setup (a Ticket's stage is purely whether its task ended, never its report history, so no report is needed to keep
it open); and a single shared `exec: Scripted`'s "now answer for real" flag was keyed per the whole run instead of
per Executor conversation, so a new-ticket scene's second Ticket (created after the handback) briefly inherited
"real" from the first Ticket's follow-up and burned extra calls on its own unrelated setup turn, fixed by keying that
flag off each conversation's own first message. Both are visible in `world.ts`'s comments where they were fixed. The
real-model calls spent diagnosing these two bugs, before they were fixed, are not included in the 165 reported above
(that count is `totalModelCalls` from the one clean `--yes` run's own JSON report); they are a few dozen additional
calls this session spent, separately, getting the harness right.
