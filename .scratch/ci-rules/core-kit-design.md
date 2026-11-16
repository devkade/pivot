# Design: make core's crash kits assert what the e2e SIGKILL tests assert

Status: reviewed (2026-11-16). The draft below the "Review" section is kept as written; the Review section overrides it.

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

## Review (interrogate, 2026-11-16)

Three adversaries (opus, glm-5.3-flash, deepseek-v4.1-flash), each in its own worktree (pivot-intg-1..3), tried to break the
draft with runs. Every finding below was rerun by the reviewer and reproduced. Probes stay in those worktrees.

### Verified findings, merged by root cause

1. **"Wait idle" is undefined, so the quiet-reopen verdict depends on when you sample.** pivot-intg-1
   `intg1-quiet.test.ts`: after a crash at settle.before-seal the quiet reopen makes one Main model call (pass 28, fail 1,
   10 of 10 runs); `intg1-settle.test.ts` shows 0 calls at the reopen and 1 after 300 ms. pivot-intg-3 `probe-g1c.test.ts`:
   `probe.mainIdle()` plus no pending Receipts is not the end of a follow story (posts 2 then 4, Main calls 3 then 7). With a
   real quiescence wait the follow and stop rows show zero deltas. Open: whether the settle.before-seal call is the same race
   or a Main turn that only the next open finishes (a core bug); not yet decided.
2. **The snapshot counters are not comparable across opens.** `startPivot` (kit.ts:270) builds a new faux provider per open,
   so `mainFaux/execFaux.state.callCount` restart at 0 while the executor arrays accumulate (pivot-intg-1 F5,
   pivot-intg-3 `probe-g1.test.ts`: execFauxCalls 1 then 0 on a quiet reopen). The cumulative source is the shared `Scripted`.
3. **G3 has no data source.** `scripted()` (kit.ts:88) keeps only the last message of each Main call; calls hold 2, 5, 7 and 9
   messages (pivot-intg-2 G3). A duplicate card mid-conversation is invisible.
4. **`reopen()` does not stop the previous open, and one caller stubs it.** Calling it on a live open throws
   "Task 49 is already terminal" (pivot-intg-2 G1a); recovery-points.test.ts:97 builds `reopen: () => Promise.reject(new Error("not used"))`,
   so calling the quiet reopen from every `assertRecovered` fails that row (pivot-intg-1 F4).
5. **FR3 `deliveries === 1` is red on correct code.** A crash at deliver.after-handoff ends with two deliveries of the same key
   and two starts of Assignment 1 (pivot-intg-2 P2a, pivot-intg-3 `probe-fr3.test.ts`). Re-invoking with the same key is the
   at-least-once contract; the check is "one distinct key". The same holds for G6: core calls `extension.start` twice for
   one number (`probe-g6.test.ts`), so "not duplicated" can only mean "no new number or key". Mutation M12 (drive every time)
   produces the same shape as correct code and cannot be a gate.
6. **FR13's "result lands in the attached thread" is not what core does on the fake stack.** Core: RESULT2 is posted in the
   start thread, the attached thread holds only "on it" (pivot-intg-2 P2b). The real host posts it to the attached thread and
   KF13 passes. Until that divergence is explained, KF13 is the only check of result routing to an attached thread.
7. **Some e2e checks have no core counterpart at all.** The fake `openThread` records a replayed call once, so K-C1's "the replay
   got existing" is invisible (pivot-intg-3 PROBE_OT); "printed: hi" in core is a literal the test supplies. The draft's
   gap table omits them, so "delete most soak-only kill tests" overstates what Phase 4 can confirm.
8. **G1's counter clauses are stricter than e2e.** `recoverTwice` compares the Discord state and the core reads only
   (harness.ts:148-149); "starts, delivers and calls nothing" is new. Fine to add, but it is not parity, and finding 1 is the
   first place it bites.

### What held

- G5 is feasible with no kit change: post to the restarted fake while down, reopen, the post is caught up and reaches Main
  (pivot-intg-1, -2, -3; 26 to 29 ms, 10 of 10).
- G6's crash works when the external fake records its effect, arms the storage and returns; a bare throw is not a crash
  (core posts "could not start" and the Ticket does not converge, pivot-intg-2).
- A clean stop plus reopen costs about 1 to 5 ms on settled S1a rows; recovery-points.test.ts stays 10 of 10 green.
- The outbox-earlierAttemptAt mutation fails both outbox.after-send rows in core, as K-O3 does in e2e.

### Revised plan

Phase 0, kit plumbing, before any new assertion:
- `scripted()` records every message of every call.
- Counters come from cumulative sources (Scripted logs, executor arrays); per-open values are differences.
- One quiescence predicate per world: no running or runnable Durable task (Durable reports this as `harness.wake().active`,
  README line 166; needs a probe), no pending Receipt, Main and Executor idle. Replace `mainIdle`-style waits with it.
- `stopAndReopen()` stops the previous open first; the quiet reopen is opt-in per kit, not inside every `assertRecovered`.

Phase 1, settle finding 1 first: rerun the settle.before-seal row with the Phase 0 predicate. If the third open still makes a
Main call, it is a core bug, handled as a bug fix with its own test, not hidden by the kit.

Phase 2 corrections: FR3 and G6 assert one distinct key or number plus convergence; FR13 waits for an explanation of the
routing divergence (fake messenger vs real host) and KF13 stays until then.

Phase 4 corrections: drop M12 from the gate; keep K-C1, K-E1 and KF13 (or move their checks into the messenger's own tests)
because no core check can carry them.

Cost, measured by pivot-intg-3: with a correct quiescence wait a follow row takes about 210 ms when settled and about 2.2 s on
live variants (likely a fixed wait inside the story; not yet traced). The crash layer only runs when period files change.
