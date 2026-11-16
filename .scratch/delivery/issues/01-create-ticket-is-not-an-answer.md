# `create_ticket` is not an answer

Status: ready-for-agent
Type: task

**From:** Kade's point 1 — "`create_ticket` should not count as answering".
**In flight:** Ticket `0ca04c6a26f34c24` (`fix/main-answer-unified`) implements this. This issue is the record and the
acceptance; check its branch before starting anything.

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
