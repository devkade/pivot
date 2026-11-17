# One answer path, with `reply` as the explicit exception

Status: ready-for-agent
Type: task
Blocked by: 04

**From:** Kade's point 3 — "the answer path should be unified".

**Update (2026-11-17): the target shrank to one writer.** `8caa427` ("core never posts a Main run's final text on its
own", on `main`) deleted `packages/core/src/main-answer.ts` and its `afterRun` registration, so the four deciders in the
table below are two:

- `packages/core/src/tools.ts:115` — Main's `reply` call, keyed per call by issue 06 (`tool:<taskId>:<callId>`).
- `packages/core/src/create-ticket.ts:100-107` — the ack writer, keyed `ack:<ticketId>`, which issue 04 removes.

Issue 01 is resolved (`47a5a4e`, then superseded by `8caa427`), so the blocker line names 04 only.

**Where the code is:** the deletion is on `main`; no branch carries the rest. `grep -rn "api.reply({" packages/core/src`
already lists `tools.ts` alone, so acceptance 5's guard would pass today and would keep passing once 04 removes the ack —
it is a check to add, not a change to make.

**What is left:** land 04 (the ack writer and its Receipt, plus the Watchdog decision), then say in one place that `reply`
is the only writer. The `answer.ts` module, `placesOwed` and the six-row matrix in **Target shape** describe the automatic
answer path this issue was written to unify, and that path no longer exists — acceptance 1-4 and 6 must be rewritten to
the current shape (a cell for a run that ends in text and calls nothing posting nothing, a Report relay answered by
`reply`, and the guard) rather than implemented as written.

## Problem

The write is already one path. The **decision** is four, and each copy drifts on its own:

| Where | Decides | Key |
|---|---|---|
| `packages/core/src/main-answer.ts:90-122` | which Threads owe the run's final text | `main-answer:<triggerId>`, `main-answer:report:<ticketId>:<seq>` (`:55`, `:65`) |
| `packages/core/src/create-ticket.ts:100-107` | that a new Ticket owes a start notice | `ack:<ticketId>` |
| `packages/core/src/tools.ts:113-120` | that a `reply` call owes a post | `tool:<taskId>` (fixed per call in issue 06) |
| `packages/core/src/report.ts` | that a ready/failed Report owes nothing itself; it relays a card and `main-answer.ts` decides | — |

The cost is visible in the history: the reply guard (`6ad1af2`) existed only because the final-text rule was not trusted;
`1501745` removed it, and the 2026-11-12 bug (`.scratch/bugs/2026-11-12-result-never-reaches-the-thread.md`) came from the
relay case not being in the set; `create_ticket` was in `ANSWERED_BY_TOOL` for a reason that turned out to be false
(issue 01). Each fix patched one of the four.

Two smaller consequences of the split: the duplicate rule is expressed twice (a Thread the model posted in, and a
triggerRef that was "answered"), and there is no one place to answer "what does this run still owe?" — which is also what
a person debugging a lost answer wants.

## Target shape

One module, `packages/core/src/answer.ts`, and one rule:

```ts
// Every place one finished run owes text, and nothing else. `entries` is the run as Durable recorded it.
export function placesOwed(input: { entries: readonly EntryRecord[]; text: string }): readonly Place[];

// The only automatic answer: posts this run's text once per place that did not already get it.
export function answerRun(rt: Runtime, run: RunSummary, api: HookApi, context: Context): Promise<void>;
```

- `Place` = `{ threadKey, key, attribute }`, `key` derived from the identity of the place (`main-answer:<triggerId>`,
  `main-answer:report:<ticketId>:<seq>`), so a replay or a Recovery posts nothing twice.
- `answerRun` is the only caller of `api.reply` for automatic answers. The `afterRun` hook in `main-answer.ts` becomes a
  thin registration that calls it (and keeps the "runs after the answer is committed, never in `onYield`" comment, which is
  the reason the hook exists at all).
- The rules in one table inside `answer.ts`, each a row with a test:
  1. empty final text → nothing (silence is a choice);
  2. every addressed message of the run with a messenger → its Thread;
  3. every Report relay whose card names a Thread and whose state is not `progress`/`idle` → that Thread;
  4. an unaddressed message, or a source with no messenger → nothing (the text stays in Main's conversation);
  5. a place this run already posted in (a `reply` call in that Thread, or an earlier place in this loop with the same
     Thread) → skipped, because it is a duplicate, not because a tool "answered";
  6. a Ticket a run created is **not** a place (issue 01), and no start notice is minted anywhere (issue 04).
- **`reply` stays the explicit exception**: the model calling the same write directly, for another Thread, two people
  answered differently, or something sent before the turn ends. It is documented as such in `packages/core/prompts/main.md`
  and `cards.md` (`## answer-channel`), and it is keyed per call (`tool:<taskId>:<callId>`, issue 06), never per run.
- `report.ts` keeps relaying; it never posts.
- Guard against regression in the shape, not just the behaviour: a check in the style of `scripts/contract-coverage.test.ts`
  that the only non-test callers of `api.reply` are `answer.ts` and `tools.ts` (the exception), so a fifth writer cannot
  appear quietly.

## Acceptance

1. A matrix test (`packages/core/test/answer.test.ts`), one case per row above, with the same fake messenger the MA suite
   uses: for each, exactly the expected posts and the expected `pivot.main-answer` spans, no duplicates.
2. The existing `main-answer.test.ts` cases MA1-MA9 keep their meaning, renamed to point at `answer.ts`; MA3 becomes
   "creating a Ticket does not suppress the text" (issue 01).
3. Two addressed messages in one run, one already answered by `reply`: two posts, and the one `reply` wrote is not
   repeated. One message handled twice in one run (a redelivered Trigger) posts once.
4. A Report relay and the source message naming the **same** Thread posts once (the case that produced two writers).
5. `grep -rn "api.reply({" packages/core/src` lists `answer.ts` and `tools.ts` only; the guard test fails if a third
   appears.
6. A Recovery that runs the hook again after a crash posts nothing (the existing key-based test, kept).
7. `packages/core/src/main-answer.ts` is either gone (logic in `answer.ts`, hook registered there) or a registration plus
   its header comment; say which in the commit message.

## Dependencies

- **Blocked by 01**: the rule the module encodes is the one issue 01 sets ("only a duplicate suppresses"); moving the code
  before the rule is right would move the bug.
- **Blocked by 04**: until the ack writer is gone, `create-ticket.ts` is a second writer with its own key and its own
  thread, and "one place" would be a lie.
- Independent of 02 and 03: the Receipt, the outbox and the split are below this seam and unchanged by it.
- Relates to issue 06: the exception's key is fixed there; 05 must not re-introduce a run-scoped key for `reply`.

## Open questions

- Should a run's text that finds **no** place (every Thread already answered) be recorded as such for `read_health`? It is
  not a failure, so no entry; but the debug path "why did my turn post nothing?" is a `pivot.main-answer` span with zero
  attributes. Cheaper: one span per run with `places=N`, `posted=N`.
