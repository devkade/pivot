# Phase 4: which kill tests the strengthened core kits cover

Status: 2026-11-17, branch ci-rules at c199015; a second round (branch reduce-2) added the core twins listed under "Not acted on" and deleted 19 more kill tests. Six refuting verifiers (opus), one per suite, raw output below. Acted on
in 7030154 (core additions that unlocked follow KF*, KA2/KA3, KF8a) and 159bed2 (28 deletions, merge set 17).

Not acted on, cheap core additions that would free more e2e points:
- recovery-points/quiet-reopen: call assertMainNoDuplicates, homeChannelEmpty and exact posts in assertRecovered.
- a core abort-then-crash story (CP-T2, KC5); a crashed stop with a neighbour Ticket (KS9); QX7's pre-crash start side
  (KR3); CU1/CU3 exact posts, deliveries and seal (KF12, KA10); Main cards and deliver/stop tail after a create crash on
  an external Executor (X1); a quiet reopen and exact posts in EX1-EX3 (X2/X3/X6 fidelity aside).
- The watchdog area has no core crash coverage at all (W3-W7 stay).
- The follow-up disposition read (e2e assertFollow) is not asserted in core; 7030154 asserts one Ticket instead.

## recovery

# Deletion audit — `packages/e2e/test/recovery/` + `packages/e2e/test/codemode/` (worktree `pivot-ci-rules`, HEAD c199015)

All core twins below were executed (bounded, read-only) and pass:
`perl -e 'alarm shift; exec @ARGV' 180 node --test-force-exit --test-isolation=none --test packages/core/test/recovery/{quiet-reopen,recovery-report,external-executor-recovery}.test.ts` → 11/11 pass (4.6 s); same runner on `{recovery-points,recovery-terminal,catchup-recovery,recovery-ledger}.test.ts` → 43/43 pass (8.9 s). A passing `crashAndReopen`/`fell` proves a real crash: `recovery-kit.ts:106-124` waits on the failpoint, then asserts the session ended `kind === "failed"`.

