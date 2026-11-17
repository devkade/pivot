# Kill-point audit: which e2e SIGKILL tests are redundant

Status: merge set in use (packages/e2e/test/kill-set.ts); delete candidates not yet confirmed (2026-11-16, branch ci-rules). Read-only audit by six explorers, one per suite; the summary below
is the synthesis, the per-suite tables after it are their raw output. Nothing was run; claims rest on reading the code.
Spot-checked by hand: the crashAndReopen skip (recovery-kit.ts:213), the catch-up cases that kill nothing
(catchup.kill.test.ts:37,52,76), the Set-dedupe in executors/child.ts:246 and the stale comment in codemode/shared.ts:9.

## Why

The SIGKILL suites are 245 of 253 s of e2e test time (verify-codebase 2026-11-12). pi-durable already guarantees atomic
commits, SQLite WAL across a process kill, task checkpoints, tool replay and restart counting. What it leaves to Pivot
(idempotent external effects, phases that rerun from their top, catch-up) is crashed in-process by packages/core/test,
whose kit makes every commit after a failpoint reject, which is a crash from storage's point of view.

## Result (114 items)

| Placement | Count | What |
|---|---|---|
| Before merge | 20 | KEEP (only a real process shows it) plus one or two representatives per area so the real assembly stays exercised |
| Nightly soak only | 44 | partly covered in core, scenario-only duplicates of another kill point, and the no-kill controls |
| Delete candidates | 50 | a core test crashes at the same point in the same scenario and asserts the same or more |

### Before-merge set

| Area | Items | Why |
|---|---|---|
| recovery | K-R2, K-O3c, K-R3b, K-E1, CP-D1 | whole-assembly smoke; in-doubt send found in history (real messenger + snowflake ids); kill inside the relay model call; real bash across a model-call kill; a message posted while the host is dead |
| follow | KF3, KF10, KF12 | resume boundary on real SQLite; effect already ran when killed; catch-up while down |
| stop | KS2, KR3, KS6, KS7 | stop killed inside Main's tool call (core never does this); retry start rerun; catch-up while down (x2) |
| attention | KA1, KA10 | earliest attention crash through the whole story; answer posted while down |
| compaction, concurrent, codemode | K4, KC2, CM1 | restartLimit through the host; models in flight in a 2-Ticket process; kill mid codemode script (no core equivalent) |
| executors, watchdog | X3, X6, W6 | kill inside an external Executor's deliver and stop; kill during the Watchdog's Recovery pass |

Five of the 20 exist only because no core test drives the fake messenger's down()/up() catch-up (CP-D1, KF12, KS6, KS7,
KA10). One core catch-up test would let four of them move to soak.

## Defects found on the way

1. recovery-kit.ts crashAndReopen does not crash for deliver.*, stop.*, retry.*, compaction.* and
   report.after-attention-commit: it runs the story cleanly. recovery-points.test.ts titles still read "crash at <point>".
   Real coverage is in follow-, stop-, attention- and compaction-recovery.test.ts.
2. Not a defect, on a second read: executors/child.ts collect() dedupes started by Assignment number and delivered by
   ledger key. After a kill inside ext.start or ext.deliver the core calls the extension again with the same number or
   key, by design, and the external Executor dedupes on it; the suite asserts that no new number or key appears, and
   counts Main's reports exactly (main.reports === 1).
3. (Now soak only, so no longer paid before a merge.) catchup.kill.test.ts CP-D2, CP-D3 and CP-D4 kill nothing (expectExit 0) yet sit in the SIGKILL suite and pay three
   child processes per repeat.
4. (Fixed.) codemode/shared.ts:9 said the third nested call runs after Recovery; the test asserts it never does.
5. createCompactionHook swallows the injected failpoint error, so core CR1/CR2 crash at the next commit, not with the
   hook frozen.
6. The watchdog's reRaiseIsDuplicate extra (W2, W3, W7) is near-vacuous: the raised set is memory-only.

## Cheap core tests that would retire more e2e points

- a catch-up-while-down test on the fake messenger (retires KF12, KS6, KS7, KA10 to soak)
- the resume variant at stop.before-commit and stop.after-task-abort in stop-recovery (KS1, KS4)
- a crash after a conversation submit issued from extension.deliver (KA9)

## Not decided

- Whether delete candidates are deleted or only moved to soak. Deleting needs each matched core test confirmed by
  breaking the code it guards (a miss check), as ci/07 did for the unit selector.
- Expected saving: about 20 points x 3 child processes instead of ~300 host boots per PR run. Not measured.

---

# Per-suite tables (raw explorer output)

## recovery

Root of every path below: `/Users/devkade/.pi/agent/wt/pivot-ci-rules`. Core crash kit = `packages/core/test/recovery-kit.ts` (`crashAt` arms storage so every commit rejects at the named point, then reopens the same storage). The e2e common invariants (`packages/e2e/test/recovery/assertions.ts:59`) are "one thread, one ack, one result, every Receipt final, ticket completed + sealed, no duplicate Trigger/Report"; core's `assertRecovered` (`recovery-kit.ts:236`) asserts the same set on the same S1a story (one ask → create_ticket → start → ready Report → ack+result), so I treat them as equivalent unless the point's `extra` says otherwise.

