# Durable overlap and necessity of the remaining kill tests

Status: 2026-11-16, after the 13 deletions in a17b141. Three read-only reviewers classified each remaining kill test:
A) does a pi-durable guarantee decide the outcome, or Pivot code; B) is it needed. Their raw output follows.
These reviewers judged "redundant" more loosely than the refuting pass in delete-check.md (which found most core twins
assert less); where the two disagree, delete-check.md wins.

## recovery, codemode, compaction

# Kill-test audit — recovery/, codemode/, compaction/

Baseline for "core covers it": `packages/core/test/recovery-kit.ts:56` `crashAt` arms the storage so every commit after the failpoint rejects and then reopens the same storage — a crash as far as Pivot's state machine is concerned, but **not** a process death (MemoryStorage, same process, no real model/tool in flight). `assertRecovered` (recovery-kit.ts:236) asserts the same set as the e2e common invariants (assertions.ts:59).

| id | killAt | A: Durable overlap | B: necessity | reason |
|---|---|---|---|---|
| K-R2 | receive.after-commit#1 | MIXED — commit survival is Durable ("Storage", WAL); one Trigger→one Ticket→one ack/result is Pivot (`receive.ts` cursor+dedupe, `assertInvariants`) | REDUNDANT with core recovery-points.test.ts:25 "crash at receive.after-commit#1" and recovery-cursors.test.ts:44 | same point, same S1a story, same invariants; kept only as the one whole-host smoke |
| K-R3a | main.call:1 | MIXED — retry of the cut-off model request is Durable ("Failures and Recovery", 214+); Trigger dedupe is Pivot (`receive.ts`) | LOW-VALUE, REDUNDANT with K-R3b | committed state at the kill is identical to receive.after-commit; nothing new asserted |
| K-R3b | main.call:3 | MIXED — model retry Durable; the relay's `reply` idempotency key surviving the retry is Pivot (`main-answer.ts:23,38`) | NEEDED | no core test can crash inside a model request; the reply key is the only thing stopping a double post |
| K-C1 | create.after-open-thread#1 | PIVOT — `create-ticket`/messenger `openThread` dedupe (extensions/messenger/src/index.ts) | REDUNDANT with core recovery-points.test.ts:25 + messenger extension.test.ts:128 | both halves (one thread, "existing" on replay) already covered |
| K-C2 | create.after-commit#1 | PIVOT — ack Receipt ordering (`reply.ts`/outbox) | REDUNDANT with core recovery-points.test.ts:25 | only extra is "ack not posted before the kill", an ordering restatement |
| K-S3 | exec.after-submit#1 | MIXED — resume is Durable ("Persist and Resume", 115+); submission-key dedupe is Pivot (`executor-sessions.ts` ledger) | REDUNDANT with core recovery-points + recovery-ledger.test.ts:29 | core asserts the stronger "no second model call for the same key"; e2e only "≤2 turns" |
| K-E1 | exec.call:2 | MIXED — model retry Durable; work dir + real bash tool replay policy is Pivot (`executor-workdir.ts`, @pivot/coding-tools) | NEEDED (weak assertion) | only point where a real tool's effect spans a process death; but `printf hi > f` is overwrite-idempotent, so the extra cannot detect a re-run |
| K-E2 | exec.after-submit#2 | PIVOT — nudge/ledger (`executor-sessions.ts`) | REDUNDANT-ish with recovery-ledger.test.ts:29 (clean close, so not full) | adds a real crash before the nudge; soak-worthy only |
| K-P2b | report.after-commit#1 (extension report) | PIVOT — latch abort in Recovery (`recovery.ts`, `report.ts`) | REDUNDANT with core recovery-report.test.ts:9 (CP-P2) | same failpoint, same extension-report story; core asserts more (latches=1, assignments=0) |
| K-O3a | outbox.after-send#1 | PIVOT — `earlierAttemptAt` in the outbox (`reply.ts`/outbox) + nonce resend (messenger/src/index.ts:397) | REDUNDANT with recovery-outbox.test.ts:17 + messenger send-retry.test.ts:23 | both halves unit-covered; e2e only joins the seam |
| K-O3b | outbox.after-send#2 | same as K-O3a | REDUNDANT with K-O3a | only difference is which Receipt (result vs ack) |
| K-O3c | outbox.after-send#1, window 0 | PIVOT — in-doubt history lookup (messenger/src/index.ts:399) over real snowflake ids | NEEDED | the one point where the real id ordering (`afterId < threadId`) is exercised end to end |
| K-O3d | outbox.after-send#2, window 0 | same as K-O3c | REDUNDANT with K-O3c | scenario duplicate |
| cascade | 4 chained kills across opens | MIXED — restart counting is Durable; "progress resets the chain" + per-open idempotency is Pivot | NEEDED (soak) | only test chaining distinct points; no core equivalent, but combinatorial, not a merge gate |
| CP-D1 | create.after-commit#1, then posts while down | PIVOT — cursor catch-up (messenger `catchUp`, core `receive`) | NEEDED | the only crash-then-catch-up path; messenger catch-up.test.ts:38 restarts cleanly, not after a kill |
| CP-D2 | **no kill** (expectExit 0) | PIVOT — reconnect catch-up | REDUNDANT with messenger catch-up.test.ts:91 | kills nothing yet pays 3 child boots |
| CP-D3 | **no kill** | PIVOT — rejected receive holds the cursor | REDUNDANT with catch-up.test.ts:108 + extension.test.ts:150 | same assertion, in-process |
| CP-D4 | **no kill** | PIVOT — first-start seeding | REDUNDANT with catch-up.test.ts:23 + extension.test.ts:82 | same assertion, in-process |
| RL-below | settle.before-seal#1 ×2 | MIXED — restart counting Durable ("Failures and Recovery"); completion is Pivot | REDUNDANT with concurrent-recovery.test.ts CR4 + recovery-points settle.before-seal | "below the limit nothing faults" is already crash-tested in core |
| RL-at | settle.before-seal#1 ×3 | MIXED — the limit itself is Durable; one fault note, one reply, out of open-tickets is Pivot (`recovery.ts`, `messages.ts`) | REDUNDANT with recovery-terminal.test.ts:60 (a real crash loop, same point, same bound assertion) | e2e adds only real-process restart counting and a byte-equality recheck |
| CP-T1 | quiescent | DURABLE — everything is committed; a SIGKILL here differs from a clean close only by WAL durability ("Storage") | LOW-VALUE, REDUNDANT with recovery-terminal.test.ts:133 | state at kill ≡ clean close; the I5 part is the clean core test plus one Durable guarantee |
| CP-T2 | after-abort | PIVOT — Ended Tickets not restarted (`recovery.ts` assignment scan) | REDUNDANT-ish with recovery-terminal.test.ts:24 (clean) | the kill sits right after the terminal commit, so little in flight; keep in soak only |
| CM1 | kill -9 inside a codemode script | MIXED — journal resume and the interrupted-tool result are Durable (307-368, 277); bash declared **not** replay-safe and the Report/seal/one-answer are Pivot (coding-tools, `report.ts`) | NEEDED | nothing else crashes a script; it pins Pivot's replay choice and that evidence reaches the model |
| K0 | **no kill** (control) | PIVOT — compaction story | REDUNDANT with core compaction-summary/policy + CR3 | a non-kill control inside the kill suite |
| K1 | compaction.before-summary#1 | PIVOT — one compaction, pending turn answered once (`compaction` in core) | REDUNDANT with compaction-recovery.test.ts CR1 | same failpoint, same three-Ticket story, same assertions |
| K2 | compaction.after-summary#1 | PIVOT — same | REDUNDANT with CR2 | same |
| K3 | compacted (after the summary landed) | DURABLE mostly — the summary commit survives; "no second compaction" is Pivot policy | LOW-VALUE, REDUNDANT with CR3 | CR3 closes cleanly, but nothing is in flight at this kill either |
| K4 | compaction.before-summary on every open, restartLimit 1 | MIXED — `compactionFailure` is Durable ("Compaction", 606+); reading it as a degraded Health entry and retrying on the next Trigger is Pivot (`read-health`, compaction entry) | NEEDED | the Health/degraded→ok reaction through the real host; CR4 covers it in-process, this covers the host's board |