| id | killAt | core twin (file:line, title) | really crashes? | e2e assertions not covered by the twin | verdict |
|---|---|---|---|---|---|
| K-R2 | `receive.after-commit#1` | `core/test/recovery/recovery-points.test.ts:25` "crash at receive.after-commit#1…"; `quiet-reopen.test.ts:24-29`; `recovery-cursors.test.ts:44` | yes (`crashAt`+`fell`) | home-channel-empty, Main no-dup-Trigger, ≤1 `extension.start`/process (core has these helpers but not at this point); real bash evidence, real Discord/SQLite/host | **KEEP** (merge-set whole-assembly representative) |
| K-R3b | `main.call:3` (inside Main's model call) | none | n/a — core's only crash primitive is a storage failpoint; a scripted model cannot be killed mid-generation | a kill with an uncommitted model response in flight | **KEEP** |
| K-C1 | `create.after-open-thread#1` | `recovery-points.test.ts:25` (same point, same S1a story) | yes | none that core can observe: "Discord shows one thread" = `openedThreads.length === 1`; "replayed create got the existing thread" is entailed by that count plus completion | **DELETE** |
| K-C2 | `create.after-commit#1` | `recovery-points.test.ts:25`; `quiet-reopen.test.ts:24` | yes | none material: the extra ("the ack was posted after recovery") is entailed — a pre-kill post with a committed Receipt would be reposted and break core's one-ack check | **DELETE** |
| K-S3 | `exec.after-submit#1` | `recovery-points.test.ts:25` | yes | the first user turn ran ≤2 times. Core counts no generations here; `recovery-ledger.test.ts:29` proves submit-key dedupe only across a *clean* reopen | **KEEP** |
| K-E1 | `exec.call:2` | none | n/a (model-call kill) | real bash file content across the kill; real model-call interruption | **KEEP** (merge set) |
| K-E2 | `exec.after-submit#2` (nudge) | none at hit 2; nearest `recovery-ledger.test.ts:29` (clean reopen) | no crash in the twin | "Executor saw the brief and exactly one nudge" — nudge-key dedupe across a crash | **KEEP** |
| K-P2b | `report.after-commit#1` (extension-report) | `recovery-report.test.ts:9` "…cut off before the latch was aborted (CP-P2)" + `recovery-points.test.ts:25` | yes | none (core also asserts `latches: 1`, `assignments: 0`, one start; `shellEvidence:false` here so no bash dependency) | **DELETE** |
| K-O3a | `outbox.after-send#1`, nonce window open | `recovery-points.test.ts:25` (same failpoint) | yes | the in-doubt repost is **deduped by the real Discord nonce**; the fake messenger has no nonce | **KEEP** |
| K-O3c | `outbox.after-send#1`, `nonceWindowMs:0` | same | yes | the real extension reads thread history before the thread's first id instead of posting | **KEEP** (merge set) |
| CP-D1 | `create.after-commit#1`, then posts while down | `catchup-recovery.test.ts:58` (CU1), `:95` (CU2) | yes (CU1 crashes at `settle.after-seal`) | a **new ask in the home channel** posted while down becomes a second Ticket/thread via the real messenger's channel backlog; CU2's new ask is in a Ticket thread, whose cursor is seeded at creation | **KEEP** (merge set) |
| cascade | 4 kills across opens (`create.after-commit` → `outbox.after-send` → `exec.after-submit` → `report.after-commit`, order swapped on odd repeats) | none; nearest `recovery-points.test.ts:65` (2 crashes) and `recovery-terminal.test.ts:60` (repeats one point) | yes, but not the chain | four *different* points chained across successive opens below the restart limit, with the Executor held so no open finishes early | **KEEP** |
| RL-below | `settle.before-seal#1`, 2 kills, limit 3 | `recovery-points.test.ts:25` / `quiet-reopen.test.ts:24` (1 kill) | yes | a Ticket crashed twice *below* the limit still completes with full invariants; no core test crashes the same Ticket twice and then completes it | **KEEP** (weak — one core loop would retire it) |
| RL-at | `settle.before-seal#1` until faulted | `recovery-terminal.test.ts:60` (limit 2; bound, one ack/result/apology, one fault note, no re-note) | yes | host exit code 3 on fault; a further kill at `recovery.after-assignments` **after** the fault leaving the platform file byte-identical (core's in-Recovery crash, `recovery-points.test.ts:65`, is on a healthy Ticket) | **KEEP** |
| CP-T2 | `after-abort` (SIGKILL just after the abort's terminal commit) | `recovery-terminal.test.ts:24` "an aborted Ticket is not started again after a reopen" | **no** — clean `first.stop()`, no `crashAt`/`fell` | an aborted Ticket across a real crash (no core crash twin at all) | **KEEP** |
| CM1 | kill inside a codemode script (2nd of 3 nested calls) | none (`codemode-main.test.ts`, `codemode-stop.test.ts` never crash) | n/a | interrupted nested call → "script was interrupted", `bash (ok), bash (error)`, calls `["1","2"]`, codemode row/byte budget vs codemode-off | **KEEP** (merge set) |

## Counts
16 rows audited: **3 DELETE** (K-C1, K-C2, K-P2b), **13 KEEP**. Of the KEEPs, 6 are merge-set (K-R2, K-R3b, K-E1, K-O3c, CP-D1, CM1) and 7 soak-only, so deleting the three saves soak time only — dev-CI (`PIVOT_KILL_SET=merge`) time is unchanged by this scope.

## Merge-set recommendations (in scope)
Keep all six as they are. K-R2 is the only whole-assembly row left for the receive/create path once K-C1/K-C2 go, so it must not be dropped. Do **not** promote K-S3, K-E2, cascade, RL-*, CP-T2 or K-O3a into the merge set; their gaps are cheaper to close in core (below). No removals from MERGE_SET are justified by this audit.

## Three most important findings
1. **CP-T2 has no crashing twin.** `recovery-terminal.test.ts:24` stops the host cleanly before reopening, so nothing in core covers an aborted Ticket across a crash. Any claim that core's crash kits cover the terminal-state class is wrong for abort; a `crashAt("stop.after-task-abort")`-style abort story in core would retire CP-T2.
2. **The S1a point sweep still asserts less than e2e's `assertInvariants`.** `recovery-points.test.ts` and `quiet-reopen.test.ts` never call the new `assertMainNoDuplicates`, `homeChannelEmpty` or `assertExactPosts` (grep shows only follow/stop/attention/compaction use them), and never bound `conversations.length` per open. Adding those three calls to `assertRecovered` would make every remaining per-point row deletable on evidence rather than on judgement.
3. **Resubmission dedupe after a crash is still e2e-only.** No core test crashes at `exec.after-submit#2`, and none counts model generations after a crash (`SECOND_HITS` is outbox-only; `recovery-ledger.test.ts:29` is a clean reopen). K-S3 and K-E2 are currently the only evidence that a cut-off submission and its nudge do not re-generate.

## follow

## Verdict table — packages/e2e/test/follow (FOLLOW_POINTS, LINK_POINTS, STOPPED_POINTS)

Core twin file paths are under `/Users/devkade/.pi/agent/wt/pivot-ci-rules/packages/core/test/`. "Really crashes?" = `crashFollowUp` (follow-kit.ts:250) uses `crashAt` directly, not `crashAndReopen`, so the deliver./settle. skip does **not** apply; `fell` (recovery-kit.ts:107-124) waits for the failpoint and asserts `end.kind === "failed"`. All 16 FR tests and 4 CU tests ran green (6.9 s / 0.4 s).

| id | killAt | core twin (file:line, title) | really crashes? | e2e assertions not covered by the twin | verdict |
|---|---|---|---|---|---|
| KF0a | — (control) | follow-resume.test.ts (clean), FR rows' recovery opens | n/a (no kill) | the only crash-free real-process run of the follow story (harness baseline) | KEEP (control, not a kill test) |
| KF1 | deliver.before-commit#1 | recovery/follow-recovery.test.ts:122 FR4 | yes (`deliver.before-commit`,1,resume) | shared gap **S** only | DELETE after S |
| KF2 | deliver.after-wait#1 | follow-recovery.test.ts:126 FR5 (wait) | yes | S | DELETE after S |
| KF3 | deliver.after-commit#1 | follow-recovery.test.ts:130 FR6 | yes | core-observable: none (FR6 asserts `startsBeforeCrash===1` and post-crash starts `[[2,"resume"]]`). Left: real SQLite WAL across a true SIGKILL, real bash files, real messenger | **KEEP** (merge-set real-assembly representative for the area) |
| KF4 | ticket.before-start-commit#2 | follow-recovery.test.ts:137 FR7 | yes | S | DELETE after S |
| KF5 | ticket.after-start-commit#2 | follow-recovery.test.ts:141 FR8 | yes | extra covered (`startsBeforeCrash===1` + `.some(2,"resume")` + `assertStartsOncePerOpen`); S | DELETE after S |
| KF6 | exec.after-submit#2 | follow-recovery.test.ts:148 FR9 | yes | S | DELETE after S |
| KF7 | report.after-commit#2 | follow-recovery.test.ts:152 FR10 | yes | S | DELETE after S |
| KF8a | settle.before-seal#2 | follow-recovery.test.ts:160 FR12a | yes | **"no Assignment started for a period whose result was recorded"**: FR12a has no start count; `assertStartsOncePerOpen` allows 1, and `view.assignments` only counts retries (ticket-task.ts:86, retry.ts:112), so it cannot catch a re-start of Assignment 2; + S | **KEEP** (flips to DELETE with FR12b's `starts.length===2` line added to FR12a) |
| KF8b | settle.after-seal#2 | follow-recovery.test.ts:164 FR12b | yes | extra covered (`executor.starts.length===2`); S | DELETE after S |
| KF9 | deliver.after-commit#1 (live) | follow-recovery.test.ts:114 FR2 | yes | "Recovery drove the ledger": `deliver.after-commit` precedes `driveDeliveries` (src/deliver.ts:273-277), so FR2's `deliveries===1` must be post-reopen; + S | DELETE after S |
| KF10 | deliver.after-handoff#1 (live) | follow-recovery.test.ts:118 FR3 | yes | the old refutation is closed: `assertFollowDeliveries` now asserts one distinct key, quiet reopen pins delivery/start counters, exact posts pinned; "handed before the kill" holds by construction of the point; + S | DELETE after S; **drop from MERGE_SET** |
| KF11 | deliver.after-commit#1 **+ recover-kill ticket.after-start-commit#1** | none | n/a | **no core test crashes twice in a follow/resume story** (double crashes exist only at recovery-points.test.ts:72-77 and stop-recovery.test.ts:149) | **KEEP** |
| KF12 | settle.after-seal#1 + post while down | recovery/catchup-recovery.test.ts:58 CU1 | crash yes at `settle.after-seal`#1; catch-up itself is a clean open (by design) | exact per-thread post list and home-channel-empty; `deliveries === 0` for a resume; `tickets.length === 1` | **KEEP** (flips to DELETE with `assertFollowPosts`-style exact posts + `deliveries===0` in CU1) |
| KF13 | deliver.after-commit#1 (link) | follow-recovery.test.ts:168 FR13 (attach) | yes | the second result and follow-ack **routed to the attached thread X**, and X holding exactly 2 bot texts: core's scripted Main replies in the start thread (follow-kit.ts:322-327 documents the divergence); FR13 only asserts the relay *names* X | **KEEP** |
| KF14 | deliver.before-commit#1 (stopped) | follow-recovery.test.ts:177 FR14 | yes | `outcome === null` after the crash (core reads no view for `stopped`); `ticket_stopped` refusal text is covered elsewhere (follow-stopped.test.ts:48, non-crash); file-never-written ≡ "the Executor never saw the message"; + S | DELETE after S |

## Counts

16 rows: **8 DELETE after the shared fix S** (KF1, KF2, KF4–KF7, KF8b, KF9, KF10, KF14 → 9 actually: KF1, KF2, KF4, KF5, KF6, KF7, KF8b, KF9, KF10, KF14 = **10**), **6 KEEP** (KF0a, KF3, KF8a, KF11, KF12, KF13). Of the KEEPs, three (KF8a, KF12, and KF8a's sibling condition) become DELETE with a one- or two-line core addition; KF3, KF11, KF13 stay on their own merit.

**Shared gap S** (blocks the ten DELETEs as the code stands today, one fix for all): `assertRecovered` in follow-recovery.test.ts:46-88 never asserts (a) **exactly one Ticket exists** after Recovery, nor (b) the follow-up's **disposition read** `{kind:"main-session", started:[], delivered:[ticketId]}` (e2e assertions.ts:160). Both are core-observable (`storage.scanTasks`, `core.read({kind:"disposition"})`, used in attention-answer.test.ts:69 and compaction-long-run.test.ts:55). A regression that answered a follow-up by creating a second, completed Ticket would pass every FR row and fail every KF row.

## Merge-set recommendations (my scope: KF3, KF10)

- **KF3 — stay.** It is the follow area's only real-assembly kill: real SQLite durability of the resume commit across an actual SIGKILL, real bash files (`hello.txt`/`world.txt`), real shell evidence, real messenger thread creation. Deleting the other rows is only sound while this representative stays.
- **KF10 — drop from the merge set and delete.** Its refuting gap (FR3's `deliveries >= 1`) is closed by `assertFollowDeliveries`' one-distinct-key check plus the quiet-reopen counters; the "external effect already landed" class keeps real-process representatives in X2/X3/X6.
- No addition needed; KF11, KF12, KF13 are KEEP but soak-only is adequate (KF12's real catch-up class is already represented by CP-D1, KF11's double-kill class by the recovery suite's cascade rows).

## Three most important findings

1. **The old blanket gaps G1–G3, G8–G10 are genuinely closed.** `assertQuietReopen` (recovery-kit.ts:355), `assertFollowPosts`, `assertFollowDeliveries`, `assertUnsealedAtResume`, `assertStartsOncePerOpen`, `assertMainNoDuplicates` are called for every FR row (follow-recovery.test.ts:98-104), with `quiesce` before the comparison. That turns 10 of 16 rows from WEAKER to deletable modulo one shared fix.
2. **Two per-point assertions are still strictly uncovered:** KF8a's "no Assignment started for a period whose result was recorded" (FR12a has no start bound and `view.assignments` cannot see a same-number re-start) and KF13's result/ack routing into the attached thread (core's scripted Main deliberately replies in the start thread).
3. **KF11 has no twin at all.** No core test crashes a second time inside the Recovery open of a resume story; `crashFollowUp` crashes once by construction.

## stop

**Verdict:** FAIL (as a blanket "the stop/retry kill tests can go": 5 of 12 are safely deletable, 7 are not)

All core twins below were run and pass: `perl -e 'alarm shift; exec @ARGV' 180 node --test-force-exit --test-isolation=none --test packages/core/test/recovery/stop-recovery.test.ts` (16/16 pass) and `.../catchup-recovery.test.ts` (4/4 pass). "Really crashes" = `playCrash` → `crashAt(point)` + `fell` (asserts `end.kind === "failed"`, storage rejects every later commit), i.e. not a clean close; none of these points is in `crashAndReopen`'s skip list (it skips `stop.`/`retry.` only for the S1a story, QX9).

| id | killAt | core twin (file:line, title) | really crashes? | e2e assertions not covered | verdict |
|---|---|---|---|---|---|
| KS0a | none (control) | — | n/a (no kill) | whole stop story through the real host/Discord/SQLite | KEEP |
| KS1 | stop.before-commit#1 (resumed) | `packages/core/test/recovery/stop-recovery.test.ts:65` QX1 (resume) | yes | nothing committed, so the *whole* stop must be re-driven: the person's STOP Trigger is redelivered, Main decides `stop_ticket` again, disposition is `main-session {started:[],delivered:[]}`, exactly one `stopConfirmFor` posted. QX1 bypasses that by calling `core.stop` by hand | KEEP |
| KS2 | stop.after-intent-commit#1 (resumed) | `stop-recovery.test.ts:88` QX2 (resume) + `:253` QX10 (tool path, open period) | yes (both) | the tool-call stop on a **Resume** period: QX10 has the Main reply/confirm dedupe only on an open period, QX2-resume posts no confirmation at all | KEEP |
| KS3 | stop.after-conversation-abort#1 (resumed) | `stop-recovery.test.ts:88` QX3 (resume) | yes | only Main's reply-dedupe one failpoint later than QX10 (same committed intent, same outbox dedupe) + real assembly | DELETE |
| KS4 | stop.after-task-abort#1 (resumed) | `stop-recovery.test.ts:108` QX4 (resume), `:124` QX5 | yes | same residue as KS3 | DELETE |
| KS6 | quiescent (then new ask in the stopped thread) | `recovery/catchup-recovery.test.ts:95` CU2 | **no** — CU2 closes cleanly (`first.stop()`), no crash anywhere | SIGKILL of a fully settled state on real SQLite (WAL durability), and a new ask in a stopped Ticket's thread through the real messenger after that kill | KEEP |
| KS7 | exec.call:1 + stop posted while down | `catchup-recovery.test.ts:171` CU4 | yes, but at `ticket.after-start-commit`, not inside the model call | kill **inside an Executor model call**; real-process catch-up of a stop | KEEP (merge set) |
| KS8 | stop.after-intent-commit#1, recover killed at stop.after-conversation-abort#1 (resumed) | `stop-recovery.test.ts:147` QX6 (open) | yes, twice (second `crashAt` through `reopen`, `assert.rejects`) | resume-period variant of the double crash (QX2/QX3-resume cover the point on a Resume period) + Main confirmation | DELETE |
| KS9 | stop.after-intent-commit#1, two Tickets | none: `recovery/stop-concurrent.test.ts` has no `crashAt`/`fell`; `recovery/concurrent-recovery.test.ts` crashes two Tickets but never stops one | n/a | **no core test crashes a stop while a neighbour Ticket is mid-run**; neighbour must Complete once, sealed, `execCallsUnchanged`, its result posted once | KEEP |
| KR1 | retry.before-commit#1 | `stop-recovery.test.ts:165` QX7 (failed) | yes | `retryStartedIn:"recover"` negative half (0 starts before the kill) — vacuous before the commit; real-bash `evidence`; RETRY Trigger disposition | DELETE |
| KR2 | retry.after-commit#1 | `stop-recovery.test.ts:165` QX7 + `:201` QX8 (faulted) | yes | same residue as KR1 | DELETE |
| KR3 | retry.after-handoff#1 | `stop-recovery.test.ts:165` QX7 (after-handoff) | yes | e2e asserts Assignment 2's `extension.start` ran **once before the kill** and re-attached after (`inRun===1`); QX7 only asserts the recovery-open side and `{1,2}` | KEEP (merge set) |

**Counts:** 12 tests in scope (9 STOP_POINTS, 3 RETRY_POINTS). DELETE 5 (KS3, KS4, KS8, KR1, KR2). KEEP 7 (KS0a, KS1, KS2, KS6, KS7, KS9, KR3). Deleting the 5 removes 5 × REPEATS real-process runs.

**Merge-set recommendations (scope: KS2, KS7, KR3)**
- **KS2 — stays, but its stated reason is now false.** `kill-set.ts` says "a stop killed inside Main's tool call, which core never crashes"; QX10 (`stop-recovery.test.ts:253`) now does exactly that. Its real remaining value is the Resume period plus the real assembly. **Better swap: replace KS2 with KS1.** KS1 is the only test anywhere that re-drives a stop end to end after a crash before any commit (Trigger redelivery → Main → `stop_ticket` → one confirmation); KS2's halves are both in core.
- **KS7 — stays.** Only real-process kill inside an Executor model call combined with catch-up of a stop; CU4 crashes at a different point with a fake messenger.
- **KR3 — stays.** Only real-process check that a handed-off retry Assignment reruns from its top under the same number.
- **Consider adding KS9** (or, cheaper, closing the gap in core): no core test crashes a stop with a second Ticket in flight.

**Three most important findings**
1. **The core kits still stop through `core.stop` directly.** QX1–QX6 post no stop confirmation at all, so "Main handled the person's stop once and confirmed once" is verified in core only at `stop.after-intent-commit` on an open period (QX10) and in CU4. That is why KS1 and KS2 cannot go: at `stop.before-commit` nothing is committed and the replay path *is* the Trigger→Main path core skips.
2. **Two named coverage holes in core, both cheap to close:** (a) no crashed stop with a neighbour Ticket (KS9's story — `stop-concurrent.test.ts` never crashes, `concurrent-recovery.test.ts` never stops); (b) QX7 does not assert the pre-crash side of `retry.after-handoff` (`startsBeforeCrash` already holds the data). Closing both would free KS9 and weaken KR3's case.
3. **KS6's twin never crashes.** CU2 closes cleanly, so the claim "core's crash kits close the gap" does not hold for KS6: what is left there is SIGKILL-at-quiescence durability on real SQLite, a class no merge-set member currently exercises (KF3 kills mid-story, not at rest).

**Gaps in this review:** I did not execute any `packages/e2e` test (instructed), so "e2e asserts X" is read from source (`stop/assertions.ts`, `stop/kill-points.ts`, `recovery/child.ts`, `recovery/scenarios.ts`), not from observed runs. `strayOk` in `stop-recovery.test.ts:54` documents a timing-dependent post; if that race flips, the resume-variant exact-post assertions become flaky, which would weaken the DELETE verdicts for KS3/KS4/KS8.

## attention

## Verdicts

| id | killAt (scenario) | core twin (file:line, title) | really crashes? | e2e assertions not covered by the twin | verdict |
|---|---|---|---|---|---|
| KA0a | none — control (ask) | `packages/core/test/attention-answer.test.ts:42` AW1 (+AW2 for block) | n/a (no kill) | real SQLite/Discord/host/bash assembly for the whole ask→answer→seal story with no crash semantics | **KEEP** (cheapest real-assembly baseline; only redundant if KA1 is kept) |
| KA1 | `report.before-commit#1` (ask) | `packages/core/test/recovery/attention-recovery.test.ts:143` QR1 | **yes** — `crashAttention`→`crashAt`+`fell` (`recovery-kit.ts:96,110`; `fell` asserts session end `kind==="failed"`) | nothing core can observe; it is the merge set's attention representative | **KEEP** (merge representative) |
| KA2 | `report.after-attention-commit#1` (ask) | `attention-recovery.test.ts:147` QR2 | yes (same mechanism, hit #1 at `report.ts` attention commit) | only: no second clean reopen (e2e `recoverTwice` + I5 "no `extension.start` in recover2"). KA2's own extra (`askedWith()===1`) is covered | **DELETE** (cond.: add `{ quietReopen: true }` to QR2) |
| KA3 | `report.after-attention-commit#1` (block) | `attention-recovery.test.ts:151` QR3 | yes | same single gap as KA2; the blocked relay-status assertion is now covered by `assertWaitingStatusRelayedOnce` (`:66-77`) | **DELETE** (cond.: `quietReopen` on QR3) |
| KA6 | `deliver.before-commit#1` (ask) | `attention-recovery.test.ts:155` QR4 (`answer-ask`, answer posted before the kill) | yes | none (exact posts, home channel, Main dedupe, one ledger key, answer-once, one period+seal, quiet reopen all present) | **DELETE** |
| KA7 | `deliver.after-commit#1` (ask) | `attention-recovery.test.ts:159` QR5 (`answer-block`) | yes | none named; residual = kind swap (block vs ask) at this exact point; the ask kind is crashed at the neighbouring deliver points (QR4, QR6) | **DELETE** |
| KA8 | `deliver.after-handoff#1` (block) | `attention-recovery.test.ts:163` QR6 (`answer-ask`) | yes | none named; KA8's extra (one submission key) is QR6's `new Set(deliveries.key).size===1`; residual = kind swap | **DELETE** |
| KA10 | `quiescent` + answer posted while down (ask-down) | `packages/core/test/recovery/catchup-recovery.test.ts:146` CU3 | **no** — `playAttention(undefined,…)` closes cleanly (`attention-kit.ts:419` `first.stop()`); e2e SIGKILLs at quiescence | CU3 omits: home-channel silence, the exact 3-post thread, `periods == [start/completed]`, `sealed`, `assertMainNoDuplicates`. Plus the kill itself (real WAL durability at quiescence) | **KEEP** (cond. DELETE once CU3 gains those five assertions) |
| KA11 | `deliver.after-commit#1`, then `recovery.after-assignments#1` on the first recover (block) | nearest: `recovery-points.test.ts:65` (cascade in the S1a *create* story) + QR5 | yes (both halves, but in different stories) | no core test crashes Recovery *while it re-drives a committed answer delivery*: the cascade of a half-done deliver ledger entry across two crashes is e2e-only | **KEEP** |

**Counts (9 rows in scope):** DELETE 5 (KA2, KA3, KA6, KA7, KA8 — two of them conditional on a one-line QR2/QR3 change) · KEEP 4 (KA0a, KA1, KA10, KA11).

**Merge set:** in-scope membership is KA1 only. It should **stay** — it is the attention area's one real-assembly crash replay, and if the five DELETEs land it becomes the only crash through the real host on this path. Do **not** add KA10 or KA11 to the merge set: KA10's catch-up class already has CP-D1 and KS7 in the merge set, and KA11's cascade is cheap to keep soak-only. If KA1 stays in the merge set, KA0a is the natural next deletion candidate (it only re-baselines the same assembly without a crash); I keep it because it is the only non-crash diagnostic that separates "assembly broken" from "recovery broken".

**Evidence run (bounded, read-only):** `perl -e 'alarm shift; exec @ARGV' 180 node --test-force-exit --test-isolation=none --test test/recovery/attention-recovery.test.ts test/recovery/catchup-recovery.test.ts` in `packages/core` → 16/16 pass, 687 ms. No e2e test was run; no file was modified.

**Three most important findings**

1. **The strengthening is real for the deliver points.** `crashed()` (`attention-recovery.test.ts:116-141`) now applies `finishStory` + `assertMainNoDuplicates` + `homeChannelEmpty` + `assertAnsweredOnce` + `assertWaitingStatusRelayedOnce` + `assertExactPosts` + optional `assertQuietReopen`. That closes every gap the earlier refutation named for KA6/KA7/KA8 that core can observe (exact posts, relay status line, second reopen, Main dedupe, one ledger key, answer-once, one period, seal).
2. **QR2/QR3 are the one remaining hole among the DELETEs.** They do not pass `{ quietReopen: true }`, so nothing in core proves that a second open after a crash at `report.after-attention-commit` does no work — exactly what e2e's `recoverTwice` + the "`extension.start` never ran in recover2 (I5)" check assert (`packages/e2e/test/attention/assertions.ts:151-156`). One flag on each restores parity.
3. **CU3 is weaker than its sibling catch-up tests and than KA10.** CU1/CU2/CU4 assert seal, periods and/or stage; CU3 asserts only counts of three texts plus the delivery key, and never checks the home channel, the exact post list, the period shape or the seal. It also never crashes, while KA10 SIGKILLs at quiescence — so deleting KA10 today would drop both the only attention-path "answer while down" durability check and a set of invariants core currently does not assert.

Residual, cross-cutting gaps that no in-scope DELETE depends on individually but that the merge set now carries alone: e2e's `assertStatusSequence` (status read *at program points*, waiting status entered at most once, no `idle`) has no core analogue, and the I4 `submitLate` probe (`{status:"unanswered", reported:false}`, no model call after the seal) is not run in any attention crash story — `finishStory` only checks `probe.sealed`.

## small

## Kill-test deletion audit — compaction (K1, K2, K4) and concurrent (KC2–KC5)

| id | killAt | core twin (file:line, title) | really crashes? | e2e assertions not covered by the twin | verdict |
|---|---|---|---|---|---|
| K1 | `compaction.before-summary#1` | `/Users/devkade/.pi/agent/wt/pivot-ci-rules/packages/core/test/recovery/compaction-recovery.test.ts:97` — "CR1: a crash at compaction.before-summary#1 leaves exactly one compaction and one answer for the pending message" | yes — `crashAt("compaction.before-summary")` + `fell` (asserts point hit, session `failed`); the kit's skip list does not apply (`crashAt` used directly, not `crashAndReopen`) | none that are point-specific. Residue: (a) C's *resumed* conversation is not re-probed for the seal (`submitLate`/`execCallsUnchanged`); core asserts it only in follow stories (`follow-recovery.test.ts:69`); (b) duplicate check excludes the pre-crash filler flood (`assertNoDuplicatePosts(world, baseline)`) because core's fillers all get the identical reply `"ok"`; (c) real host/SQLite/process — covered by K-R2, KF3, K4 | **DELETE** |
| K2 | `compaction.after-summary#1` | same file:97 (loop body) — "CR2: a crash at compaction.after-summary#1 …" | yes — same mechanism, second failpoint | same residue as K1 | **DELETE** |
| K4 | `compaction.before-summary#1`, `restartLimit 1`, 1 reopen kill | `compaction-recovery.test.ts:141` — "CR4: a compaction cut off past the restart limit shows degraded on the board; the next input retries it" | yes — repeated `crashAt`/`fell` until the limit | the `health` **event emitted at host open** with `tag=recover` reading `degraded` (core reads the board inside one live process, never at an open boundary); `restartLimit` arriving through the real host; degraded→ok across two real processes | **KEEP** (merge representative) |
| KC2 | `exec.call:3` | `concurrent-recovery.test.ts:76/80` (CR2/CR3) are the nearest, but crash at `settle.after-seal`/`report.after-commit` | n/a — core has **no failpoint inside a model call**; its crash is always a commit rejection | kill while two Executor model calls are in flight; per-Ticket real work files (`hello.txt`/`world.txt` written by real bash) after the kill; `extension.start` count per *process* | **KEEP** (merge representative) |
| KC3 | `ticket.after-start-commit#3` | `concurrent-recovery.test.ts:28` — "CR1: two Tickets cut off before their first start are both started once by Recovery" | yes — `barrierCrash("ticket.after-start-commit", 2)` + `fell` | five-Ticket fan-out with *partial* progress (two starts already committed, two asks not yet posted) — core's twin crashes both of two at the same point; per-Ticket real work files; per-pid start bound; `recover2` byte-equality (core CR1 does no second reopen) | **KEEP** (soak) |
| KC4 | `report.after-commit#2` | `concurrent-recovery.test.ts:80` — "CR3: a Ticket with a recorded result gets its latch aborted while its neighbour is resumed" (hit 1, two Tickets) | yes — `crashAt("report.after-commit",1)` + `fell` | hit #2 in a five-Ticket process (core's hit 2 exists only in the single-Ticket resume story, `follow-recovery.test.ts:153`); per-Ticket real work files; per-pid start bound; second-reopen byte-equality | **KEEP** (soak) |
| KC5 | `after-abort` (play point, after the stage reads `stopped`) | `recovery-terminal.test.ts:24` — "an aborted Ticket is not started again after a reopen" | **no** — clean `first.stop()` at :42, `submit:false`, single Ticket, no neighbour | the whole combination: an unclean death right after the abort's terminal commit, with a neighbour's Executor *mid-run*, then neighbour completes once (1 ack + 1 result, shell evidence, sealed) while the stopped Ticket is never restarted and its Report never reaches Main | **KEEP** (soak; only crash-after-abort check anywhere) |

### Counts
7 rows: **2 DELETE** (K1, K2), **5 KEEP** (K4, KC2, KC3, KC4, KC5). Core twins really crash for 5 of 7 rows; KC2 has no crash twin by construction, KC5's cited twin does not crash at all.

### Merge-set recommendations (my scope)
- **K4 — stays.** It is the only place `restartLimit` reaches compaction through the host and the only check of the open-time `health` event; CR4 covers the logic but not the open boundary.
- **KC2 — stays.** Core cannot crash inside a model call, and KC2 is the only two-Ticket in-flight-model kill with real per-Ticket work files.
- **KC3, KC4 — stay out** (soak). Their failpoints are crashed in core and also by merge-set rows K-R2/K-P2-class points; what they add is multiplicity and real bash, and real bash across a kill is already represented by K-E1.
- **KC5 — consider promoting**, or at minimum keep it in soak and do not delete it: no core test crashes after an abort, and the earlier audit already flagged the same hole for CP-T2. If one cheap merge slot is available in this area, KC5 buys more than KC3/KC4.
- Deleting K1/K2 is safe **only while CR1/CR2 remain the compaction crash coverage and K4 stays in the merge set**; if K4 ever leaves, no real-process compaction kill remains.

### Three most important findings
1. **K1/K2 are now genuinely redundant.** CR1/CR2 crash at the same failpoint and hit, in a three-Ticket pre-state, and after the strengthening they assert the same story: one compaction entry, the pending message answered once, the summary/STATUS? listing exactly A and B, `OLD:invoice` resuming C with exactly one new Assignment and period and two ready posts, no duplicate post in any known channel, Trigger dedupe per Main call, `pendingReceipts` empty, board `ok`, and a quiet reopen that moves no post, read or counter. That reopen is the e2e `recoverTwice` equivalent that the earlier refutation said was missing.
2. **Two residual gaps in CR1/CR2 are real but not point-specific**: C's resumed conversation is never re-probed for the seal (e2e checks `status:"unanswered"`, `reported:false`, `execCallsUnchanged`), and `assertNoDuplicatePosts` baselines out the whole pre-crash filler flood because core's driving loop replies `"ok"` to every filler. Both are fixture artefacts of the core story, and the seal-after-resume property is asserted at `follow-recovery.test.ts:69`; neither depends on the compaction crash.
3. **KC5's cited twin is not a crash.** `recovery-terminal.test.ts:24` stops cleanly, starts nothing (`submit:false`), and has no neighbour, so none of KC5's load-bearing claims — the abort's durability across an unclean death, the stopped Ticket not restarted by Recovery, no Report of it reaching Main, and the mid-run neighbour still completing exactly once — has a crash-based counterpart in core today. The smallest fix that would make KC5 deletable is a core test that aborts one of two Tickets with the other's model call in flight, crashes with `armedBy`/`fellArmed`, reopens, and runs `assertMixed`'s checks.

Checks run (read-only, bounded): `perl -e 'alarm shift; exec @ARGV' 180 node --test-force-exit --test-isolation=none --test packages/core/test/recovery/compaction-recovery.test.ts` → 4/4 pass, 397 ms; same command for `packages/core/test/recovery/concurrent-recovery.test.ts` → 6/6 pass, 4.4 s. No e2e test was run; no file was edited.

## extwd

**Verdict:** FAIL of the blanket "core kits now cover the X/W kill points" premise — 2 of 11 points in scope are deletable (X4, X5); 9 are not, and 5 of those (W3–W7) have *no* core counterpart of any kind.

| id | killAt | core twin (file:line, title) | really crashes? | e2e assertions not covered by that twin | verdict |
|---|---|---|---|---|---|
| X1 | `create.after-commit#1` | `/Users/devkade/.pi/agent/wt/pivot-ci-rules/packages/core/test/recovery/quiet-reopen.test.ts:25` ("crash at create.after-commit#1: one more open after Recovery settled changes nothing") + `/…/packages/core/test/executor-per-ticket.test.ts:159` ("a Ticket whose Executor is not available waits, shows in health, and runs on it again when it is back", `crashAt("create.after-commit")` at :166) | yes (both: `crashAt`+`fell`, `create.` is not in `crashAndReopen`'s clean-run skip list, recovery-kit.ts:214-220; both ran green) | Main-conversation cards after this crash: `triggers===2` with `triggerRefs` **in order**, `created===1`, `reports===1`, and no duplicate ref — quiet-reopen's S1a never reads Main cards, `assertMainNoDuplicates` is not called at this point, and executor-per-ticket is `messengerless`; also the deliver **and** stop tail on a non-default Executor after a create-point crash, `ackReceipt===null`/`pendingReceipts===[]` in that same story | **KEEP** (narrow) |
| X2 | `ext.start#1` | `/…/packages/core/test/recovery/external-executor-recovery.test.ts:87` (EX1) | yes, but not at this point: `armedBy` arms every later commit *after* `extension.start` returns; the process keeps running (no SIGKILL mid-call) | the real-process kill inside an external Executor's own call; plus `assertQuietReopen` (no second reopen in EX1), `assertExactPosts`/`homeChannelEmpty`, Receipt finality | **KEEP** (named class) |
| X3 | `ext.deliver#1` | `external-executor-recovery.test.ts:103` (EX2) | same as X2 (armed commit, not an in-call kill) | as X2; plus `delivered[0]` key shape `/^trigger:/` (EX2 asserts only one *distinct* key) | **KEEP** (named class) |
| X4 | `deliver.after-commit#1` | `/…/packages/core/test/recovery/follow-recovery.test.ts:114` (FR2, same point/hit, live) — with `assertFollowPosts`, `deliveries===1`, `assertMainNoDuplicates`, `assertStartsOncePerOpen`, `assertQuietReopen`; routing covered by EX2 | yes (`crashFollowUp`→`crashAt`+`fell`; 32/32 green) | none that core can observe: stage/one-delivery/Main-dedupe/exact posts/quiet reopen in FR2, "default Executor never ran" + one delivery key in EX2. Left over: real assembly only (SQLite, host, real bash), carried by the merge set's X3/KF3/KF10 | **DELETE** |
| X5 | `stop.after-intent-commit#1` | `/…/packages/core/test/recovery/stop-recovery.test.ts:88` (QX2/QX3, both `open` and `resume`, same point/hit) with `checkStopStory` (exact posts, period shape, Main dedupe) + `assertQuietStopReopen`; `QX10` adds the Main-tool stop at the same point; EX3 adds external routing + "default never ran" | yes (`playCrash`→`crashAt`+`fell`, which asserts the session ended `failed`; green) | none core can observe (the "stop adds nothing to Main" claim is now the dedupe + exact-posts pair; routing is EX3's). Left over: real assembly only | **DELETE** |
| X6 | `ext.stop#1` | `external-executor-recovery.test.ts:123` (EX3) | same as X2 (armed commit after the call returns) | the in-call real kill; `assertQuietReopen`, exact posts, Receipts | **KEEP** (named class) |
| W3 | `receive.after-commit#2` | none in a Watchdog story; nearest `quiet-reopen.test.ts:25` (`receive.after-commit#1`, S1a) and `recovery-cursors.test.ts:44` | yes, but a different story | all of `assertWatchdog` (`packages/e2e/test/watchdog/assertions.ts:34-79`): stable finding id `^stalled:<t>:1:none$` identical in every process, exactly one raise, idle last tick, `dispositions[id]==="main-session"`, marker once in the thread and once platform-wide, `posted.length===2`, Ticket still `open`, ref once in Main's final call, `accepted<=1`; plus `reRaiseIsDuplicate` | **KEEP** |
| W4 | `reply.after-receipt-commit#1` | none in a Watchdog story; nearest `quiet-reopen.test.ts:25` (same point, S1a) and `concurrent-flow.test.ts:301` | yes, different story | same `assertWatchdog` list | **KEEP** |
| W5 | `outbox.after-send#2` | none in a Watchdog story; nearest `quiet-reopen.test.ts:25` (`outbox.after-send#2`) | yes, different story | same `assertWatchdog` list, plus the real messenger's nonce/history in-doubt resolution under a kill | **KEEP** |
| W6 | `watchdog.before-raise#1` → recover killed at `watchdog.after-raise#1` | none (not a core failpoint; no core test imports `extension-watchdog`) | n/a | everything: the only kill of a Recovery pass in the watchdog area | **KEEP** |
| W7 | `watchdog.after-raise#1` (progress) | none; `extensions/watchdog/test/stalled.test.ts:69` covers the `r<ms>` anchor without any crash | n/a (no crash in that test) | the `r<ms>`-anchored id being stable *across processes after a kill*, plus the whole `assertWatchdog` list | **KEEP** |

### Counts
11 in scope: **DELETE 2** (X4, X5) · **KEEP 9** (X1, X2, X3, X6, W3, W4, W5, W6, W7). Core twins that really crash at the e2e point: 2 of 11 (X4, X5); approximate-point crashes: 3 (X2/X3/X6 via `armedBy`); 1 partial (X1); 5 none (W3–W7).

### Merge-set recommendations (my scope)
- **X2, X3, X6 — stay.** EX1–EX3 lower their marginal value to "real SIGKILL fidelity", but the caller's own KEEP class ("an external Executor killed inside its own call") still has exactly one real-process home. If cost must fall, **X3** is the weakest of the three (deliver is doubly covered by EX2 *and* FR2).
- **W6 — stays.** It is the only kill of a Recovery pass anywhere in the watchdog area, and no core test loads the watchdog extension at all.
- X4 and X5 are soak-only today, so deleting them removes no merge-set coverage.

### Three most important findings
1. **The watchdog area has zero non-e2e crash coverage, by construction.** `grep -rln "extension-watchdog"` outside `packages/e2e` returns only `packages/host/test/config-schema.test.ts` and the extension's own `src/index.ts`; `extensions/watchdog/test/*` contains no `crashAt`/`fell`/kill. Every property in `assertWatchdog` — stable finding id across processes, one marker platform-wide, `main-session` disposition, Ticket still open — is asserted under a crash only by W2–W7. Deleting any W point removes coverage that no core kit replaces.
2. **EX1–EX3 are near-twins, not twins, of X2/X3/X6 — and they are the weakest of the new kits.** They are the only new crash file that calls neither `assertQuietReopen` nor `assertExactPosts`/`homeChannelEmpty` (external-executor-recovery.test.ts imports only `armedBy, fellArmed, mainThatRelays, RESULT_TEXT, shield, TEST_OPTIONS, TICKET_ID`), and their crash arms the storage *after* the extension call returns, so the process survives the "kill" point. Adding a second reopen and exact posts there is the cheapest way to make X3 droppable later.
3. **X1's only real gap is one line of assertions.** quiet-reopen crashes at `create.after-commit#1` with the full `assertRecovered` + byte-compared quiet reopen, and executor-per-ticket:159 crashes at the same point proving the default Executor never ran; what neither does is read Main's cards (`assertMainNoDuplicates` / card counts) or continue into deliver+stop. Add those to the executor-per-ticket crash test (or extend EX to `create.after-commit`) and X1 joins X4 and X5.

**Caveats:** I ran only core files (`external-executor-recovery`, `quiet-reopen`, `executor-per-ticket`, `stop-recovery`, `follow-recovery` — all green, 3/13/32 tests, ≤9.4 s each, all bounded by `perl alarm 180`); I ran no e2e test, so "the e2e test passes and asserts X" rests on reading its source, and the SIGKILL-vs-armed-commit fidelity difference is argued from code, not measured. Edited nothing.

