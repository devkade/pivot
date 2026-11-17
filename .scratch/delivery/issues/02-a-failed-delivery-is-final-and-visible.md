# A failed delivery is final, and someone can see it

Status: resolved
Type: task

**From:** Kade's points 4 and 5 — the 2000-character rejection "must be solved", and a person must not be left thinking an
answer arrived.

**Outcome (2026-11-17): implemented by `264f83d` and on `main`** (Ticket `fd7b113d346be216`, `fix/answer-delivery`, merged
as `b0c3477`). All five changes landed: the Receipt's `failed` state with `lastError`
(`packages/core/src/docs.ts`, `ReceiptState`), `endFailedReceipt` at `OUTBOX_MAX_ATTEMPTS` under the
`receipt:<messageId>` lock (`packages/core/src/outbox.ts:102-125`, ids kept in `outbox.failed`), `error`/`final` on the
`receipt` event and the bounded one-line `pivot: receipt … attempts=8 error=… final` lifecycle line
(`packages/host/src/lifecycle-log.ts:24`), one `core/answer-not-delivered:<messageId>` health entry per failed Receipt
(`packages/core/src/read.ts:130`), and `failedReceipts` in `npm run status` (`packages/core/src/status.ts:60`, `:103`).

**Where the code is:** `main`.

**Verified:** `packages/core/test/recovery/recovery-outbox.test.ts` — the sweeper ends an unsendable Receipt as `failed` at
8 attempts and it leaves the outbox index so it is never retried (:100-103); the terminal event carries
`result: "failed", attempts: 8, error: "fake messenger: send failed", final: true` (:108); every failed attempt carries the
reason (:111); the health entry reads `answer not delivered: thread fake:channel, 5 chars, last error fake messenger: send
failed` (:119); `gone` is final and leaves the outbox index (:50-59). `packages/host/test/lifecycle-log.test.ts` and
`packages/host/test/status.test.ts` came with the same commit, and it recorded typecheck, `check:deps`,
`check:stale-paths` and the affected unit selection (654 tests: 652 pass, 1 skipped, one load-induced timeout that passes
alone). **Acceptance 6 — the live journey with the bot's Send Messages permission denied — was not run; it is untested.**
Acceptance 3's boundary rejection is `docs.ts`'s state read; acceptance 4's 40k-character message bound is asserted in
`recovery-outbox.test.ts`, not against a real Discord error body.

## Problem

A Receipt has three states, and "I gave up" is not one of them:

- `packages/core/src/docs.ts:91` — `status: "pending" | "sent" | "gone"`.
- `packages/core/src/recovery.ts:16` — `OUTBOX_MAX_ATTEMPTS = 8`; `:118-121` — when `receipt.attempts >= 8` the sweeper
  counts it in `stuck` and **leaves it `pending` for ever** (`SweepCounts` is `{ sent, gone, stuck }`, `:98`).
- `packages/core/src/outbox.ts:53-62` — a `ChannelAPI.send` that throws is recorded only as a span status
  (`SendFailed` + the message); the Receipt's own record keeps no error. `:79` emits `receipt` with `result: "failed"`,
  which reads as transient.
- `packages/core/src/read.ts:121-129` — the health board carries `core/main-compaction` and one entry per waiting Executor;
  nothing about the outbox.
- `packages/core/src/status.ts:79-88` — `npm run status` lists pending Receipts (`attempts`, `lastAttemptAt`) and never
  says "this one is dead".

So the end state of a permanently rejected answer is a `pending` Receipt nobody will retry (the sweeper skips it because
of the attempt cap), no error text anywhere but a span, and a Main Session that believes it answered. On 2026-11-12 that
shape hid a lost result for a day (`.scratch/bugs/2026-11-12-result-never-reaches-the-thread.md`).

## Change

1. **The Receipt gains `failed`** as a terminal state (`docs.ts:91`), with `lastError: string` — the Channel's own last
   words, not a Pivot paraphrase. Every reader of `ReceiptStatus` is reviewed, not just widened: `packages/core/src/api.ts`
   (`Receipt.status`), `status.ts`, `watchdogs.ts:52` (`ReceiptSnapshot`), `outbox.ts:toReceipt`, the console.
2. **Out of attempts ends it**: the sweeper calls one `endFailedReceipt` (in `outbox.ts`, under the same
   `receipt:<messageId>` lock) which sets `failed`, removes the id from `outbox.pending`, keeps the last N failed ids in
   `outbox.failed`, and emits the terminal event.
3. **The event says it is final and carries the error**: `PivotEvent` `receipt` gains `error?: string` and `final?: true`
   (`events.ts:20-23`), and `packages/host/src/lifecycle-log.ts:21` prints
   `pivot: receipt failed … attempts=N error=<one line, bounded> final`. The bound and the whitespace flattening matter:
   a Channel error can carry the platform's JSON, and the line carries no message text.
4. **Main sees its own undelivered answer**: one health-board entry per failed Receipt, key
   `core/answer-not-delivered:<messageId>`, status `degraded`, detail naming the Thread, the character count and the last
   error — so `read_health` (`packages/core/src/tools.ts`, `packages/core/src/read.ts:121-129`) answers "did my answer
   land?" and Main can say it again with `reply`.
5. **A person sees it too, where they can**: `npm run status` gains `failedReceipts` (messageId, thread, chars, attempts,
   lastError). Nothing is posted into the Thread — a broken Channel cannot post — so the Thread stays quiet and the report
   is for Main and for Kade.

## Acceptance

1. A fake Channel that always throws: after the 8th attempt the Receipt is `failed`, absent from `outbox.pending`, listed
   once in `status.failedReceipts` with `lastError`, and named by exactly one `core/answer-not-delivered:<messageId>`
   health entry. Before the 8th attempt it is still `pending` and absent from both.
2. A Channel that throws twice and succeeds on the third attempt ends `sent`, never appears in `failedReceipts`, and
   leaves no health entry.
3. `docs.ts` rejects an unknown status at the boundary; a Receipt that is `failed` is never re-attempted by the sweeper nor
   by a restart (`sweepOutbox` counts it in `failed`, not `sent`/`gone`).
4. The lifecycle line for the terminal event carries the Channel's error text, flattened to one line and bounded, and the
   line still carries no message text (a test asserts a 40k-character message does not appear).
5. A `gone` Thread stays `gone`: it is not a failure, nothing is retried, and no health entry is raised for it. (Prove it,
   since `404` and "gone" share the error path in `extensions/messenger/src/rest.ts:74-83`.)
6. One live journey: deny the messenger permission to post in a test channel (`verify-pivot`'s `new-ticket.md` flow with
   the bot's Send Messages removed), and show the health board entry, the `final` lifecycle line and the failed Receipt.

## Dependencies

- No blockers.
- Issue 04 (remove the ack) waits for this: the ack is the only Receipt a person can currently watch, so the failed path
  must be visible before the start goes quiet.
- Issue 03 (splitting) makes attempt 8 rarer but not impossible; partial chunk failure is the path it is most likely to
  be reached by, so this issue is what makes chunking safe to ship.

## Open questions

- Should `gone` also reach Main (`core/thread-gone`)? A deleted Thread means the person cannot read that Thread any more,
  so there is nothing to re-say; leaving it out is deliberate but say so in the code comment.