## Remove outright
`CP-D2`, `CP-D3`, `CP-D4` — they kill nothing (`expectExit(…, 0)`) and assert exactly what messenger `catch-up.test.ts:23/91/108` and `extension.test.ts:82/150` assert in-process; they are three child boots per repeat for zero crash coverage. `K0` — a no-kill control in a kill suite, duplicated by the core compaction tests. `K-O3b` and `K-O3d` — pure scenario twins of `K-O3a`/`K-O3c`. `K-S3`, `K-C1`, `K-C2`, `K-P2b` — same failpoint, same story, weaker assertions than the matching core test (recovery-points.test.ts:25, recovery-report.test.ts:9). `RL-below` — covered by concurrent-recovery CR4. `CP-T1` and `K3` — the kill lands where nothing is in flight, so they test only Durable's WAL plus a clean core test. `K-R3a` — strictly dominated by `K-R3b`.
Caveat: every "redundant with core" claim rests on reading; core's crash is an injected commit failure, so deleting should be gated on a miss check (break the code, see the core test fail), exactly as `.scratch/ci-rules/killpoints.md` ("Not decided") already says. I ran no tests.

## Merge set (kill-set.ts)
Should not be there, from my scope: **K-R2** — it is a same-point duplicate of recovery-points.test.ts:25, kept only as "whole assembly"; `K-E1` and `K-R3b` already boot the same assembly on the same scenario and run the receive phase normally, so the smoke value is already paid for.
Missing, from my scope: nothing. `K1`/`K2` are genuinely covered by CR1/CR2 and `K4` is the right compaction representative. Two notes: `K-E1`'s own extra assertion is insensitive to a re-run (`printf … >` overwrites) — tighten it to `>>` or assert the bash call count if it is to earn its merge slot; and `CM1` boots a second `codemode-off` child purely for a diagnostic size comparison, which belongs in soak.