| id | killAt | scenario | e2e asserts (short) | closest non-e2e test | verdict | reason |
|---|---|---|---|---|---|---|
| K-R1 | receive.before-commit#1 | single | invariants | core/test/recovery/recovery-points.test.ts:25 "crash at receive.before-commit#1: …" | DELETE | same point, same story, same invariants |
| K-R2 | receive.after-commit#1 | single | invariants | recovery-points.ts:25; recovery-cursors.test.ts:44 "the cursor is in the receive commit…" | REPRESENTATIVE (else DELETE) | kept as the one full host-assembly smoke kill |
| K-R3a | main.call:1 | single | invariants | none (nearest: receive.test.ts:8 dedupe, recovery-cursors:44) | SOAK | no core crash can land inside a model request; state at kill ≡ receive.after-commit |
| K-R3b | main.call:3 | single | invariants | none (nearest: reply.test.ts:8) | KEEP | kill inside the relay turn: the reply key hangs on the durable task id across a journalled model retry — no non-e2e equivalent found (searched: core/test/**, secret recovery kit failpoints, extension-api/test) |
| K-C1 | create.after-open-thread#1 | single | 1 thread; replay got "existing" | recovery-points.ts:25 (1 thread); extensions/messenger/test/extension.test.ts:128 "opens one thread per start Trigger even when asked twice" | DELETE | both halves covered |
| K-C2 | create.after-commit#1 | single | ack not posted before kill | recovery-points.ts:25; recovery-points.ts:72 (same point + recovery crash) | SOAK | outcomes equal, but core never asserts "nothing posted before the kill" |
| K-S1 | ticket.before-start-commit#1 | single | invariants | recovery-points.ts:25 | DELETE | same point/story |
| K-S2 | ticket.after-start-commit#1 | single | extension.start again in recover | core/test/flow.test.ts:128 "S2: an Assignment interrupted before its first submit…" | DELETE | core asserts start ran once, in the recovery pass — stronger |
| K-S3 | exec.after-submit#1 | single | first turn ran ≤2× | recovery-points.ts:25; recovery-ledger.test.ts:29 "…no second model call for the same key" | DELETE | same point; key dedupe asserted directly |
| K-E1 | exec.call:2 | single | hello.txt content exact | none | KEEP | real built-in Executor + real bash in `work/<ticketId>` across a kill inside a model call; no non-e2e test kills mid-request or uses real bash |
| K-E2 | exec.after-submit#2 (nudge) | nudge | Executor saw brief + exactly one nudge | follow-recovery.test.ts:133 FR9 (same point#2, resume); builtin-self-check.test.ts:99 "after a crash a new extension object re-walks the fixed keys…" | SOAK | same failpoint, different scenario; nudge keys covered by the extension test |
| K-P1 | report.before-commit#1 | single | invariants | recovery-points.ts:25; attention-recovery.test.ts:65 QR1 | DELETE | covered twice in core |
| K-P2 | report.after-commit#1 | single | invariants; second open no-op | recovery-points.ts:25 + :47 "a second open changes nothing…" | DELETE | core asserts the same and the reopen |
| K-P2b | report.after-commit#1 (extension report) | extension-report | invariants, shellEvidence false | recovery-report.test.ts:9 "a Report from an extension … (CP-P2)" | DELETE | same point, same extension-report shape, cites CP-P2 |
| K-Z1 | settle.before-seal#1 | single | invariants | recovery-points.ts:25 | DELETE | same point/story |
| K-Z2 | settle.after-seal#1 | single | invariants, nothing started in recover | recovery-points.ts:25; concurrent-recovery.test.ts:51/77 mixedCrash settle.after-seal; recovery-terminal.test.ts:133 | DELETE | stronger in core (also asserts assignments 0/1 on the recovery span) |
| K-O1 | reply.after-receipt-commit#1 | single | invariants | recovery-points.ts:25; concurrent-flow.test.ts:313 | DELETE | same point, two core tests |
| K-O2a | outbox.after-attempt-commit#1 | single | invariants | recovery-points.ts:25; recovery-outbox.test.ts:19 | DELETE | attempt-counted-before-send is unit-tested directly |
| K-O2b | outbox.after-attempt-commit#2 | single | invariants | recovery-points.ts:37 (SECOND_HITS #2) | DELETE | exact same point#2 |
| K-O3a | outbox.after-send#1 (nonce window open) | single | recover send result "deduped", none posted | recovery-points.ts:37; messenger send-retry.test.ts:23; extension-api channel-contract "send with earlierAttemptAt does not post again…" | SOAK | nonce branch covered on the real messenger, crash side covered in core — only their wiring is e2e-only |
| K-O3b | outbox.after-send#2 | single | ditto for the result | recovery-points.ts:37 | SOAK | as O3a |
| K-O3c | outbox.after-send#1, nonceWindowMs 0 | single | history lookup before thread's first message, nothing posted | send-retry.test.ts:37 "after the window finds its own message in the history and does not post" | REPRESENTATIVE (else SOAK) | the one seam needing real snowflake ids + core outbox + kill |
| K-O3d | outbox.after-send#2, nonceWindowMs 0 | single | ditto for the result | send-retry.test.ts:37 | SOAK | duplicate of O3c at the other hit |
| K-O4a | outbox.after-status-commit#1 | single | nothing resent | recovery-points.ts:25; recovery-outbox.test.ts:49 "gone is final…" | DELETE | final-receipt rule unit-tested |
| K-O4b | outbox.after-status-commit#2 | single | nothing resent | recovery-points.ts:37 | DELETE | exact same point#2 |
| K-V1 | create.after-commit#1 + recover kill recovery.after-assignments#1 | single | invariants | recovery-points.ts:65 "a crash inside Recovery (recovery.after-assignments)…" | DELETE | core uses the identical two-crash chain |
| cascade ×5 | create.after-commit / outbox.after-send / exec.after-submit / report.after-commit | single | invariants after 5 opens | recovery-points.ts:65 (2-crash chain); concurrent-recovery CR4/CR5 | SOAK | every point already in KILL_POINTS; chain depth is the only new thing |
| CP-D1 | create.after-commit#1 | single + posts while down | 2 tickets/threads; down-posted follow-up relayed to Main | recovery-cursors.test.ts:44; messenger catch-up.test.ts:38 | KEEP | only test where a message posted while the host is dead is caught up and acts (create_ticket) |
| CP-D2 | no kill (expectExit 0) | gateway-drop | channel read twice | catch-up.test.ts:91 "a reconnect catches up what the gateway dropped, once" | SOAK | it is not a kill test; behaviour is unit-tested |
| CP-D3 | no kill | receive-fails-once | order kept, no dup triggers, no tickets | catch-up.test.ts:108; concurrent-flow.test.ts:232 CF6 | SOAK | ordering + rejection covered; cursor-in-SQLite is the addition |
| CP-D4 | no kill | gateway-drop + pre-existing history | old history never ingested, no thread | catch-up.test.ts:23 "seeds an empty channel… occupied one at its newest"; extension.test.ts:82 | SOAK | same assertion in core |
| RL-below | settle.before-seal#1 ×2 then clean | restart-limit | no fault, invariants | concurrent-recovery.test.ts:84 CR4; recovery-terminal.test.ts:60 loop | SOAK | single-ticket below-limit variant not isolated in core |
| RL-at | settle.before-seal#1 until faulted | restart-limit | faulted in [3,4] kills, 1 ack/1 result/1 apology/1 fault note, nothing after | recovery-terminal.test.ts:60 "a Ticket cut off at the restart limit ends faulted…" | DELETE | same kills, same limit bounds, same 3-posts + one-note assertions |
| CP-T1 | quiescent | single | completed ticket untouched after kill | recovery-terminal.test.ts:133 "a Completed Ticket is not started again by any later open" | DELETE | same outcome incl. assignments 0 |
| CP-T2 | after-abort | gated | aborted ticket not started, no new message, not open | recovery-terminal.test.ts:24 "an aborted Ticket is not started again after a reopen" | DELETE | near-identical |

**Counts (39 items):** DELETE 19, SOAK 15, KEEP 3, REPRESENTATIVE 2.

**REPRESENTATIVE picks**
- K-R2 `receive.after-commit#1` — cheapest kill that still lands after the durable receive commit, so the recover processes must reload real SQLite, run the real Recovery pass, drive the built-in Executor with real bash, post through the real Discord messenger and settle. It is the whole assembly in four child processes.
- K-O3c `outbox.after-send#1` with `nonceWindowMs: 0` — the only in-scope point whose branch (look up my own message by snowflake in thread history) genuinely spans core outbox → messenger extension → transport; the unit tests pin either end but never the seam.

**Surprises / limits**
1. CP-D2, CP-D3 and CP-D4 kill nothing: they run the child to exit 0 and then `recoverTwice` (`catchup.kill.test.ts:41,60,80`). They are catch-up/idempotence tests sitting in the SIGKILL suite and still pay 3 real child processes per repeat.
2. `create.after-commit#1` is crashed by eight e2e cases in scope (K-C2, K-V1, CP-D1, all five cascade repeats) and `settle.before-seal#1` by three (K-Z1, RL-below, RL-at). The cascade chain uses only failpoints already listed in KILL_POINTS — it has no unique point.
3. No core gap in failpoint coverage: `recovery-points.test.ts` crashes at every FAILPOINT at hit #1 (except `recovery.after-assignments`, covered by its own test, and `receive.after-handover-commit`, which no in-scope kill point uses), plus hit #2 for the three outbox points. That is why so many rows read DELETE.
4. The two rows where I would accept KEEP instead of SOAK are K-O3a/K-O3b (the contract literally names live nonce-dedupe as a KEEP reason). I judged them SOAK because `extensions/messenger/test/send-retry.test.ts` and the shared channel contract exercise the same branch against the real messenger, and my REPRESENTATIVE pick keeps the seam anyway.
5. Unverified edges: I did not run anything, so "hit #2/#3" claims rest on the tables and the `hit` counter in `packages/core/src/failpoints.ts:60`; and I read K-R3b's turn number as the Report relay from the child's router (`child.ts:184-206` + `scenarios.ts` mainRouter), not from an actual run.

---

## follow

## Where the scope lives

`packages/e2e/test/follow/kill-points.ts:117` `runFollowPoints` is used verbatim by all three files — `follow.kill.test.ts` runs `FOLLOW_POINTS` (16), `link.kill.test.ts` runs `LINK_POINTS` (2), `stopped.kill.test.ts` runs `STOPPED_POINTS` (2) = **20 points**. Each point = `REPEATS` (5; 1 under `PIVOT_KILL_REPEATS=1` in check.yml) × (run child + optional recover-kill + `recoverTwice`, `harness.ts:12,140`) **real node processes**, asserting `assertFollow` (assertions.ts:76) plus the point's `extra`.

The near-exact non-e2e twin is `/Users/devkade/.pi/agent/wt/pivot-ci-rules/packages/core/test/recovery/follow-recovery.test.ts` (FR1–FR14), built on `crashFollowUp` (`packages/core/test/follow-kit.ts:186`), whose variants `live|resume|wait|attach|stopped` mirror the e2e scenarios `follow-live|follow|follow-wait|link|stopped`. `crashAt` (`packages/core/test/recovery-kit.ts:52`) throws at the failpoint *and* arms storage so every later commit rejects — nothing after the point runs, exactly like the kill — then reopens over the same storage with `messenger.restart()`.

| id | killAt | scenario | e2e asserts (short) | closest non-e2e test | verdict | reason |
|---|---|---|---|---|---|---|
| KF0a | — (control) | follow | full resume invariants, no kill | none (control) | KEEP | calibrates the scenario on the real assembly; no crash to be redundant with |
| KF0b | — (control) | follow-live | full live invariants | none (control) | KEEP | same, live/steer path |
| KF0c | — (control) | follow-wait | full resume invariants | none (control) | KEEP | same, wait path |
| KF0d | — (control) | link | full attach invariants | none (control) | KEEP | same, attach path |
| KF0e | — (control) | stopped | full stopped invariants | none (control) | KEEP | same, Stopped path |
| KF1 | deliver.before-commit#1 | follow (resume) | one ack/result each, 2 periods, sealed, receipts final, no recover2 start/deliver, follow-up once in conversation | follow-recovery.test.ts:107 "FR4: crash before the deliver commit (resume)" | DELETE | same failpoint, same variant, same invariants via `assertRecovered` |
| KF2 | deliver.after-wait#1 | follow-wait | as KF1 | follow-recovery.test.ts:111 "FR5: crash right after the wait for the settling previous period" | DELETE | variant `wait` is the same story (ready recorded, run unfinished) |
| KF3 | deliver.after-commit#1 | follow (resume) | + resume start exactly once across processes, recover-tagged | follow-recovery.test.ts:115 "FR6: crash after the resume commit…" | DELETE | FR6 asserts `startsBeforeCrash===1` and `starts.slice(1)===[[2,"resume"]]` — stronger numbering | 
| KF4 | ticket.before-start-commit#2 | follow (resume) | as KF1 (unseal never doubled) | follow-recovery.test.ts:122 "FR7: crash before the unseal commit…" | DELETE | same point/`#2`; "unsealed at start" only implicit here (see notes) |
| KF5 | ticket.after-start-commit#2 | follow (resume) | + no run-tagged start, recover-tagged start exists; `sealed:false` at start | follow-recovery.test.ts:126 "FR8: crash after the start commit…" | DELETE | FR8 = startsBeforeCrash 1 + number 2/resume after reopen |
| KF6 | exec.after-submit#2 | follow (resume) | as KF1 | follow-recovery.test.ts:133 "FR9: crash after submitting assign:2" | DELETE | identical point, hit and variant |
| KF7 | report.after-commit#2 | follow (resume) | as KF1 | follow-recovery.test.ts:137 "FR10: crash after the second ready Report is recorded" | DELETE | identical; relay/result-once in `assertRecovered` |
| KF8a | settle.before-seal#2 | follow (resume) | + zero recover-tagged resume starts | follow-recovery.test.ts:145 "FR12a: crash before the second period seals…" | DELETE | periods must stay exactly `[start,resume] completed` → a third start fails |
| KF8b | settle.after-seal#2 | follow (resume) | + zero recover-tagged resume starts | follow-recovery.test.ts:149 "FR12b: crash after the second period sealed…" | DELETE | FR12b additionally asserts `executor.starts.length===2` |
| KF9 | deliver.after-commit#1 | follow-live (live) | + a recover-tagged deliver | follow-recovery.test.ts:99 "FR2: crash after the deliver commit (live)…" | DELETE | same point/hit; `deliveries.length===1` after a crash at after-commit is the recovery's effect |
| KF10 | deliver.after-handoff#1 | follow-live (live) | + a run-tagged deliver (effect had run) | follow-recovery.test.ts:103 "FR3: crash after the hand-off (live): no second submission" | DELETE **(REPRESENTATIVE)** | core's own checker is the weakest (`deliveries>=1`); the real builtin extension makes a re-run visible |
| KF11 | deliver.after-commit#1, then recover-kill ticket.after-start-commit#1 | follow (resume) | all KF3 + KF5 invariants across two kills | FR6 + FR8 singly; recovery-points.test.ts:76 "a crash inside Recovery … is just another crash" | SOAK | each kill is covered, the two-kill chain in one test is not; adds little over FR6∧FR8 |
| KF12 | settle.after-seal#1 | follow-down (person posts **while Pivot is down**) | as KF1 | none for the composition (messenger-only: extensions/messenger/test/catch-up.test.ts "after a restart catches up the channel and a Pivot thread…") | KEEP | catch-up of a message missed while down on a real restart; explicit rubric KEEP |
| KF13 | deliver.after-commit#1 | link (attach) | + thread X subscribed once, `threadCreates===2` | follow-recovery.test.ts:153 "FR13: crash after the deliver commit of an attaching call…" | DELETE | variant `attach` asserts the same subscription + `view.threads` |
| KF14 | deliver.before-commit#1 | stopped | + refused, no period, no Executor call, no deliver, no start | follow-recovery.test.ts:157 "FR14: a stopped ticket is still refused after a crash…" (+ follow-stopped.test.ts:27 "SP1 … still refuses after a reopen (I9)") | DELETE | same point/variant; SP1 adds a second reopen |

**Counts** — DELETE 13, SOAK 1 (KF11), KEEP 6 (5 controls + KF12). Of the 15 actual kill points: 13 DELETE, 1 SOAK, 1 KEEP.

**REPRESENTATIVE** — **KF3** and **KF10**. KF3 is the resume boundary where the ledger, the unseal, the new period's start and the real builtin Executor's submit all have to survive a real SIGKILL over real SQLite — the one place the host assembly (not `MemoryStorage` + `profileExecutor`) is what is under test, and it costs 3 processes once per PR / 15 in soak. KF10 is the only point where the extension-side effect had already run when the process died (`run`-tagged deliver), i.e. exactly the "idempotency of external effects" concern pi-durable leaves to Pivot, and the core's own FR3 checker is the loosest (`>=1`). If only one is kept, keep KF3 (scenario `follow` also feeds KF11's kill chain and is the shape most regressions take).

**Surprises / notes**

- **Duplicate triples.** `deliver.after-commit#1` appears three times in this table (KF3 resume, KF9 live, KF13 attach) and `deliver.before-commit#1` twice (KF1 resume, KF14 stopped). All five are covered separately in core, so the e2e table spends 5×3 processes per repeat on two failpoints.
- **No in-doubt send is ever in flight at these points.** None of the 15 points lands between a bot send and its Receipt commit (that would be `outbox.after-send`, covered by `recovery-points.test.ts:39` and the messenger's `send-retry`/`catch-up` tests). So the "real messenger nonce/history dedupe" argument does not apply here — it argues for KF12 only, via catch-up.
- **One assertion asymmetry.** e2e's `assertFollow` checks `sealed:false` on every resume `extension.start` event (I11) and that no start ran in the `recover2` process; core's `assertRecovered` checks sealing only at the end (`follow-recovery.test.ts:72`) and the no-restart property only through `periods`/`assignments`. A sealed-conversation start would fail the story anyway, and RS1 (`packages/core/test/follow-resume.test.ts:12`) asserts unsealed-while-open, so I did not downgrade KF4/KF5 — but this is the one place a core assertion is indirect.
- **Every point is reachable**: the `#2` hits work because hits count per open and the first period is #1; nothing in the table is a dead kill point (`expectKilled` would have caught it).
- Cost picture: dropping the 13 DELETEs removes 13×3 = 39 child processes from PR e2e (`PIVOT_KILL_REPEATS=1`, check.yml) and 13×15 = 195 from the nightly soak, leaving 7 points (5 controls + KF3 + KF10 … plus KF11/KF12) worth ~21 / ~105 processes.

---

## stop

## Scope audited
`packages/e2e/test/stop/kill-points.ts` — 11 `STOP_POINTS` + 5 `RETRY_POINTS` = 16 points, run by `stop.kill.test.ts` / `retry.kill.test.ts` via `runStopPoints` (×`REPEATS`, default 5, `packages/e2e/test/recovery/harness.ts:12`). All non-e2e comparisons are in `packages/core/test` (no `extensions/*/test` or `packages/host/test` file ever reaches `stop.*`/`retry.*`/`exec.after-submit` — grepped).

| id | killAt | scenario | e2e asserts (short) | closest non-e2e test | verdict | reason |
|---|---|---|---|---|---|---|
| KS0a | — (control) | `stop` (open run held at call 1) | `assertStop`: stopped+sealed, periods `[start stopped]`, 1 confirm + 1 ack only, receipts final, no open tickets, `recover2` did no work | n/a (control) | KEEP | No-kill baseline: a broken scenario/assertion surfaces here, not as a mystery kill failure |
| KS0b | — (control) | `stop-resumed` | as KS0a with `[start completed, resume stopped]`, 4 texts (confirm, ack, RESULT1, followAck) | n/a (control) | KEEP | Same, for the resumed shape every resume point asserts |
| KS1 | `stop.before-commit#1` | `stop-resumed` | stopped+sealed, resumed periods, nothing started after the intent commit, exactly one confirm | `recovery/stop-recovery.test.ts:21` "QX1: crash before the stop's commit…" | SOAK | Same failpoint, but QX1 crashes only the **open** variant; the resume variant at this point is never crashed in core |
| KS2 | `stop.after-intent-commit#1` | `stop-resumed` | as KS0b + no Executor model call/start/deliver for the Ticket after the intent commit, in any process | `stop-recovery.test.ts:40` "QX2/QX3: …on a Resume period: Recovery finishes the stop and starts nothing" | DELETE **(REPRESENTATIVE)** | Exact same point *and* same resume variant; core asserts the same (`stoppedAndSealed`, `nothingNewStarted`, `extension.stop` in the new process, `open-tickets` empty). Kept only to keep one real-assembly stop in the nightly |
| KS3 | `stop.after-conversation-abort#1` | `stop-resumed` | as KS2 | `stop-recovery.test.ts:40` QX2/QX3 (point looped, `resume` variant) | DELETE | Exact point/variant match; assertions equivalent |
| KS4 | `stop.after-task-abort#1` | `stop-resumed` | as KS2 | `stop-recovery.test.ts:56` "QX4: crash after the task abort…" (+QX5) | SOAK | Same failpoint, but core crashes only the open variant (QX4/QX5); resume variant not crashed at this point |
| KS5 | `stop.after-intent-commit#1` | `stop` (open) | as KS0a + post-intent no-work | `stop-recovery.test.ts:40` QX2/QX3, open variant | DELETE | Same point/point-variant as core; duplicate of KS2 with only the scenario differing |
| KS6 | `quiescent` (no failpoint) | `stop`, then a new ask posted in the stopped thread while down | stopped Ticket stays sealed, new ask caught up → new Ticket completes, stopped Ticket's card `delivery: refused` | `follow-stopped.test.ts:72` "SP2: Main sees the refused card and creates a new ticket…" / `follow-candidates.test.ts:92` "CD2: ended and stopped Tickets are cards…" | KEEP | Real messenger catch-up: the message is posted **while Pivot is down**. No non-e2e test uses the fake messenger's `down()/up()` catch-up (searched: all `packages/core/test`); SP2/CD2 are live, in-process |
| KS7 | `exec.call:1` + stop posted while down | `stop-down` | assertStop (open shape) after catch-up of the missed `stop` | none (`catchup.kill.test.ts`, other suites are e2e) | KEEP | No equivalent found (searched `crashAt`/`playCrash` users, `restart-sources`, `recovery-cursors`: cursors are tested, a *new* message posted during downtime never is) |
| KS8 | `stop.after-intent-commit#1` then recover-kill `stop.after-conversation-abort#1` | `stop-resumed` | as KS2 through two consecutive crashes | `stop-recovery.test.ts:89` "QX6: the Recovery pass dies in the middle of finishing the stop…" | SOAK | Same two failpoints, same two-stage crash, but core runs it in the open variant; the resume variant is covered only point-by-point (QX2/QX3) |
| KS9 | `stop.after-intent-commit#1` | `stop-two` (stop WORLD, HELLO completes) | no cross-Ticket effect, HELLO's result once, 2 threads | `recovery/stop-concurrent.test.ts:46` CS1 / `:84` CS2 (in-process, no crash) | SOAK | Same failpoint as KS2/KS5 with a scenario variation; no core *crash* test has a concurrent neighbour at a stop point |
| KR0 | — (control) | `retry-failed` | `assertRetry` with `retryStartedIn: "run"` | `recovery/retry-core.test.ts:27` "RT1: a failed Report, then retry…" | KEEP | Control: the in-process retry story (RT1) never runs the real host |
| KR1 | `retry.before-commit#1` | `retry-failed` | one retry Assignment, FAILED relay once, RESULT once, `users === 2`, start ran in the recover process only | `stop-recovery.test.ts:103` "QX7: crash at retry.before-commit#1…" (`failed` variant = this scenario) | DELETE | Same failpoint, same scenario; QX7 asserts the replayed `retry()` returns assignment 2, one retry number, brief reached the Executor once, one RESULT, period completed |
| KR2 | `retry.after-commit#1` | `retry-failed` | as KR1 | `stop-recovery.test.ts:103` QX7 (this point) + `:128` "QX8…" | DELETE | Exact match |
| KR3 | `retry.after-handoff#1` | `retry-failed` | as KR1, `retryStartedIn: "both"` (re-started after the kill, conversation still holds the retry once) | `stop-recovery.test.ts:103` QX7 (this point) | DELETE **(REPRESENTATIVE)** | QX7's `exec.requests.at(-1).filter(brief).length === 1` is exactly the "submitted twice, one user turn" claim; kept once so the real built-in Executor + real conversation dedupe is still exercised nightly |
| KR4 | `exec.after-submit#2` | `retry-failed` | as KR3 | `recovery/follow-recovery.test.ts:133` "FR9: crash after submitting assign:2" (resume scenario) | SOAK | Core crashes this exact failpoint only in a follow-up/Resume scenario, never in a retry; and nothing commits between this point and KR3's `retry.after-handoff#1` |

### Counts
KEEP 5 (KS0a, KS0b, KS6, KS7, KR0) · DELETE 6 (KS2, KS3, KS5, KR1, KR2, KR3) · SOAK 5 (KS1, KS4, KS8, KS9, KR4).

If you drop everything not in KEEP and not REPRESENTATIVE: **16 → 7 points** (KEEP 5 + KS2 + KR3), which removes 9 points ≈ 9 × 5 repeats × ~3 child processes ≈ **135 child processes**, all of them full host boots.

### REPRESENTATIVE picks
- **KS2** (`stop.after-intent-commit#1`, resume): the widest real-assembly stop state — a completed period, a sealed/unsealed Resume lane, three platform sends already finalized — and the only place where the recovered process must post the confirmation exactly once through the real messenger after Main's tool turn was killed mid-call. KS5 is the strictly weaker twin at the same failpoint; keep KS2, drop KS5.
- **KR3** (`retry.after-handoff#1`): the "started in both processes" point, i.e. the ticket-task start phase re-running from its top against a real built-in Executor and a real conversation. KR4 differs only by a failpoint that commits nothing, so KR3 subsumes it.

### Surprises worth acting on
1. **Core never crashes a stop through Main's tool call.** `playCrash` always calls `first.core.stop({ticketId})` directly (`packages/core/test/stop-kit.ts:546`), so "killed inside `stop_ticket`, replayed tool result, one reply" exists non-e2e only as an *in-process* replay (`recovery/stop-tools.test.ts:97` "TS5") plus pi-durable's guarantees. That is the single strongest argument that one stop point (KS2) still belongs in the nightly.
2. **QX9 is not crash coverage for these seven failpoints.** `crashAndReopen` deliberately skips the crash for `stop.`/`retry.`/`compaction.` prefixes (`packages/core/test/recovery-kit.ts:196-206`) — it runs the story cleanly and asserts the recovered invariants. Its title reads like crash coverage; it isn't. Anyone auditing "which failpoints are crashed in core" must not count QX9.
3. **Catch-up while down has no non-e2e home.** The fake messenger models it (`packages/extension-api/src/testing/fake-messenger.ts:67`, `down`/`up`, cursor catch-up) but no core test uses `down()`/`up()` — that is why KS6 and KS7 are KEEP by construction, not by nuance. Closing that gap would be the cheapest way to retire two more e2e points.
4. **Duplicate pairs inside the scope itself:** KS2≡KS5 and KS3≡KS5-family (same failpoint, scenario-only difference); KR3 ⊃ KR4. `assertStop`/`assertRetry` are identical across points, so the scenario difference is the whole payload of those points.
5. **No unhittable point found.** Every `killAt` fires on the first stop/retry of its scenario (`#1`); KS6/KS7 use harness-level kills (`quiescent`, `exec.call:1`) that the child reaches, and KS6's `quiescent` kill is not a failpoint at all — nothing is mid-flight, so pi-durable is not being tested there, only the messenger's history lookup.
6. Minor: `KS1`/`KS4` are the two points where the core's own kit has the variant but never uses it — `playCrash` supports `"resume"` and stop-recovery only passes it for `stop.after-intent-commit`/`stop.after-conversation-abort`. Adding those two variants to the QX1/QX4 loops would cost ~4 cheap in-process tests and retire KS1 and KS4 too.

---

## attention

**Breadth: very thorough** — traced all 13 points in `packages/e2e/test/attention/kill-points.ts` through the child (`packages/e2e/test/recovery/child.ts`, `scenarios.ts`, `harness.ts`) and the common assertions (`packages/e2e/test/attention/assertions.ts`), then searched every crash-at-failpoint test in `packages/core/test/**` (only place that uses `failpoint`; `extensions/*/test` and `packages/host/test` do not), plus `extensions/messenger/test` for the real messenger's nonce/catch-up behaviour.

| id | killAt | scenario | e2e asserts (short) | closest non-e2e test | verdict | reason |
|---|---|---|---|---|---|---|
| KA0a | none (control) | ask | full resolved story: 3 bot texts, 1 thread create, 1 assignment, 1 period, answer disposition, seal, 2nd recover does nothing | `packages/core/test/attention-answer.test.ts:42` "AW1: an answer closes its question in the commit of its ledger entry; the Executor sees it once" (no crash) | SOAK | control, no crash; the resolved flow is covered in-process, the real assembly is only re-baselined |
| KA0b | none (control) | block | resolved blocked→answer story | `attention-answer.test.ts:82` "AW2: a Blocked Ticket whose run finished gets an answer…" (no crash) | SOAK | same, blocked flavour; keep for nightly |
| KA1 | report.before-commit#1 | ask | 1 item/relay/ask + full resolved invariants | `packages/core/test/recovery/attention-recovery.test.ts:65` "QR1: crash before the commit of a question Report: the replayed tool call opens the item once" | DELETE | same failpoint, same hit, same `ask` variant; QR1 asserts one item/relay/ask then the whole completed+sealed story |
| KA2 | report.after-attention-commit#1 | ask | no second relayed question | `attention-recovery.test.ts:69` "QR2: crash after the attention commit of a question Report: the replay is ignored, one item, one relay, one ask (A2)" | DELETE | exact match, extra in KA2 ("no second question") is QR2's `askedWith()===1` |
| KA3 | report.after-attention-commit#1 | block | blocked relayed once | `attention-recovery.test.ts:73` "QR3: crash after the attention commit of a blocked Report: one blocking item, one relay" | DELETE | exact match incl. blocked status; QR3 misses only that the single relay carried `status blocked` (it reads the Ticket status instead) |
| KA4 | quiescent (play) | ask, mode waiting | still waiting, 0 model calls, 0 posts after restart | `attention-recovery.test.ts:89` "QR8: a quiescent attention Ticket survives two reopens…" | DELETE | core closes cleanly at the same quiescent point and reopens **twice**; nothing is in flight at quiescence, so kill≈close |
| KA5 | quiescent (play) | block, mode waiting | same, blocked | `attention-recovery.test.ts:89` "QR7: a quiescent blocked Ticket survives two reopens…" | DELETE | same; plus `attention-status.test.ts:169` ST5 for the non-crash reopen |
| KA6 | deliver.before-commit#1 | ask | answered once, one ledger key, answer in Executor once, 1 period | `attention-recovery.test.ts:77` "QR4: crash before the commit of an answer: answered once" | DELETE | same failpoint/hit and same `answer-ask` variant; core asserts unique delivery key + answer once |
| KA7 | deliver.after-commit#1 | ask | same, after the commit, Recovery re-drives | `attention-recovery.test.ts:81` "QR5: crash after the commit of an answer: Recovery re-drives it and the Executor sees it once" | SOAK | same failpoint/hit, but core's counterpart is the `answer-block` variant: kind swapped, deliver ledger path identical |
| KA8 | deliver.after-handoff#1 | block | answer submitted under one key | `attention-recovery.test.ts:85` "QR6: crash after the hand-over of an answer: no second submission" | SOAK | same failpoint/hit; core's counterpart is `answer-ask`, so the blocked variant of this crash is untested outside e2e |
| KA9 | exec.after-submit#2 | ask | answer in conversation once, 1 period, 1 key | `packages/core/test/recovery/follow-recovery.test.ts:133` "FR9: crash after submitting assign:2" | SOAK | same failpoint and hit #2, but FR9's submit comes from `extension.start`; here it comes from `extension.deliver` (`deliver:<key>`) — the answer-submit path is untested in core |
| KA10 | quiescent (play) | ask-down (answer posted while down) | caught-up answer received, delivered to Executor, Ticket completed, exactly 1 answer message | none found (searched core `reconnected`/`catchUp`/`catch-up`/`while down`; `packages/core/test/concurrent-flow.test.ts:232` CF6 catches up a *rejected* receive, not a closed session) | KEEP | catch-up of a message the person posted while Pivot was down; no core test ever drives `messenger.reconnected()` |
| KA11 | deliver.after-commit#1 + recoverKills recovery.after-assignments#1 | block | cascade across two opens | `packages/core/test/recovery/recovery-points.test.ts:65` "a crash inside Recovery (recovery.after-assignments) is just another crash…" + `follow-recovery.test.ts:100` FR2 | SOAK | both crashed points are covered individually in core; e2e already has the same cascade shape at `packages/e2e/test/recovery/kill-points.ts:110` (K-V1) |

**Counts:** DELETE 6 (KA1–KA6) · SOAK 6 (KA0a, KA0b, KA7, KA8, KA9, KA11) · KEEP 1 (KA10).

**REPRESENTATIVE (2):**
- **KA0a** (control, ask) — with the kills gone this is the only cheap check that the *real* assembly (real SQLite file, real Discord messenger over the persistent transport, host wiring) runs the whole ask→answer→Complete→seal story and that a second clean open changes nothing. No crash semantics to maintain.
- **KA1** (report.before-commit#1) — the earliest attention crash, so every step after the kill (report replay → relay → one ask → answer → deliver → settle → seal) is re-run through the real assembly, and it carries the suite's strongest assertions (exactly 3 bot texts, `threadCreates` deep-equal, one period, dispositions). If you also want the *blocked* path in the fast run, swap KA1 for KA3 (exact core match too) or KA0b.

**Surprises / caveats**
- **No attention point crashes inside a send.** Every `outbox.after-send` / `reply.after-receipt-commit` in-doubt case lives in the recovery suite (`packages/e2e/test/recovery/kill-points.ts:105-118` with `repostedByNonce`/`foundInHistory`). So the "real messenger nonce/history dedupe" KEEP criterion applies to *none* of the 13 points in this scope — the strongest argument for this suite's kill points is real SQLite + host assembly, not the messenger.
- **KA4/KA5's core counterpart closes cleanly, not by SIGKILL** (`crashAttention(undefined, …)`, `packages/core/test/attention-kit.ts`): the only thing a kill at quiescence adds is "the WAL after SIGKILL with nothing in flight", which the recovery/terminal suites already prove.
- **The kind swap is real, not cosmetic, for me**: the core authors covered `report.after-attention-commit` in both flavours (QR2 ask, QR3 block) but `deliver.*` only in a mix (QR4 ask, QR5 block, QR6 ask), which is why KA2/KA3 are DELETE and KA7/KA8 are SOAK.
- **KA9 is the one gap worth a core test**, not an e2e keep: no core test crashes after a `conversation.submit` issued from `extension.deliver` (the answer/steer path). A sixth `attention-recovery` case (`deliver.after-handoff` variant + immediate submit, killed after `exec.after-submit`) would turn KA9 into a DELETE next round.
- **`recovery.after-assignments` is excluded from the closed-list loop on purpose** (`recovery-points.test.ts:22`); it is only reachable after a first pass, so KA11 and K-V1 are its only crash coverage — but they are also duplicates of each other's shape.
- Controls are not free: KA0a/KA0b each spawn 3 processes (run + recover + recover2) and run `REPEATS`=5 (soak: 25), so even the two control rows cost real CPU; keeping only KA0a halves that.

---

## small

## Audit: compaction (5 kill points), concurrent (5), codemode (1 case)

| id | killAt | scenario | e2e asserts (short) | closest non-e2e test | verdict | reason |
|---|---|---|---|---|---|---|
| K0 | none (control, `expectExit`) | `compact` | 1 compaction entry, pad filler & filler turn answered once each, one `status:` listing A+B, `OLD:invoice` resumed C once, C reports once per Assignment, no bot message twice, seal probed, no pending Receipt | `packages/core/test/compaction-long-run.test.ts`:"LR1: after two compactions an answer, a status question and an old-work request still work" (+ CP2, CP10) | DELETE | not a kill at all; the story it proves is LR1's, and each kill point fails on its own assertion. |
| K1 | `compaction.before-summary#1` | `compact` | same story + `assertNoDuplicates` | `packages/core/test/recovery/compaction-recovery.test.ts`:"CR1: a crash at compaction.before-summary#1 leaves exactly one compaction and one answer for the pending message" | DELETE | same point, same hit, 3-Ticket pre-state; CR1 asserts one compaction, the pending message answered once, summary lists open A+B, no double post, C still sealed. |
| K2 | `compaction.after-summary#1` | `compact` | same | same file:"CR2: a crash at compaction.after-summary#1 …" | DELETE | identical to K1 at the second point; CR2 is the same body over the other failpoint. |
| K3 | `compacted` (child play kill, after `mainIdle`) | `compact` | story + every `compacted` event holds `compactions === 1` | `…/compaction-recovery.test.ts`:"CR3: a reopen after the summary was placed runs no new compaction and starts from the summary" (+ CP10) | DELETE | the kill lands after everything is committed (idle), i.e. exactly the state CR3/CP10 reopen from; SQLite WAL makes that last commit durable — the premise pi-durable already guarantees. |
| K4 | `compaction.before-summary#1`, `restartLimit 1`, 1 reopen kill | `compact-limit` | the clean open's health event reads `degraded`, next Trigger compacts once, health `ok`, no duplicates | `…/compaction-recovery.test.ts`:"CR4: a compaction cut off past the restart limit shows degraded on the board; the next input retries it" | SOAK **(REPRESENTATIVE)** | same semantics but limit 2 vs 1; kept because it is the only compaction point where `restartLimit` travels through the real host and degraded→ok crosses two real opens. |
| KC1 | none (control) | `two` | both Tickets complete in their own threads, one work dir per Ticket with its own content | `packages/core/test/concurrent-flow.test.ts`:"CF1: two Tickets run at once, each in its own thread, and neither sees the other's result" (e2e `s3.e2e.test.ts`:"ES1") | DELETE | control, no kill; story covered by CF1 and by the non-kill e2e ES1. |
| KC2 | `exec.call:3` (fake model boundary) | `two-hold-world` | both Tickets were started before the kill, all common invariants, per-Ticket work files hold their content | `packages/core/test/recovery/concurrent-recovery.test.ts`:"CR2: a sealed Ticket stays untouched while its neighbour mid-run is resumed" / "CR3"; `recovery-points.test.ts`:`exec.after-submit#1` | SOAK **(REPRESENTATIVE)** | no core failpoint exists at a model call, so this is the least-covered point: kept because it kills while models are in flight with committed tool results in a two-Ticket SQLite process. |
| KC3 | `ticket.after-start-commit#3` | `five` | one thread/Ticket per ask, one `extension.start` each in a recover, work files | `…/concurrent-recovery.test.ts`:"CR1: two Tickets cut off before their first start are both started once by Recovery" (+ `concurrent-failure.test.ts`:"CX3") | SOAK | same failpoint, scenario variation (5 Tickets, hit 3 vs 2), and duplicates e2e `K-S2`; core asserts start counts per Ticket more precisely. |
| KC4 | `report.after-commit#2` | `five` | same invariants + work files | `packages/core/test/recovery/follow-recovery.test.ts`:"FR10: crash after the second ready Report is recorded"; `…/concurrent-recovery.test.ts`:"CR3"; `recovery-report.test.ts` | SOAK | the same hit exists in core but in the resume story; the 5-Ticket form duplicates e2e `K-P2`. |
| KC5 | `after-abort` (child play kill, after stage reads `stopped`) | `two-abort` | aborted Ticket stays `stopped`, no result, never started in a recover, no Report to Main; neighbour: 1 ack + 1 result, completed, sealed | `packages/core/test/recovery/recovery-terminal.test.ts`:"an aborted Ticket is not started again after a reopen"; `packages/core/test/concurrent-abort.test.ts`:"CA1: aborting the Ticket created first leaves the other one running to its result" (e2e `s3.e2e.test.ts`:"ES2") | SOAK | the abort's terminal commit is already durable when the kill fires, so the SIGKILL adds only durability; but no single core test does abort + reopen + a completing neighbour after a crash. |
| CM1 (codemode) | none — the script's own `kill -9 $PPID` in nested bash call 2 | `codemode` (+ `codemode-off`) | script dies mid-call, recover completes the Ticket, `calls == ["1","2"]` (3rd never runs), tool result says "may have partially run", one Trigger/Ticket/Report/answer, sealed, receipts final, second recover byte-identical, codemode rows ≥3 and <100 kB | **none** (searched: `packages/core/test/codemode-main.test.ts`, `codemode-stop.test.ts`, `extensions/coding-tools/test/*`, `packages/host/test/*`, `grep "interrupted\|SIGKILL\|kill -9"` across all non-e2e tests) | KEEP | no non-e2e test kills a process mid-codemode-script or even mid-tool-call; the kill is real process death on real SQLite, and the interrupted-tool-result → Report path plus the storage measurement are only here. |

**Counts:** DELETE 5 · SOAK 5 · KEEP 1.

**Representative picks (kept from DELETE/SOAK):** K4 and KC2. K4 is the only compaction point where the crash loop meets the host-provided `restartLimit` and the `core/main-compaction` board across two real opens, so it is the one that would catch host compaction wiring or restart counting breaking. KC2 is the only point in scope that dies while models are in flight with committed tool results in a multi-Ticket SQLite process — core has no failpoint at a model call, so its coverage is the thinnest, and it also checks that the shell's file is really on disk after the kill.

**Surprises / caveats**
- The two compaction failpoints can't actually freeze the hook in core: `createCompactionHook` (`packages/core/src/compaction.ts:150-173`) catches every error, including the injected one, and returns `undefined` so Durable falls back to a model summary — the core "crash" therefore happens at the *next* commit after that fallback started, not at the frozen point a SIGKILL creates. CR1/CR2 are still crash-equivalent from storage's view (no commit after the failpoint succeeds), but they do not reproduce "the hook never returned". If you want one compaction kill point for fidelity rather than assembly, K1 is the better keeper than K4.
- K3's kill point is not a program point at all (`killSelf` after `mainIdle` + a recorded event), so it is closer to a clean stop than to a crash; CR3/CP10 model it exactly.
- `packages/e2e/test/codemode/shared.ts` contradicts its own test: its comment says "after Recovery the script continues from its journal and runs it" (the third call), while `codemode.kill.test.ts` asserts `calls == ["1","2"]` — the third never runs. The assertion is right; the comment is stale.
- The `codemode-off` comparison run costs a whole host boot per repeat and asserts only `storage.kinds` is empty; the row/byte figures are `t.diagnostic` output, so that child is almost pure cost.
- The concurrent scope never re-uses a failpoint the recovery suite doesn't already kill at (KC3 ≈ K-S2, KC4 ≈ K-P2); its only unique contribution is multiplicity (5 Tickets in one process/SQLite) and the per-Ticket work-file check that core cannot make because `profileExecutor` fakes tool results. Nothing in this scope touches an in-doubt Discord send (those are K-O3a…d in the recovery suite), so no compaction or concurrent point needs the messenger's nonce/history path.

---

## executors_watchdog

## Verdicts

| id | killAt | scenario | e2e asserts (short) | closest non-e2e test (file:"title") | verdict | reason (one line) |
|---|---|---|---|---|---|---|
| X1 | `create.after-commit#1` | executors: Ticket on external Executor `ext`, nothing started | stage stopped; no `exec.call` ever; created card 1; 2 trigger cards; report 1; no ack/pending Receipt | `packages/core/test/recovery/recovery-points.test.ts`:"crash at create.after-commit#1: Recovery leaves one Ticket, one ack, one result, sealed" + `packages/core/test/executor-per-ticket.test.ts`:"a Ticket whose Executor is not available waits, shows in health, and runs on it again when it is back" | DELETE | Same point, one Ticket on a *named non-default* Executor after the crash; core also asserts sealed + assignment/outcome, the e2e only at-least-once |
| X2 | `ext.start#1` | kill inside `extension.start`, before the external reports | started for assignment 1; one delivery; one report in Main; default never ran | `packages/core/test/flow.test.ts`:"S2: an Assignment interrupted before its first submit is resumed by Recovery and runs once" (+ `recovery-points.test.ts`:"crash at ticket.after-start-commit#1 …", `follow-recovery.test.ts`:"FR8: crash after the start commit …") | DELETE | `ticket.after-start-commit` fires immediately before `startAssignment` (`packages/core/src/ticket-task.ts:101-102`); S2 asserts start happens **once, in the recovery pass** — stricter than the e2e's Set-deduped `started: [1]` |
| X3 | `ext.deliver#1` | kill inside `extension.deliver`, delivery already in the external's file | one delivery key `trigger:…`; 2 trigger cards, 1 created, 1 report; stopped | none found (searched: all `packages/core/test/**`, `packages/host/test/**`, `extensions/*/test/**`; only `packages/host/test/supervisor.test.ts` uses SIGKILL, for launchd). Nearest: `follow-recovery.test.ts`:"FR3: crash after the hand-off (live): no second submission" (`deliveries.length >= 1`) + `attention-recovery.test.ts:45` "one ledger entry handed over" | KEEP | The one point no in-process test can build: the process dies *inside* a third-party Executor's effect, so the core must re-invoke with a stable key and the extension must dedupe on its own; core only ever crashes at `deliver.after-commit`/`after-handoff` |
| X4 | `deliver.after-commit#1` | deliver committed, Executor not yet handed | same as above | `follow-recovery.test.ts`:"FR2: crash after the deliver commit (live): Recovery drives the ledger, one extension.deliver effect" | DELETE | Same failpoint and hit; core asserts exactly **one** `extension.deliver` (e2e tolerates duplicates) |
| X5 | `stop.after-intent-commit#1` | stop intent committed, Executor not told | stage stopped; stop reached external; delivery kept; nothing restarted | `packages/core/test/recovery/stop-recovery.test.ts`:"QX2/QX3: crash at stop.after-intent-commit#1 on an open period: Recovery finishes the stop and starts nothing" | DELETE | Same failpoint/hit; core asserts stop called in the new process, no start/deliver/model call, sealed, open-tickets empty |
| X6 | `ext.stop#1` | kill inside `extension.stop` | `stopped: true`; one start, one delivery, one report | same as X3 (none); nearest QX2 (`extension.stop` re-called after intent) | SOAK — **REPRESENTATIVE** | Duplicates X3's in-doubt-external-effect property with a different method (stop is swallowed, `packages/core/src/stop.ts:38-45`), so it is the one delete-candidate worth keeping; see below |
| X7 | `quiescent` | kill after everything settled over a stopped Ticket | second recover changes nothing; stopped; no receipts | `stop-recovery.test.ts`:"QX5: reopening twice after a finished stop changes nothing" + `recovery-points.test.ts`:"a second open changes nothing and never starts the finished Ticket again (I5)" | SOAK | Invariant fully covered non-e2e; also duplicating `packages/e2e/test/recovery/terminal.kill.test.ts:15` (quiescent) and attention KA4/KA5 |
| W0 | none (control) | stalled: open Ticket, ack sent, held model | one notice, one marker, one ack, disposition main-session, one Main relay | `packages/e2e/test/watchdog/watchdog.e2e.test.ts`:"E-STALL: a Ticket with no Report is noticed once and the notice reaches Main once" (in-process, same assembly) | SOAK | Pure harness control; only needed while other points in the file survive |
| W1 | `watchdog.before-raise#1` | run killed before the raise reaches the core | run reached the core 0 times; recover's raise accepted once; one marker | `extensions/watchdog/test/safety.test.ts`:"T16 hooks run around receive; a throwing hook marks by whether receive accepted" (+ T9) | SOAK | Same hook and same state machine, but a throw not a kill; also W1 is a strict prefix of W6 |
| W2 | `watchdog.after-raise#1` | killed after the core accepted the raise | re-raise answered `duplicate`; one notice card in Main; one marker | `watchdog.e2e.test.ts`:"E-REOPEN: after the session reopens the new Watchdog does not notify the same stall again" (same id, duplicate, one notice in total, one marker) + `extensions/watchdog/test/stalled.test.ts`:"T2 one stall gives one notice, also across a new instance" | SOAK | Outcome verified after an in-process reopen of the same assembly; the extra is near-vacuous (see surprises) |
| W3 | `receive.after-commit#2` | second receive (the Watchdog notice) committed | same as W2 | `packages/core/test/recovery/recovery-points.test.ts`:"crash at receive.after-commit#1 …" (+ `recovery/recovery-cursors.test.ts`:"the cursor is in the receive commit …") | SOAK | Identical code path at hit 1 (the relay is inside the same commit, `packages/core/src/receive.ts:183-201`); the hit number only changes the trigger's source | 
| W4 | `reply.after-receipt-commit#1` | the marker reply's Receipt committed, nothing sent | one marker in the thread, one ack, nothing pending | `packages/core/test/concurrent-flow.test.ts`:"CF7: a reply cut off after its Receipt commit is sent once after the reopen, and a later reply with the same provider id still posts" (+ `recovery-points.test.ts` same point) | DELETE | Same point/hit; core asserts "posted once" across a real reopen; nothing was sent yet, so the real messenger adds nothing (the ack bypasses `reply()`, `packages/core/src/create-ticket.ts:100-141`) |
| W5 | `outbox.after-send#2` | the marker's send landed, status commit lost | one marker; one ack; thread holds 2 bot posts | `recovery-points.test.ts`:"crash at outbox.after-send#2 (the result's Receipt): Recovery posts it once" (+ `extensions/messenger/test/send-retry.test.ts` in-doubt suite; e2e `K-O3b`/`K-O3d`) | DELETE | Same failpoint and hit, same outcome; the fake messenger implements the same protocol (`packages/extension-api/src/testing/fake-messenger.ts:291-314`) and the real one is covered by send-retry; `K-O3b`/`K-O3d` already do it in the real assembly with stronger extras |
| W6 | `watchdog.before-raise#1` → recover killed at `watchdog.after-raise#1` | two-kill cascade | as W1 then W2, in one flow | none equivalent; nearest `stop-recovery.test.ts`:"QX6: the Recovery pass dies in the middle of finishing the stop" (crash *during* Recovery, different area) | SOAK — **REPRESENTATIVE** | Only point here that kills a *recovery* pass in the watchdog area; it subsumes W1's phase and W2's phase, so the area keeps real-process coverage with one test |
| W7 | `watchdog.after-raise#1` | progress scenario: id anchored on the Report time (`…:r<ms>`) | same as W2, id `^stalled:<id>:1:r\d+$` | `extensions/watchdog/test/stalled.test.ts`:"T3 a new Report or a new Assignment is a new episode" (anchor determinism) + W2's equivalents | SOAK | Same failpoint as W2 with only a scenario variation; the `r<ms>` anchor is covered by T3 and core's persisted latch (`packages/core/test/executor-sessions.test.ts:50`) |

Counts: **DELETE 6** (X1, X2, X4, X5, W4, W5) · **KEEP 1** (X3) · **SOAK 8** (X6, X7, W0, W1, W2, W3, W6, W7).

Representatives: **X6** and **W6**. X6 is the only delete-candidate in the executors area whose content (a kill *inside* an extension method after the effect landed, core records nothing) has no in-process equivalent — keep it beside X3 so the area keeps both the "deliver" and "stop" boundary. W6 is the only point where the process is killed during Recovery itself, and its run-phase kill is W1's, so keeping W6 lets W1 and W2 go without losing the phase they cover.

## Surprises

1. **A test titled "crash at `<point>#1`" does not crash for deliver/stop/retry/compaction.** `packages/core/test/recovery-kit.ts:213-225` runs the S1a story to completion and closes cleanly for any `deliver.*`, `stop.*`, `retry.*`, `compaction.*` point (QX9 admits it). Grepping a failpoint name finds `recovery-points.test.ts` first and it is a false positive; the real coverage is in `follow-recovery`, `stop-recovery`, `attention-recovery`, `compaction-recovery`. I only counted a match after reading the scenario.
2. **The executors suite's invariants are at-least-once.** `collect()` in `packages/e2e/test/executors/child.ts:246-258` Set-dedupes `started`, `delivered` and `reported`, so a duplicate `ext.start`/`ext.deliver`/`ext.stop` or a repeated Report cannot fail any test. Only `stage`, `main.triggers === 2`, `main.created === 1`, `main.reports === 1`, `ackReceipt === null`, `pendingReceipts === []` and the empty `exec.call` list are exact counts. X3/X6 keep their value *despite* this, not because of the assertions.
3. **`reRaiseIsDuplicate` (W2, W3, W7) is near-vacuous.** The Watchdog's `raised` set is memory only (`extensions/watchdog/src/watchdog.ts:59`), so every new process re-raises unconditionally; the extra only re-proves the core's TriggerDoc dedupe, which `assertWatchdog`'s "one card in Main" + `accepted.length <= 1` already imply.
4. **`ext.*` and `watchdog.*` are not core failpoints.** `packages/core/src/failpoints.ts` has neither, so "a non-e2e crash at the same point" is impossible for X2/X3/X6/W1/W2/W6/W7 by construction — the nearest evidence is always the adjacent core failpoint plus the hook's in-process test. That is why four of them are SOAK rather than DELETE.
5. **The watchdog kill file adds almost nothing the real-assembly e2e doesn't already do.** `watchdog.e2e.test.ts` E-STALL/E-REOPEN/E-CONN cover notice-once, dedupe after a session reopen, and a pending-Receipt send after a reopen, on the same host + SQLite; and the recovery suite's `K-O1`, `K-O3b`, `K-O3d` cover the reply/outbox points with *stronger* extras (`repostedByNonce`, `foundInHistory` with `nonceWindowMs: 0`).
6. **No kill point here is unhittable.** Every point is armed in a phase that provably reaches it (child exits 3 otherwise, which `expectKilled` fails on); W6's `recoverKills` entry is hit inside the recover process, which the same failpoint counter allows.