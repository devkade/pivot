# Remove the "On it: …" start ack

Status: ready-for-human
Type: task
Blocked by: 02

**From:** Kade's point 2 — "the 'On it: …' ack is effectively unnecessary and can go".

**Unblocked (2026-11-17):** issue 02 is resolved and on `main` (`264f83d`, merge `b0c3477`), so a failed delivery now ends
visibly and the ack is no longer the only Receipt a person can watch. The blocker line above is history.

**Waiting on Kade, one decision.** The Watchdog's "a Ticket's start notice never went out" finding is the only real
dependency on the ack's identity: `extensions/watchdog/src/watchdog.ts:76` reads `receipt("ack:<ticketId>")` for every open
Ticket and `:91` passes those receipts to `detectPendingReceipts` with `ACK_MESSAGE_PREFIX = "ack:"`
(`extensions/watchdog/src/reader.ts:2`). Delete that finding, or repoint it at **any** Receipt still `pending` past its
backoff budget — which needs one new read (a list of pending Receipts) and would keep attempts 1-7 visible, since issue 02
only surfaces the final failure. The recommendation in the Decision below stands: repoint. Nothing else in the issue needs
a person; the rest is mechanical and the file list below is still accurate.

**Where the code is:** nothing of this change is written anywhere. The ack is on `main`: `ackText`
(`packages/core/src/messages.ts:45`), `ackMessageId` (`packages/core/src/ids.ts:57`), the ack Receipt and its two re-deliveries
(`packages/core/src/create-ticket.ts:100-107`, `:141`, `:205`), and the tests and `verify-pivot` skill lines listed below
still count `On it:`.

## Decided 2026-11-20 (Kade)

The branch `fix/no-start-ack` (WIP, 2026-11-17, 77 commits behind) is kept as design reference only; the work is
rebuilt on current `main`. Four calls, made with today's `main` in view (a `note` in `progress`, a heartbeat every 15
minutes, a thread named in the person's language, core never posting a Main run's text):

1. **The start is Main's sentence, with the core as a safety net.** After `create_ticket`, Main says one line in the
   person's language in the new thread (`reply`), which is nearly free: it is already mid-turn. `main.md`'s "Do not tell
   the person that new work has started" is replaced by that instruction. The held opening line stays as the safety net
   for a Main turn that answers nothing (the 2026-11-19 loop, bug
   [2026-11-19-main-loops-and-a-report-never-lands](../../bugs/2026-11-19-main-loops-and-a-report-never-lands.md)): it is
   still the branch's held Receipt, dropped as soon as the thread has any post, sent by the core after the delay.
2. **The Ticket id is not shown** in normal traffic: Main names the Ticket by its title (`main.md` already says to), and
   `npm run status` and the page carry the id. Only the fallback line carries it.
3. **The Watchdog's "start notice never went out" finding is deleted** with its tests. Watching every pending Receipt
   belongs to the Sidecar redesign: a new item in
   [watchdog/01](../../watchdog/issues/01-no-turn-limit-and-who-stops-a-runaway.md). Building the new read into the
   in-process extension, which `structure/14` deletes, would be thrown away.
4. **The fallback waits 60 seconds** (`OPEN_NOTICE_DELAY_MS`), kept as a constant: a normal Main turn took about 30 s on
   the verify host, and a wall-clock threshold a person thinks in is the one kind of duration AGENTS.md allows as a
   tunable; as a constant here.

Wording the model reads moves with 1, so its pins move in the same commit: `prompts/main.md` (the start line replaces
"do not tell"), and `messages.ts`'s fallback text. Nothing in `cards.md`.

## Problem

Every Ticket posts one message that says nothing a person did not already know:

- `packages/core/src/messages.ts:44-46` — `ackText(displayId, title)` returns `On it: <title> (ticket <displayId>)`.
- `packages/core/src/create-ticket.ts:100-107` — the same commit that creates the Ticket writes an ack Receipt into the
  Ticket's Start Thread; `:141` and `:205` deliver it again for a repeated `create_ticket`. The title repeats the person's
  own request, so the message carries one fact the person does not have: the Ticket id.