## follow, stop, attention

# Kill-test audit — follow / stop / attention

Durable version checked: `node_modules/@earendil-works/pi-durable` 1.5.0. All core tools are `replay:"safe"` (`packages/core/src/tools.ts:46…271`), so an interrupted tool call always reruns and **Pivot's** ledgers decide the outcome; Durable only guarantees the substrate. Core counterparts below really crash (`crashAt` arms storage so every later commit rejects, `packages/core/test/recovery-kit.ts:52-86`); the `crashAndReopen` special case that does *not* crash (`recovery-kit.ts:206-225`) is never counted.

| id | killAt | A — Durable overlap | B — necessity | reason |
|---|---|---|---|---|
| KF0a | — (control, follow) | PIVOT `deliver.ts deliver()` + `ticket-task.ts settle` | NEEDED | only real-assembly (real bash, real messenger) run of the Resume story end to end |
| KF0b | — (control, follow-live) | PIVOT `driveDeliveries` | REDUNDANT with KF0a + core `follow-deliver.test.ts` | live path differs only in scenario; no crash |
| KF0c | — (control, follow-wait) | PIVOT `deliver.ts settled()` | REDUNDANT with KF0a + `follow-recovery.test.ts:FR11` | no crash; wait path is a scenario variant |
| KF1 | deliver.before-commit#1 | MIXED: lost uncommitted work = DURABLE "Storage"/"Persist and Resume"; one-delivery = PIVOT `deliver()` TriggerDoc ledger | REDUNDANT with `follow-recovery.test.ts:FR4` | same point, hit, variant, same invariants |
| KF2 | deliver.after-wait#1 | PIVOT `deliver.ts settled()` replay | REDUNDANT with FR5 | identical point/variant |
| KF3 | deliver.after-commit#1 | PIVOT `deliver()` resume commit + `recovery.ts recoverAssignments` | REDUNDANT with FR6 (which is stricter) | adds only real SQLite/real Executor; kept as merge representative |
| KF4 | ticket.before-start-commit#2 | PIVOT `ticket-task.ts:65` start commit/unseal | REDUNDANT with FR7 | same point/hit/variant |
| KF5 | ticket.after-start-commit#2 | PIVOT `ticket-task.ts:101 startAssignment` + Recovery | REDUNDANT with FR8 | FR8 asserts the same start-once-after-reopen |
| KF6 | exec.after-submit#2 | MIXED: dedupe = DURABLE "resubmitting with the same requestId" (README ~914); key = PIVOT `submitToExecutor` | REDUNDANT with FR9 | same failpoint and hit |
| KF7 | report.after-commit#2 | PIVOT `report.ts` + `report:<ticketId>:<seq>` stride | REDUNDANT with FR10 | same point/hit |
| KF8a | settle.before-seal#2 | PIVOT `ticket-task.ts settle` | REDUNDANT with FR12a | identical |
| KF8b | settle.after-seal#2 | MIXED: terminal commit survives = DURABLE "Storage"; I5 no-restart = PIVOT `recoverAssignments` | REDUNDANT with FR12b (asserts `starts===2`) | identical, core stronger |
| KF9 | deliver.after-commit#1 (live) | PIVOT `driveDeliveries` re-drive | REDUNDANT with FR2 (`deliveries===1`) | core assertion is tighter |
| KF10 | deliver.after-handoff#1 (live) | PIVOT: effect already ran, `rt.driven` is memory-only → re-call with same `entry.key`; builtin Executor keyed submit | REDUNDANT with `attention-recovery.test.ts:QR6` (+FR3) | mechanism proved in core; unique part is only the real Executor — keep as the one representative |
| KF11 | deliver.after-commit#1 → recover kill ticket.after-start-commit#1 | PIVOT (FR6∧FR8 paths) | REDUNDANT with KF3+KF5, `recovery-points.test.ts:65` | each kill covered; chain adds no new decision |
| KF12 | settle.after-seal#1, follow posted while down | PIVOT messenger catch-up cursors + `deliver()` resume | NEEDED | no core test posts while the host is down (`setConnected`/`down()` unused in `packages/core/test`) |
| KF0d | — (control, link) | PIVOT `deliver()` attach | REDUNDANT with core `follow-attach.test.ts` | no crash, fakes suffice |
| KF13 | deliver.after-commit#1 (attach) | PIVOT ThreadDoc subscription idempotence | REDUNDANT with FR13 | same point/variant |
| KF0e | — (control, stopped) | PIVOT `deliver()` `ticket_stopped` refusal | REDUNDANT with `follow-stopped.test.ts:SP1/SP2` | no crash |
| KF14 | deliver.before-commit#1 (stopped) | PIVOT refusal before any write (I9) | REDUNDANT with FR14 (+SP1 second reopen) | same point/variant |
| KS0a | — (control, stop) | PIVOT `stop.ts stop()` through Main's `stop_ticket` | NEEDED | the area's only real-assembly stop baseline |
| KS0b | — (control, stop-resumed) | PIVOT `stop.ts` on a Resume period | REDUNDANT with KS0a + `stop-tools.test.ts:TS2`, `stop-resumed.test.ts:SR1` | no crash |
| KS1 | stop.before-commit#1 (resumed) | PIVOT `stop.ts:96` (nothing committed yet) | REDUNDANT with QX1 (open variant) — variant only | nothing is committed at this point, so the variant cannot change the decision |
| KS2 | stop.after-intent-commit#1 (resumed) | PIVOT `carryOutStop`/`converge` + replayed `stop_ticket` tool + reply key | NEEDED (thin) | core calls `core.stop` directly (`stop-kit.ts` `playCrash`), never kills inside Main's tool call; TS5 replays it without a crash |
| KS3 | stop.after-conversation-abort#1 | PIVOT `stop.ts:85` | REDUNDANT with QX2/QX3 (loop includes the resume variant) | exact point+variant match |
| KS4 | stop.after-task-abort#1 (resumed) | PIVOT `abortAndWait` | REDUNDANT with QX4/QX5 — variant only | point covered; resume variant not crashed in core |
| KS5 | stop.after-intent-commit#1 (open) | PIVOT same as KS2 | REDUNDANT with KS2 + QX2/QX3 (open) | strictly weaker twin of KS2 |
| KS6 | quiescent + new ask while down | MIXED: kill = DURABLE "Storage"; payload = PIVOT catch-up + `candidates.ts` refused card + create path | NEEDED | the "new Ticket from a stopped thread, caught up after downtime" composition exists nowhere else |
| KS7 | exec.call:1 + stop while down | PIVOT catch-up + stop against a Ticket being recovered | NEEDED | no core crash test receives a *new* message after the crash |
| KS8 | stop.after-intent-commit#1 → recover kill after-conversation-abort#1 | PIVOT Recovery finishing a stop | REDUNDANT with QX6 (same two points, open variant) | variant-only difference |
| KS9 | stop.after-intent-commit#1 (two Tickets) | PIVOT per-Ticket lock/isolation | LOW-VALUE (KS5/KS2 + `concurrent-recovery.test.ts:CR6`) | stop-under-crash and crash-isolation each covered; product unlikely to break alone |
| KR0 | — (control, retry-failed) | PIVOT `retry.ts` | REDUNDANT with `retry-core.test.ts:RT1` (+KR3) | no crash |
| KR1 | retry.before-commit#1 | PIVOT `retry.ts:39` | REDUNDANT with QX7(before-commit) | same point/scenario |
| KR2 | retry.after-commit#1 | PIVOT `retry.ts:131` | REDUNDANT with QX7(after-commit)+QX8 | same point/scenario |
| KR3 | retry.after-handoff#1 | PIVOT `startRetry` start phase rerunning from its top | REDUNDANT with QX7(after-handoff) | core asserts brief-once; e2e adds the real Executor — keep as representative |
| KR4 | exec.after-submit#2 | MIXED, mostly DURABLE requestId dedupe | LOW-VALUE (subsumed by KR3) | `retry.ts:139-141`: no commit between this point and KR3's |
| KA0a | — (control, ask) | PIVOT `report.ts` attention + `deliver()` answers | NEEDED | the area's real-assembly ask→answer baseline |
| KA0b | — (control, block) | PIVOT same | REDUNDANT with KA0a + `attention-answer.test.ts:AW2` | no crash |
| KA1 | report.before-commit#1 | PIVOT `report.ts:46` + relay dedupe | REDUNDANT with `attention-recovery.test.ts:QR1` | exact point/hit/variant; kept as merge representative |
| KA2 | report.after-attention-commit#1 (ask) | PIVOT `report.ts:134` | REDUNDANT with QR2 | QR2's `askedWith()===1` is KA2's extra |
| KA3 | report.after-attention-commit#1 (block) | PIVOT same | REDUNDANT with QR3 | exact match |
| KA4 | quiescent (ask, waiting) | MIXED: kill-specific part is only DURABLE "Storage" (nothing in flight) | LOW-VALUE vs QR8 | QR8 closes cleanly, but at quiescence kill≡close except for WAL |
| KA5 | quiescent (block, waiting) | same as KA4 | LOW-VALUE vs QR7 | same |
| KA6 | deliver.before-commit#1 | PIVOT `deliver()` answer validation+ledger | REDUNDANT with QR4 | same point/hit/variant |
| KA7 | deliver.after-commit#1 | PIVOT `driveDeliveries` | REDUNDANT with QR5 (block variant, identical ledger path) | kind swap only |
| KA8 | deliver.after-handoff#1 (block) | PIVOT stable `entry.key` + extension re-call | REDUNDANT with QR6 (ask variant) | same mechanism as KF10 |
| KA9 | exec.after-submit#2 | MIXED, mostly DURABLE requestId dedupe | LOW-VALUE (subsumed by KA8/QR6) | nothing commits between the submit and the hand-off return |
| KA11 | deliver.after-commit#1 → recovery.after-assignments#1 | PIVOT `recoverAssignments` crash-in-Recovery | REDUNDANT with QR5 + `recovery-points.test.ts:65` (+e2e K-V1) | both halves crashed in core; cascade shape duplicated |

