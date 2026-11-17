# `create_ticket` is not an answer

Status: resolved
Type: task

**From:** Kade's point 1 — "`create_ticket` should not count as answering".

**Outcome (2026-11-17): a Ticket's ack suppresses nothing, on `main`.** Two commits, both on `main`, in this order:

1. `47a5a4e` (Ticket `0ca04c6a26f34c24`, `fix/main-answer-unified`) made "this Thread already got this run's text" the
   only suppression: the `triggerRef`/`answeredTriggers` set and `create_ticket`'s membership of `ANSWERED_BY_TOOL` were
   deleted, so an explanation and a Ticket's ack both posted, each in its own Thread.
2. `8caa427` ("core never posts a Main run's final text on its own", a later operator decision) removed the automatic
   answer path entirely: `packages/core/src/main-answer.ts`, its `afterRun` registration and the `pivot.main-answer` span
   are gone, and Main answers only by calling `reply`. The rule this issue asked for is superseded rather than undone: a
   Ticket's ack cannot silence a turn's text because no turn's text is posted automatically.

**Where the code is:** `main`. `grep -rn 'answeredTriggers\|ANSWERED_BY_TOOL' packages/core/src` is empty and
`packages/core/src/main-answer.ts` does not exist.

**Verified:** `47a5a4e` added `main-answer.test.ts` MA10 (create_ticket plus text posted ack and text, once each), MA11
(create_ticket with empty text posted only the ack), MA12 (a `reply` in the trigger's Thread posted once), MA13 (a Report
relay still landed in the Ticket's Thread), and recorded typecheck, `check:deps`, `check:stale-paths`, the affected unit
selection (557 tests, one failure that fails on `main` before it) and `s1a.e2e.test.ts`. `8caa427` replaced that file with
`packages/core/test/main-reply.test.ts` (MR1 a run that ends in text and calls nothing posts nothing, MR2 a `reply` posts
once, MR3 a Report relay answered with `reply` posts once, MR4 a turn that only opens a Ticket posts only the ack, MR5 a
messengerless source) — acceptance 1 and 2 below are MR2/MR4 — and recorded 1056 unit tests (1034 pass, 0 fail, 22 skip)
and the full e2e suite (132 pass, 0 fail). Acceptance 5 still holds: `s1a.e2e.test.ts:136` counts acks by `On it:`.

The acceptance and consequence notes below are kept as the record of what was asked and checked, not as remaining work.

## Problem

A Main run's final text is the answer to every addressed message of that run (`packages/core/src/main-answer.ts:1-18`).
But a run that opened a Ticket was treated as having answered the person, so the text was dropped:

- `packages/core/src/main-answer.ts:26` — `const ANSWERED_BY_TOOL = new Set(["reply", "create_ticket"])`; a
  `create_ticket` call adds its `triggerRef` to `answeredTriggers` (`:94-102`), which suppresses the post for that trigger
  (`:113`).
- The start notice goes to a *different* Thread: `create-ticket.ts:100-107` writes the ack Receipt into the Ticket's Start
  Thread (a Discord thread opened from the person's message, `extensions/messenger/src/index.ts:419-430`), while the
  person's message and the run's answer live in the source Thread (the channel). So `create_ticket` answered nothing in
  the Thread the person was reading.

Measured on pivot-dev on 2026-11-16: **12 of the 49 Discord Triggers received that day carried a final text that was
dropped**, against 11 on the previous count (Kade's measurement; not re-derived here). The text stays in Main's
conversation and is shown to nobody, so the turn looks answered.

The regression is in `packages/core/test/main-answer.test.ts:44` (MA3, "a run that answered with `reply`, or that created
a ticket, does not also send its closing text"): a test that pins the wrong rule.

## Decision

A run's final text is the answer, and **the only thing that suppresses it is a duplicate: this Thread already got this
run's text**. "Already got this run's text" means either the model called `reply` in that Thread, or this hook already
posted there in this run (so two places naming the same Thread post once). A Ticket's ack no longer counts, and the
`triggerRef`/`answeredTriggers` suppression is deleted.

Consequences, all of them intended:

- A person who both asks for work and is told something about it gets the explanation in the channel and the ack in the
  new thread. Two posts, two threads, one per surface.
- `reply` stays the explicit exception (another Thread, or something before the turn ends); see issue 05.
- `packages/core/prompts/main.md`'s letter paragraph must say this, since the model reads it: the branch already rewrites
  it.

## Acceptance

1. A run that calls `create_ticket` and ends with text posts both: the ack in the Ticket's Start Thread, the text in the
   source Thread. `main-answer.test.ts` MA3 is rewritten to assert both, and a companion test asserts a run that calls
   `create_ticket` and ends with **no** text posts only the ack.
2. A run that calls `reply` in a Thread and whose final text names the same Thread posts once; a run that calls `reply` in
   Thread A and also handles a message in Thread B posts in both. (`main-answer.test.ts` MA1, MA4 still hold.)
3. No reference to `answeredTriggers` or `create_ticket` in `ANSWERED_BY_TOOL` remains in `packages/core/src/`.
4. `packages/core/prompts/main.md` says the rule in one sentence, and the wording-hash pin moves in the same commit
   (`packages/core/test/prompt-files.test.ts`). Say in the commit message what was measured: the 12-of-49 figure, and one
   live Discord journey from `.agents/skills/verify-pivot` (`features/new-ticket.md`) showing the explanation and the ack
   in their two Threads.
5. `packages/e2e/test/messenger/s1a.e2e.test.ts` counts ack posts by `On it:` (line 136) and keeps passing.

## Dependencies

- No blockers.
- Issue 05 (one answer path) collapses the decider this issue edits into `answer.ts`; land 01 first so the rule is right
  before it moves.
- Issue 04 (remove the ack) makes the "ack in another Thread" half of the rule moot; that is fine, both must hold whether
  or not the ack exists.
