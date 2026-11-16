# Design: make core's crash kits assert what the e2e SIGKILL tests assert

Status: draft for adversarial review (2026-11-16, branch ci-rules at 5ae00b8).

## Goal

The e2e SIGKILL suites cost most of e2e's time. 66 kill tests remain after the deletions in a17b141 and 5ae00b8: 18 run
before a merge (packages/e2e/test/kill-set.ts), the rest only nightly. A refuting review (.scratch/ci-rules/delete-check.md)
found that for most of them core already crashes at the same failpoint in the same story, but asserts less. If core's crash
kits assert the same things, the soak-only e2e kill tests can be deleted and part of the merge set can move to core,
without losing a check. Only test code changes; packages/core/src does not.

## What core misses today (from delete-check.md)

| Gap | e2e has it in | Core today |
|---|---|---|
| G1 quiet reopen: after Recovery settles, one more clean open changes no platform post, no core read, starts and delivers nothing, makes no model call | `recoverTwice` (recovery/harness.ts:140) | recovery-points.test.ts:47 only |
| G2 exact posts: per thread exact bot texts, nothing in the home channel | each suite's assertions.ts | assertRecovered counts ack/result in one thread; stop and attention crash tests never read posts |
| G3 Main dedupe: no Trigger or Report card twice in one Main model call; card counts | `assertMain`, recovery/assertions.ts | none |
| G4 per-open facts: which open started or delivered; at most one start per Assignment per open | process tags in events.jsonl | follow-recovery counts starts before the crash only |
| G5 catch-up after a crash: a message posted while the host is down is caught up and acted on | CP-D1, KF12, KS6, KS7, KA10 | none (`setConnected`/emit-before-start unused in core tests) |
| G6 a crash inside an external Executor's start/deliver/stop after its effect landed | X2, X3, X6 | none (`ext.*` is not a core failpoint) |

## Data shape

One snapshot per open, taken when the open is idle:

```ts
interface OpenSnapshot {
  readonly posts: ReadonlyMap<string, readonly string[]>; // thread key -> bot texts in order, home channel included
  readonly reads: { ticket: unknown; periods: unknown; receipts: unknown; openTickets: unknown }; // core.read / probe results
  readonly counters: { starts: number; deliveries: number; stops: number; mainCalls: number; execCalls: number };
}
```

Each open of a crash story appends one snapshot: [crashed open, recovery open, quiet reopen]. G1 compares the last two
(equal posts and reads, zero counter deltas). G4 reads counter deltas between consecutive snapshots ("the recovery open
delivered", "the crashed open never started X", "starts per Assignment per open <= 1"). G2 and G3 read the last
snapshot and the Main faux call log.

## Phase 1: shared checks in packages/core/test/recovery-kit.ts

- `snapshot(started, messenger, executor)` builds an OpenSnapshot.
- `assertQuietReopen(recovered)`: snapshot, `recovered.reopen()` (clean stop, `messenger.restart()`, open the same
  storage), wait idle, snapshot, assert equal and zero deltas. No crash on this open: after Recovery settled nothing is in
  flight, so a crash here is the clean case plus Durable's WAL guarantee.
- `assertPosts(messenger, expected)`: exact per-thread texts, nothing in the home channel.
- `assertMainNoDuplicates(main)`: per Main faux call, each Trigger and Report card appears once; card counts.
- `assertRecovered` calls all of them, so every recovery-points.test.ts row gets them.

## Phase 2: apply per kit

- follow-kit `crashFollowUp`: quiet reopen; exact posts; deliveries === 0 for resume and link; the Executor lane is
  unsealed at each resume start; FR3 `deliveries >= 1` becomes `=== 1`; FR13 checks the result lands in the attached thread.
- stop-kit `playCrash`: exact posts (one confirmation, one ack, results); the full period shape (the first period stays
  completed); QX7 bounds `extension.start` for Assignment 2; QX1 and QX4 add the resume variant; a new variant stops through
  Main's `stop_ticket` tool call instead of `core.stop`.
- attention-kit `crashed`: `assertAnsweredOnce` also for the ask and block variants; the relay's status line; quiet reopen
  for QR4 to QR6.
- compaction CR1, CR2: after the crash, OLD:invoice resumes C once, the status reply is posted, health reads ok.

## Phase 3: new core tests

- G5, four tests: crash, then emit on the restarted fake before reopen (the fake records it; the extension catches up from
  its cursors on start): a follow-up (KF12), a new ask in a stopped thread (KS6), an answer (KA10), a stop (KS7).
- G6, three tests: a fake external Executor whose start, deliver or stop records its effect, then triggers the crash
  (storage rejects every later commit, as crashAt does); reopen; assert the effect is not duplicated by number or key and
  the Ticket converges (X2, X3, X6).

## Phase 4: prove, then delete

- Mutation check: the 12 recovery mutations used on 2026-11-16 (receive dedupe off, outbox drops earlierAttemptAt, settle
  does not seal, Recovery skips stop/latch abort/drive/start/retry, report dedupe off, reply recreates the Receipt, gone is
  not final, deliveries driven every time) plus mutations aimed at G1 to G6. Every mutation an e2e kill test catches must
  also fail a core test.
- Rerun the refuting review per suite; delete each e2e kill test whose verdict turns to confirmed.
- Expected: most soak-only kill tests deleted, the merge set shrinks to what only a real process shows. Not measured.

## Costs and risks

- Core crash tests get one more open each (MemoryStorage, assumed tens of ms). Not measured.
- Exact post counts could flake on timing between the fake and the core; each phase runs its tests 10 times.
- The crash/Recovery layer only runs when period files change (scripts/affected.ts), so commit-time cost barely moves.