## Remove outright (27)

KF0b, KF0c, KF0d, KF0e, KF1, KF2, KF4, KF5, KF6, KF7, KF8a, KF8b, KF9, KF11, KF13, KF14 · KS0b, KS3, KS5, KS8, KS9 · KR0, KR1, KR2, KR4 · KA2, KA3, KA6, KA7, KA9, KA11 (31 counting controls).

Each either has a core test that crashes at the same failpoint, same hit, same scenario shape and asserts the same or more (FR*, QX*, QR*), or is subsumed by a neighbouring point with no commit between them (KR4⊂KR3, KA9⊂KA8, KS5⊂KS2, KF11⊂KF3∧KF5). The controls are clean runs, so comparing them with non-crashing core tests is legitimate; one control per area (KF0a, KS0a, KA0a) keeps the real-assembly baseline.

**Keep, but only in soak until core is fixed:** KS1 and KS4 — their failpoints are crashed in core only in the `open` variant; `playCrash` already supports `"resume"`, so two extra loop entries in `stop-recovery.test.ts` retire them.

**Keep:** KF0a, KF3, KF10, KF12, KS0a, KS2, KS6, KS7, KR3, KA0a, KA1, KA10. KA4/KA5 are deletable too (LOW-VALUE), with the small caveat that nothing else kills a process at attention quiescence.