- For a source with no messenger the same text is recorded in Main's conversation only (`create-ticket.ts:44`, `:64`).
- The message is the only thing standing between "a Thread appeared" and "the result" — unless the Executor sends a
  heartbeat, which it does only through its own `progress` tool (`packages/core/src/progress.ts:29-70`), throttled to one
  per 3 minutes (`PROGRESS_RELAY_INTERVAL_MS`, `:15`).

## Decision

Remove it: `ackText`, the ack Receipt, `ackMessageId`, the title echo. A person's evidence that Pivot took the request is
the 👀 reaction on their message (best effort, `extensions/messenger/src/index.ts:271-278`) and the Thread opened from that
message (`openThread`, `:419-430`). That is what "seen" means; a message repeating the request back is ceremony.

### What a person sees then

| Moment | Today | After |
|---|---|---|
| Message taken in | 👀 | 👀 |
| Ticket created | New Thread named after the request + `On it: … (ticket …)` | New Thread named after the request, no post |
| Executor works | heartbeats (≥3 min apart, only when the step changes) | unchanged |
| Ticket ends | the result | the result |
| Delivery fails | ack + silence, Receipt pending for ever | nothing in the Thread, and issue 02's health entry + `final` lifecycle line |

**The risk of a silent start**, named: a request whose first heartbeat is 3+ minutes away looks ignored, and a person may
ask again (two Tickets for one request — the duplicate-admission rules catch identical briefs, but only for the same
trigger). Two mitigations, in order of cheapness:

- **(A) nothing, as decided.** The Thread appearing on the message is the receipt. Recommendation: take this.
- **(B) the Ticket id in the Thread's name.** `openThread(trigger, title)` already names the Thread from the title
  (`extensions/messenger/src/index.ts:426-427`); appending `[<displayId>]` when it fits in Discord's 100-character name
  keeps the one fact the ack carried, with no post. Cost: names get long; the id is truncated away for long titles.
- **(C) a first heartbeat instead of an ack.** Tell the Executor to send one `progress` line before its first tool call.
  That is an ack that says something ("reading the repo", "running tests") but it changes prompt text (hash-pinned) and
  makes the first minute chattier. Not recommended now.

Keep **(A)** unless Kade says the id must still reach the person — that is the open question in `spec.md`.

## What has to change

Core:
- `packages/core/src/messages.ts:44-46` — delete `ackText`; `create-ticket.ts:64` loses its messengerless half (the
  `[ticket … created …]` line keeps the id and the title, which is what Main reads).
- `packages/core/src/create-ticket.ts:100-107`, `:141`, `:205`, and the `ackMessageId` import (`:18`).
- `packages/core/src/ids.ts:57-59` — delete `ackMessageId`.
- `packages/core/src/read.ts` / `status.ts` need no change: the ack was an ordinary Receipt.