## Merge set (`kill-set.ts`)

In-scope members: KF3, KF10, KF12, KS2, KS6, KS7, KR3, KA1, KA10 — nine of twenty.

- **Too many catch-up copies.** KF12, KS6, KS7, KA10 are four runs of one mechanism (messenger cursor catch-up after downtime; `extensions/messenger/test/catch-up.test.ts:38` already covers the transport half). Keep **KS7** (catch-up plus a kill inside a model call) and move KF12, KS6, KA10 to soak.
- **KF3 is exactly FR6** (core asserts more). Of the follow pair keep **KF10** — the only merge point where the extension-side effect had already run — and drop KF3 to soak.
- **KA1 is exactly QR1**; its merge value is "the whole attention story replayed on the real assembly", which KA0a (cheaper, no crash) gives almost as well. Either is defensible; running both is not.
- **Nothing is missing** from the merge set in this scope. KS2 is correctly there: it is the only place a stop is killed inside Main's `stop_ticket` tool call (core's `playCrash` always calls `core.stop` directly, `stop-kit.ts:524`).
- Note the merge-set comment claims core "crashes in-process over the same story" generally; that is false for `recovery-points.test.ts`, which runs cleanly for `deliver.*`, `stop.*`, `retry.*`, `compaction.*` (`recovery-kit.ts:206-225`). The real crash coverage is in `follow-/stop-/attention-recovery.test.ts`, which I used.

## concurrent, executors, watchdog

## A/B per kill test

| id | killAt | A — Durable overlap | B — Necessity | Reason |
|---|---|---|---|---|
| KC1 | *(none — control run)* | PIVOT — `concurrent/assertions.ts:assertWorkFiles` + `recovery/assertions.ts:assertInvariants` over two Tickets; no crash at all | LOW-VALUE, redundant with core `concurrent-flow.test.ts:CF1/CF2` (+ any other e2e control) | Not a kill test; its only increment over CF1 is real bash/SQLite in a child process. |
| KC2 | `exec.call:3` | MIXED — the two in-flight model calls being retried is Durable ("Failures and Recovery", README 214+); PIVOT decides both Tickets resume once, one ack+one result per thread, one work dir each (`recovery.ts`, outbox/Receipts) | NEEDED | Only a real process can die *inside* a model request with two Tickets in flight; core's kit crashes on commits, not mid-request. |
| KC3 | `ticket.after-start-commit#3` | PIVOT — Recovery restarts exactly the unstarted Assignments (`recovery.ts`, `assignment.ts`) | REDUNDANT with core `recovery/concurrent-recovery.test.ts:CR1` and `recovery/recovery-points.test.ts:"crash at ticket.after-start-commit#1"` | Same point, same decision; adds only 5 Tickets instead of 2 and SQLite. Scale, not a new path. |
| KC4 | `report.after-commit#2` | PIVOT — recorded result + latch abort + settle/seal (`report.ts`, `recovery.ts`) | REDUNDANT with core `concurrent-recovery.test.ts:CR3` and `recovery-points.test.ts:"crash at report.after-commit#1"` (also `recovery-points:"a second open changes nothing (I5)"`) | Identical failpoint and assertions, in-process, already with a neighbour. |
| KC5 | `after-abort` | PIVOT — an aborted Ticket is never restarted and invents no result, neighbour untouched (`recovery.ts`, `ticket-task.ts` abort handler) | REDUNDANT with e2e `recovery/terminal.kill.test.ts:CP-T2` (same kill, same assertions) + core `CR6`/`stop-concurrent.test.ts:CS1` for the neighbour | Only increment over CP-T2 is that a second Ticket completes beside it; no core test crashes after a *foreign* abort with a neighbour, so a thin sliver is new. |
| X1 | `create.after-commit#1` | PIVOT — the Ticket's Executor id survives the commit and routing never falls back to the default (`create-ticket.ts`, `assignment.ts`) | REDUNDANT with core `executor-per-ticket.test.ts:"a Ticket whose Executor is not available…"` (crashes at `create.after-commit`, asserts nothing ran on the default) and `recovery-points` `create.after-commit#1` | Same failpoint, same "never the default" assertion, in-process. |
| X2 | `ext.start#1` | PIVOT — Recovery re-starts an Assignment whose extension call was cut off, at most once (`recovery.ts`, `executor-sessions.ts`); Durable only guarantees the task resumes | NEEDED (but under-asserted, see gaps) | A kill *inside* an external extension's `start` — the external effect may have run with nothing committed; no core test can reach that. |
| X3 | `ext.deliver#1` | PIVOT — the delivery ledger/key replays the deliver effect once (`deliver.ts` delivery key `trigger:<id>`) | NEEDED | Core `follow-recovery.test.ts:FR2` crashes *at the commit*, never inside the extension's own `deliver`. |
| X4 | `deliver.after-commit#1` | PIVOT — ledger-driven deliver after reopen (`deliver.ts`, `recovery.ts`) | REDUNDANT with core `follow-recovery.test.ts:FR2` ("crash after the deliver commit: one extension.deliver effect") | Exactly FR2's point; adds only that the Executor is external. |
| X5 | `stop.after-intent-commit#1` | PIVOT — stop intent is completed by the next process (`stop.ts`, `recovery.ts`) | REDUNDANT with core `recovery/stop-recovery.test.ts:QX1/QX6` | Same failpoint family, already crashed in-process. |
| X6 | `ext.stop#1` | PIVOT — the stop finishes and seals after the extension call was cut off (`stop.ts`, `recovery.ts`) | NEEDED | Kill inside the extension's `stop`; core crashes only at the surrounding commits. |
| X7 | `quiescent` | DURABLE for survival ("## Storage", WAL, README ~856); PIVOT for "Recovery skips a stopped Ticket" (`recovery.ts`) | REDUNDANT with e2e `recovery/terminal.kill.test.ts:CP-T1` + core `recovery-points:"a second open changes nothing (I5)"`, `recovery-terminal.test.ts:133` | Nothing is in flight; a killed-at-rest process is the plainest WAL case. |
| W0 | *(none — control)* | PIVOT — `extensions/watchdog/src/detect.ts` one finding, `assertWatchdog` | LOW-VALUE, redundant with `watchdog.e2e.test.ts:E-STALL` | No kill; same story on MemoryStorage already. |
| W1 | `watchdog.before-raise#1` | PIVOT — detection is recomputed each tick from core reads, so nothing is lost and nothing phantom (`detect.ts`) | REDUNDANT with W6 (which contains this exact kill) and `E-STALL` after a restart | "The raise never reached the core" is the trivially implied half; the re-detect is W6's first leg. |
| W2 | `watchdog.after-raise#1` | PIVOT — `receive.ts:121` duplicate check over the stored Disposition | REDUNDANT with `watchdog.e2e.test.ts:E-REOPEN` + core `recovery/recovery-cursors.test.ts:44` and `extensions/watchdog/test/stalled.test.ts:T2`; and W6 contains it | Cross-process dedupe of a stable id is covered cleanly by E-REOPEN; the kill only replaces a clean reopen. |
| W3 | `receive.after-commit#2` | PIVOT — post-commit hand-over/relay replayed (`receive.ts:211`), relay reaches Main once | REDUNDANT with core `recovery-points.test.ts:"crash at receive.after-commit#1"` and `recovery-cursors.test.ts:44` | Same failpoint; only the Trigger's source differs (Watchdog vs person). |
| W4 | `reply.after-receipt-commit#1` | PIVOT — outbox Receipt sent exactly once (`reply.ts`, outbox) | REDUNDANT with core `recovery-points` same point #1 and `concurrent-flow.test.ts:CF7` ("a reply cut off after its Receipt commit is sent once") | Identical path; the notice text is the only difference. |
| W5 | `outbox.after-send#2` | PIVOT — in-doubt send resolved without a double post (outbox/Receipts) | REDUNDANT with core `recovery-points.test.ts` SECOND_HITS `outbox.after-send#2` and e2e `K-O3c` (real messenger in-doubt send) | The fake platform here cannot show what K-O3c shows. |
| W6 | `watchdog.before-raise#1` + recover-kill `watchdog.after-raise#1` | PIVOT — stable finding id across three generations (`detect.ts:56`) + `receive.ts` dedupe + a crash inside a recover pass | NEEDED | Only test where a *recover* process is itself killed mid-raise; subsumes W1 and W2. |
| W7 | `watchdog.after-raise#1` (progress scenario) | PIVOT — the id anchors on the Report time (`detect.ts:56` `r${report.receivedAt}`), so it is stable after a crash | REDUNDANT with `extensions/watchdog/test/stalled.test.ts:T3` + W2 | T3 already fixes the episode/anchor rule; W2 already crashes at this point. |