Watchdog (the only real dependency on the ack's identity):
- `extensions/watchdog/src/reader.ts:1-2` (`ACK_MESSAGE_PREFIX`), `extensions/watchdog/src/watchdog.ts:74-91` — the
  "a Ticket's start notice never went out" finding has nothing to watch. **Decide: delete the finding, or repoint it.**
  Recommendation: repoint it at *any* Receipt still `pending` past its backoff budget (which needs one new read: a list of
  pending Receipts, `core.read({ kind: "receipts" })`). Deleting it would leave attempts 1-7 invisible — issue 02 only
  surfaces the final failure.

Tests (assert the ack, so they must assert the new reality):
- `packages/core/test/messengerless.test.ts:29` (the acknowledgement text Main sees) — rewrite; `:36` (no ack Receipt) stays.
- `packages/core/test/builtin-executor.test.ts:66` — stays (asserts no ack Receipt; now trivially true; keep as a guard).
- `packages/core/test/recovery/recovery-terminal.test.ts:111`, `packages/core/test/recovery/concurrent-recovery.test.ts:133`,
  `packages/core/test/recovery/follow-recovery.test.ts:53`, `packages/core/test/concurrent-kit.ts:297`, `:312`,
  `packages/core/test/recovery-kit.ts:202`, `:252`, `packages/core/test/concurrent-flow.test.ts:50`, `:157` — each counts
  `On it:` posts; make them count the first post of the Thread (a heartbeat or the result) or assert "exactly one Thread,
  no start post".
- `packages/e2e/test/messenger/s1a.e2e.test.ts:136`, `packages/e2e/test/recovery/assertions.ts:8` (`ACK_PREFIX`),
  `packages/e2e/test/recovery/child.ts:482`, `packages/e2e/test/stop/assertions.ts:164`, `packages/e2e/test/s3.e2e.test.ts:132`.
- `packages/e2e/test/watchdog/child.ts:287`, `:325`, `packages/e2e/test/watchdog/watchdog.e2e.test.ts:343-358` — these
  drive the ack-Receipt finding, so they move with the watchdog decision above.

Verify skill (the ack is currently how a run learns the Ticket id and where the result starts):
- `.agents/skills/verify-pivot/SKILL.md:8`, `:71` (the `wait-for.sh '^On it: …'` line, which yields `TICKET` and `ACK_ID`),
  `:102`; `features/README.md:7`, `:28`, `:34`; `features/new-ticket.md:3`, `:24`, `:29`;
  `features/follow-up-and-resume.md:23`, `:24`; `features/restart-recovery.md:25`, `:27`;
  `features/status-reply.md:23`; `features/stop.md:23`; `scripts/ack.test.ts` (whole file).
- Replacement drive, to write down in `SKILL.md`: the Thread's id **is** the person's message id, so the anchor is `$MID`;
  the Ticket id comes from `npm --prefix "$REPO" run --silent status -w @pivot/host` (newest open Ticket), which
  `scripts/wait-ticket.sh` already reads for the stage. `wait-ticket.sh` keeps its arguments but the third becomes `$MID`
  (or is dropped in favour of it).

## Acceptance

1. Creating a Ticket posts nothing into the Start Thread; the Thread exists, named after the title. Asserted in a core
   test with the fake messenger (no post between the Trigger and the first heartbeat or result) and in `s1a.e2e.test.ts`.
2. No `ackText`, `ackMessageId` or `ACK_MESSAGE_PREFIX` remains; `grep -rn "On it:" packages extensions scripts` is empty.
3. A Ticket whose send fails is still visible: issue 02's health entry and `pivot: receipt failed … final` line show for
   the *result*, which is now the only Receipt a Ticket thread has.
4. The watchdog decision is recorded in code: either the finding is gone with its tests, or it reads pending Receipts and
   a test proves an ack-less Ticket with a stuck result Receipt raises it.
5. One live `verify-pivot` run of `features/new-ticket.md`, rewritten to anchor on `$MID` and to take the Ticket id from
   `status`, passes: 👀, one Thread, no start post, the result, one `pivot.outbox.send` with `result: sent`, and
   `evidence/work/<ticket>/`.
6. `packages/core/prompts/cards.md` is untouched (the ack was never prompt text); the wording hashes move only if the
   Executor prompt is touched for option (C), which is not recommended.

## Dependencies

- **Blocked by issue 02**: the ack is the only Receipt a person can currently watch and the only one the watchdog watches.
  Removing it before a failed delivery is visible turns a noisy start into a silent system.
- Interacts with issue 01 (a run's text goes to the source Thread, not the Ticket's): the two posts that used to look like
  "ack then explanation" become "explanation in the channel, result in the thread".
- Interacts with issue 05: the decider must stop minting an answer Receipt for a newly created Ticket — which is exactly
  what 01 does — and lose the ack writer.