## Remove outright

- **KC3, KC4** — exact core failpoints already crashed with two Tickets (CR1, CR3) and once per point in `recovery-points`. Five Tickets is scale, not a path.
- **X1, X4, X5** — each is a core crash point already covered (`executor-per-ticket` create-crash, FR2, QX1/QX6); "the Executor is external" is covered by the surviving X2/X3/X6.
- **X7, W0, W1, W2, W7** — W0 has no kill; X7 duplicates CP-T1; W1/W2 are W6's legs; W7 duplicates `stalled.test.ts:T3`.
- **W4, W5** — the same outbox/reply failpoints as `recovery-points`, on a fake platform that cannot show what `K-O3c` shows.
- Keep **KC2, KC5(thin), X2, X3, X6, W3, W6**.

## Merge set (kill-set.ts)

- **Missing: X2 (`ext.start#1`).** The set keeps X3 and X6 as "an external Executor killed inside its own call", but `start` is the call whose duplicate costs the most (an agent run started twice). X6 (stop, an idempotent no-op effect) is the weakest of the three; swap X6 → X2, or add X2.
- **KC2 and W6 belong there**; both are unreachable from core.
- **Defect across X2/X3/X6:** `child.ts:collect()` dedupes with `new Set` (`started`, `delivered`, `tickets`) and `delivered.length === 1` is over that set, so a *repeated* `start`/`deliver` after recovery is invisible — exactly the at-most-once property these three exist to protect. `external.reported === [1]` is likewise enforced by the fake's own memory file, not by Pivot. Until `collect()` reports raw call counts, X2/X3/X6 prove only "reached the external Executor, never the default".
- Similar, milder: `assertWorkFiles` compares file *content*, so a Ticket whose bash reran and rewrote the same bytes passes.

**Verdict:** the analysis above is read-only; no tests were executed (e2e excluded by the caller, core unit files not run — redundancy claims are from reading titles and bodies, not from runs).

