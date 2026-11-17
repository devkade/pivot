# Second check of the delete candidates

Status: 2026-11-16. Six read-only verifiers (one per suite, told to refute) re-read every DELETE row in killpoints.md and
ran the cited core tests. A mutation run (mutations.md) checks the same question by breaking recovery code.

## Result

| suite | rows | confirmed | weaker | refuted |
|---|---|---|---|---|
| recovery | 20 | 14 | 6 | 0 |
| follow | 13 | 0 | 12 | 1 (KF10) |
| stop | 6 | 0 | 6 | 0 |
| attention | 6 | 0 | 4 | 2 (KA4, KA5) |
| compaction, concurrent | 5 | 0 | 4 | 1 (K3) |
| executors, watchdog | 6 | 0 | 5 | 1 (X2) |
| total | 56 | 14 | 37 | 5 |

The first audit's DELETE criterion ("a core test crashes at the same point and asserts the same or more") holds for 14
rows, all in the recovery suite, and only modulo four checks core never makes anywhere (below).

## Why most rows are weaker

The core crash kits assert less than the e2e assertion modules, the same way in every suite:

1. No second reopen. e2e's recoverTwice byte-compares the platform and the core reads after a third process and asserts
   it started and delivered nothing. Core does this at one point (recovery-points.test.ts:47) and in no follow test.
2. No exact post counts on the crash path: one ack, one result, one confirmation, exactly N bot texts, nothing posted in
   the channel. Stop and attention crash tests never read the posted texts.
3. No per-process facts: which process started or delivered (core has no process tags), at most one extension.start per
   Assignment per process.
4. No Main-side dedupe: no Trigger or Report twice in one Main model call; Main card counts after a crash.
5. Fake Executor and fake messenger: no real files, no shell evidence, fake openThread dedupes silently.

## Refuted rows (wrong match, not just weaker)

- KF10 deliver.after-handoff#1: core FR3 asserts deliveries >= 1, which passes under unbounded duplicate delivery.
- KA4, KA5 quiescent: core QR7/QR8 close cleanly over MemoryStorage; no kill.
- K3 compacted: core CR3 closes cleanly; e2e kills before the rest of the play, which core never replays.
- X2 ext.start#1: core S2 crashes at ticket.after-start-commit, before startAssignment, the complement of X2.

Also not crashes, as cited: recovery-terminal.test.ts:24 and :133 (CP-T1, CP-T2), recovery-ledger.test.ts:29 (K-S3).

## What this means

Deleting is not justified now. Moving to soak is still sound as a cost decision, because the weaker rows lose
assertions, not failpoints: every failpoint is still crashed in core, and the merge set keeps whole-story assertions at
K-R2, K-O3c, KF3, KF10, KS2, KR3, KA1, K4, KC2. The refuted rows that were soak-only should move to the merge set where
they carry a property nothing else does (X2 beside X3/X6), or stay soak where the merge set already covers the class.

To make deleting possible later, strengthen the core kits once instead of per test: a second reopen with a no-work check
in crashAt's reopen path, post counts in assertRecovered/assertAnsweredOnce for every variant, a real crash for the
quiescent variants, and an exact delivery count in FR3.

---

# Verifier output

## recovery

**Verdict:** FAIL (of the audit's DELETE premise as stated) — 14 of 20 DELETE rows survive refutation on their point-specific assertions, 6 are WEAKER, 0 are REFUTED outright; but **no** row is assertion-for-assertion equivalent, because the audit's premise "core's `assertRecovered` asserts the same set" is false.

## Shared gaps (apply to every row below; marked S1–S4)

- **S1** — `assertInvariants` (`packages/e2e/test/recovery/assertions.ts:97-115`) asserts *no duplicate Trigger/Report per Main model call*, *`extension.start` ≤1 per ticket per process*, and *0 starts tagged `recover2`*. `recovery-kit.ts:236-271` (`assertRecovered`) asserts **none** of these. The audit's own invariant list names "no duplicate Trigger/Report".
- **S2** — `assertions.ts:86` (`evidence includes "printed: hi"`): core never asserts `outcome.evidence` (no real shell).
- **S3** — `assertions.ts:66` "bot posted only inside Ticket threads": core never checks the channel.
- **S4** — `harness.ts:140-150` `recoverTwice` compares `discord.json` and the core reads **byte-for-byte** after a second recover. Core asserts an equivalent only at `recovery-points.test.ts:47` (report.after-commit).

Convention below: **CONFIRMED** = every point-specific e2e assertion has a direct non-e2e counterpart, only S1–S4 remain. **WEAKER** = a point-specific assertion is also uncovered.

| id | cited test (file:line) | crashes really? | scenario match | uncovered e2e assertions | verdict |
|---|---|---|---|---|---|
| K-R1 | `core/test/recovery/recovery-points.test.ts:25` (param, `receive.before-commit`) | yes — `crashAt` armed, ran green | S1a vs e2e single: same story, fake vs real stack | S1–S4 | CONFIRMED |
| K-R2 | recovery-points.test.ts:25; `recovery-cursors.test.ts:44` (crash at `receive.after-commit`, asserts cursor survived) | yes (both) | same | S1–S4 | CONFIRMED (keep as representative anyway) |
| K-C1 | recovery-points.test.ts:25; `extensions/messenger/test/extension.test.ts:128` | yes (core); extension test has **no crash** | core: same; extension test: no replay | "replay asked for the thread again and got `existing`": fake `openThread` dedupes silently and records only the first (`fake-messenger.ts:316-322`), so core passes whether or not the replay called it; + S1–S4 | **WEAKER** |
| K-S1 | recovery-points.test.ts:25 (`ticket.before-start-commit`) | yes | same | S1–S4 | CONFIRMED |
| K-S2 | `core/test/flow.test.ts:128` | yes (`crashAndReopen("ticket.after-start-commit")`) | same | S1–S4 (point extra is stronger in core: start once, by the pass, `assignments:1`) | CONFIRMED |
| K-S3 | recovery-points.test.ts:25; `recovery-ledger.test.ts:29` | point: yes. **Ledger test does not crash** — clean `first.stop()` at :43 | ledger: different story (no crash, no report at hit 1) | "first user turn ran ≤2×": no non-e2e test bounds model calls under an `exec.after-submit#1` crash (only `follow-recovery.test.ts:134`, hit 2, resume); + S1–S4 | **WEAKER** |
| K-P1 | recovery-points.test.ts:25; `attention-recovery.test.ts:65` (QR1) | yes (both) | QR1 is the attention variant | S1–S4 | CONFIRMED |
| K-P2 | recovery-points.test.ts:25 + :47 | yes | same | S2, S3, S1 (S4 covered here) | CONFIRMED |
| K-P2b | `recovery-report.test.ts:9` | yes, `report.after-commit#1`, extension-reported | same shape (fake executor reports) | main is `say("ok")`: **no ack/result post count, no Receipt finality, no seal probe** asserted for the extension-report shape; + S1, S3, S4 | **WEAKER** |
| K-Z1 | recovery-points.test.ts:25 (`settle.before-seal`) | yes | same | S1–S4 | CONFIRMED |
| K-Z2 | recovery-points.test.ts:25; `concurrent-recovery.test.ts:51/77` (CR2) | yes, `settle.after-seal#1` | CR2 is 2-ticket; its `startsOf(a)===1` (:68) is the single-ticket counterpart | S1–S4 (note: CR2's span `assignments` is 1, not 0 — the audit's "0/1" is loose) | CONFIRMED |
| K-O1 | recovery-points.test.ts:25; `concurrent-flow.test.ts:301` (cited :313 = the `crashAt` line) | yes, `reply.after-receipt-commit#1` | same point, different story | S1–S4 | CONFIRMED |
| K-O2a | recovery-points.test.ts:25; `recovery-outbox.test.ts:19` (no crash) | point: yes | same | S1–S4 | CONFIRMED |
| K-O2b | recovery-points.test.ts:37 (`SECOND_HITS`, #2) | yes, hit 2 | same | S1–S4 | CONFIRMED |
| K-O4a | recovery-points.test.ts:25 (`outbox.after-status-commit#1`) | yes | same | S1–S4; `nothingResent` is covered by `posts.length===2`. (`recovery-outbox.test.ts:49` is about `gone`, not this rule — miscitation) | CONFIRMED |
| K-O4b | recovery-points.test.ts:37 (#2) | yes | same | as K-O4a | CONFIRMED |
| K-V1 | recovery-points.test.ts:65 | yes — `create.after-commit` then `recovery.after-assignments` then clean | identical two-crash chain | S1–S4 | CONFIRMED |
| RL-at | `recovery-terminal.test.ts:60` | yes, repeated `settle.before-seal#1` to fault | same shape | **limit differs** (core 2/bounds [2,3]; e2e 3/bounds [3,4] — the audit's "same limit bounds" is wrong); e2e also kills at `recovery.after-assignments#1` *after* the fault then asserts byte-equal platform state (`restart-limit.kill.test.ts:67-71`); exit-code-3 fault signal; + S2, S3 | **WEAKER** |
| CP-T1 | `recovery-terminal.test.ts:133` | **no crash** — clean `first.stop()` at :144 | e2e SIGKILLs at quiescence (unclean SQLite close) | unclean shutdown after quiescence; + S1–S4 | **WEAKER** |
| CP-T2 | `recovery-terminal.test.ts:24` | **no crash** — abort then clean stop (:42) | e2e `gated` holds a live Executor model call and SIGKILLs after the abort; core uses `submit:false` (nothing in flight) | kill with an in-flight Executor call; `pendingReceipts` empty; + S1–S4 | **WEAKER** |

## Counts

20 rows checked (19 DELETE + K-R2 "REPRESENTATIVE (else DELETE)"): **CONFIRMED 14, WEAKER 6, REFUTED 0.**

## Three most important findings

1. **The equivalence premise is wrong.** `assertRecovered` (`recovery-kit.ts:236`) does not assert three things `assertInvariants` does: no duplicate Trigger/Report per Main call, `extension.start` ≤1 per ticket per process / 0 in `recover2`, and the shell-evidence string; and `recoverTwice` byte-equality exists in core at one point only. Deleting a row does not just drop a redundant process — it drops these checks at that point. They are preserved only because K-R2 and K-O3c stay.
2. **Two cited "crash" tests do not crash at all** (`recovery-terminal.test.ts:24` and `:133` stop cleanly), and a third (`recovery-ledger.test.ts:29`, cited for K-S3's dedupe) also stops cleanly. The CP-T1/CP-T2 reasons ("same outcome", "near-identical") therefore rest on graceful-shutdown tests, not kills; no non-e2e test reproduces an unclean shutdown over real SQLite.
3. **Three point-specific assertions have no non-e2e counterpart at all:** K-C1's "the replay re-asked and got `existing`" (the fake messenger structurally cannot show it, `fake-messenger.ts:316`), K-S3's "first user turn ran ≤2×" under an `exec.after-submit#1` crash, and K-P2b's full invariants on the extension-report shape. RL-at additionally measures a different restart limit (3 vs core's 2) and a post-fault kill inside Recovery.

Evidence of execution: `node --test --experimental-strip-types packages/core/test/recovery/recovery-points.test.ts` → 34/34 pass, 8.7 s; every FAILPOINT (minus the two excluded) is reached and crashed at hit 1, plus the three outbox points at hit 2 — so the audit's "no core gap in failpoint coverage" holds. I ran no e2e tests and edited nothing.

##### vd-follow
## Per-row verification

All 16 FR tests were executed: `cd packages/core && node --test test/recovery/follow-recovery.test.ts` → **16/16 pass**. `crashFollowUp` (follow-kit.ts:231) uses `crashAt` (recovery-kit.ts:52) directly — not `crashAndReopen` — so the deliver./settle. trap does not apply, and `fell` (recovery-kit.ts:75) asserts the point was hit *and* the session ended `failed`. So "crashes really" is YES for every row.

Shared gap set **G** (in `assertFollow`, assertions.ts:76–175, absent from `assertRecovered`, follow-recovery.test.ts:41–89, and from any test named in the audit):
G1 `recoverTwice` idempotence (harness.ts:140): a second clean reopen changes no Discord byte and no core read, starts nothing (`tag==="recover2"`, assertions.ts:174) and delivers nothing (:165) — **no FR test calls `recovered.reopen()`**; G2 `assertMain` (:54): no Trigger twice in one Main conversation, ≤2 Reports, Main saw the follow-up, the tool result said `resumed`/`delivered`; G3 exact bot-message counts (`startTexts.length===4`, :139) — core only counts needles; G4 `threadCreates` exactly 1 and from the ask message (:80); G5 `tickets.length===1` (:85); G6 seal detail `status:"unanswered"`, `reported:false`, `execCallsUnchanged:true` (I4, :145–147); G7 real on-disk `hello.txt`/`world.txt` + `evidence` from the real shell (:158,:143); G8 `deliversOf(ctx).length===0` for resume/link kinds (:163) — core never asserts `deliveries===0` outside the stopped branch (:57); G9 `sealed===false` on every resume `extension.start` (I11-at-start, :172); G10 per-pid ≤1 start per Assignment (:168).

| id | cited test (file:line) | crashes really? | scenario match | uncovered e2e assertions | verdict |
|---|---|---|---|---|---|
| KF1 | follow-recovery.test.ts:107 FR4 | yes — `deliver.before-commit#1`, variant `resume` | yes (resume) | G1–G10 | WEAKER |
| KF2 | :111 FR5 | yes — `deliver.after-wait#1`, variant `wait` | yes (ready recorded, run unfinished) | G1–G10 | WEAKER |
| KF3 | :115 FR6 | yes — `deliver.after-commit#1`, `resume` | yes | extra *is* covered (`startsBeforeCrash===1` + `[[2,"resume"]]` ⇒ recover-tagged, once); G1–G10 remain | WEAKER |
| KF4 | :122 FR7 | yes — `ticket.before-start-commit#2`, `resume` | yes | G1–G10 | WEAKER |
| KF5 | :126 FR8 | yes — `ticket.after-start-commit#2`, `resume` | yes | extra covered via `startsBeforeCrash===1` + `.some(2,"resume")`; FR8 does not bound duplicates (e2e G10 does); G1–G10 | WEAKER |
| KF6 | :133 FR9 | yes — `exec.after-submit#2`, `resume` | yes | G1–G10 | WEAKER |
| KF7 | :137 FR10 | yes — `report.after-commit#2`, `resume` | yes | G1–G10 | WEAKER |
| KF8a | :145 FR12a | yes — `settle.before-seal#2`, `resume` | yes | extra ("no resume start in recover") covered by the exact `PERIODS` + `assignments===2`; G1–G10 | WEAKER |
| KF8b | :149 FR12b | yes — `settle.after-seal#2`, `resume` | yes | extra covered (`starts.length===2`); G1–G10 | WEAKER |
| KF9 | :99 FR2 | yes — `deliver.after-commit#1`, `live` | yes | **extra not covered**: `deliversIn(ctx, isRecoverTag).length>0` — core has no process tags; `deliveries===1` cannot distinguish "Recovery drove the ledger" from "it ran pre-crash"; plus G1–G7, G10 | WEAKER |
| KF10 | :103 FR3 | yes — `deliver.after-handoff#1`, `live` | yes | **extra not covered**: `deliversIn(ctx, run).length>0`; core asserts only `deliveries>=1` — strictly weaker, as the audit's own reason admits; `keys.size===1` (:160) unchecked; G1–G7, G10 | **REFUTED** (claim "same or stronger" is false) |
| KF13 | :153 FR13 | yes — `deliver.after-commit#1`, `attach` | mostly; **routing differs**: core asserts RESULT2 in `startThread`, e2e asserts the result + follow-ack land in thread X and X holds exactly 2 bot messages | `threadCreates===2`, result/ack routed to X, `startTexts.length===2`, G1–G3, G5–G10 | WEAKER |
| KF14 | :157 FR14 + follow-stopped.test.ts:27 SP1 | yes — `deliver.before-commit#1`, `stopped` (SP1 has no crash, it is a clean stop + reopen) | yes | `explainFor` once and `startTexts.length===2` (:122–124), `outcome===null`, file never written (:128), no recover-tagged start (:129), G1 (recover2), G2 | WEAKER |

## Counts

CONFIRMED 0 · WEAKER 12 · REFUTED 1 (KF10). 13 DELETE rows checked; non-DELETE rows (KF0a–e, KF11, KF12) out of scope.

## Three most important findings

1. **No DELETE row's core twin does a second reopen.** `recoverTwice` asserts the third process changes nothing (platform bytes, core reads, zero starts, zero delivers) — the strongest "a replay has no second effect" check in the suite. `recovered.reopen()` is used in `stop-recovery`, `attention-recovery` and `recovery-points`, but in **no** FR test. Deleting these 13 points removes that assertion from every follow/resume failpoint.

2. **KF10's DELETE is self-refuting.** FR3 asserts `executor.deliveries.length >= 1`, which passes under unbounded duplicate delivery; KF10 is precisely the point where the external effect had already run. The row's own reason says core is loosest here. Equally, KF9's "Recovery drove the ledger" is structurally unexpressible in core (no process tagging, one reopen).

3. **Resume rows lose "a Resume delivers nothing to the extension".** `assertFollow:163` asserts `deliversOf===0` for resume/link; `assertRecovered` only checks `deliveries` in the `stopped` branch (:57). A regression that both resumed *and* delivered would pass FR4–FR12b. KF13 additionally diverges in scenario: core never checks that the second result reaches the attached thread X.

##### vd-stop
## Verdicts

| id | cited test (file:line) | crashes really? | scenario match | uncovered e2e assertions | verdict |
|---|---|---|---|---|---|
| KS2 | `packages/core/test/recovery/stop-recovery.test.ts:40` QX2/QX3, loop `point="stop.after-intent-commit"`, `variant="resume"` (`:38-41`) | Yes — `playCrash` → `crashAt(point,1)` (`recovery-kit.ts:56-71`) + `fell` asserts the session ended `failed` (`recovery-kit.ts:89`); test passes (run below) | Partial: same point/hit/variant; but core resumes via `core.deliver` (`stop-kit.ts:360-376`) and stops via `first.core.stop()` (`stop-kit.ts:524`), never through Main's `stop_ticket` tool, which is exactly where the e2e kill lands (`scenarios.ts:422`) | one confirmation text `stopConfirmFor` (assertions.ts:87); one ack, RESULT1 once, followAck once, exactly 4 bot texts (`:88-91`); period shape `[["start",false,"completed"],["resume",true,"stopped"]]` (`:80-84`); `outcome===null`, `ack==="sent"` (`:77-78`); `pendingReceipts` empty (`:39`); one thread / bot never posts in the channel (`:36-37`); distinct-text (no duplicate post) check (`:40-45`); no Trigger twice in a Main conversation (`:47-49`); second recover did no work (`:50-51`); stop disposition `{main-session,[],[]}` (`:93-95`); "no model-call/start/deliver after the intent commit **in any process**" (core checks only the new process, `stop-recovery.test.ts:15-19`) | **WEAKER** |
| KS3 | same loop, `point="stop.after-conversation-abort"`, `variant="resume"` (`:38-41`) | Yes (same mechanism; test passes) | Same as KS2 | Identical list to KS2 — the audit's "assertions equivalent" is false | **WEAKER** |
| KS5 | same loop, `variant="open"`, `point="stop.after-intent-commit"` | Yes (test passes) | Partial: same point/hit/variant; again `core.stop()` direct, not via Main's tool | same as KS2 minus the resume-only texts: confirm-once, ack-once, exactly 2 bot texts, periods `[["start",false,"stopped"]]`, `outcome===null`, `ack`, receipts, thread/duplicate/Trigger/second-recover invariants, stop disposition, cross-process no-work | **WEAKER** |
| KR1 | `stop-recovery.test.ts:104` QX7, loop point `retry.before-commit` (`:103`), `variant="failed"`, `verb="retry"` (`:105`) | Yes (`crashAt`+`fell`; passes) | Good: e2e also drives `core.retry` directly (`packages/e2e/test/recovery/child.ts:658-665`), first run reports failed in both | `FAILED_TEXT` relayed exactly once and exactly 3 bot texts (assertions.ts:192-196); `assignments===2`, `ack==="sent"`, `seal.status==="unanswered"`, `seal.execCallsUnchanged`, `sealed[ticketId]` (`:182-188`); single-period shape `[["start",false,"completed"]]` (`:189`); outcome `evidence` from the real Executor's shell (`:184`); `pendingReceipts` empty, one thread, duplicate-text and Trigger-dedupe checks, second recover did no work (`:36-55`); retry disposition `{main-session,[],[]}` (`:198-200`); **`extension.start` for assignment 2 ran exactly once and only in the recover process** (`:205-209`) — QX7 asserts only the distinct number set (`:115`) | **WEAKER** |
| KR2 | same QX7 loop, point `retry.after-commit`; QX8 at `:128` is the `faulted` variant (different scenario) | Yes (passes) | Good (as KR1) | Same as KR1 | **WEAKER** |
| KR3 | same QX7 loop, point `retry.after-handoff` | Yes (passes) | Good (as KR1); note QX7 is still the fake Executor + faux model, not the built-in Executor | Same as KR1, plus `retryStartedIn:"both"` (`inRun===1 && inRecover>=1`, `:210`) and `lastCall.users===2` (`:214`); QX7's nearest is `exec.requests.at(-1).filter(brief).length===1` (`:117`), which bounds duplicate submissions but not the user-turn count or the re-start split | **WEAKER** |

**Counts:** CONFIRMED 0 · WEAKER 6 · REFUTED 0 (6 of 6 DELETE rows checked).

**Checks run (read-only):** `node --test packages/core/test/recovery/stop-recovery.test.ts` → 13/13 pass, 4.05 s; the 4 QX2/QX3 titles and the 3 QX7 titles print exactly as cited. Because `fell` (`packages/core/test/recovery-kit.ts:74-91`) asserts `end.kind === "failed"`, a pass is positive evidence that each named failpoint fired at hit 1 and killed the session — so no row is refutable on the "doesn't really crash" trap. No e2e test was run; no files were changed.

**Three most important findings**

1. **The DELETE criterion ("asserts the same outcomes or stronger") fails on every row.** QX2/QX3 asserts only four things (`stoppedAndSealed`, `nothingNewStarted`, `extension.stop` in the new process, `open-tickets` empty, `stop-recovery.test.ts:9-19,44-47`). The e2e `assertStop`/`assertRetry` assert ~20, including every messenger-visible outcome. The crash-specific risk these points exist for — a *duplicate* confirmation, result, ack or FAILED relay after the recover, and non-final Receipts — is asserted only in e2e (`assertions.ts:36-45,87-91,192-196`). Core's stop crash tests touch `postedTexts` nowhere (grep shows it only at `:118-120`, inside QX7).
2. **KS3 and KS5 are not "exact matches"; the only confirmed Main-tool stop coverage is crash-free.** `playCrash` calls `first.core.stop({ticketId})` (`stop-kit.ts:524`), so no core test kills a process inside `stop_ticket`. `stop-tools.test.ts:97` (TS5) proves the replayed tool call yields one reply, but in one live process with no crash and no recovery. The audit itself says this for KS2, then marks KS3 and KS5 DELETE with the same gap.
3. **Two concrete, cheap state assertions are missing in core, not just "e2e flavour".** (a) After a resume-lane stop crash, nothing in core checks that the *first* period stayed `completed` — `periodIs` reads only the last period (`stop-kit.ts:330-334`); the full shape is asserted only for the `open` variant in QX5 (`:80`). (b) QX7 never bounds how many times `extension.start` ran for assignment 2, which is precisely KR1/KR2's `[0,1]` claim. Adding these to QX2/QX3 and QX7 would be the shortest path from WEAKER toward CONFIRMED; until then, deleting these six e2e points removes assertions that nothing else makes.

##### vd-attention
**Verdict:** FAIL (the DELETE claim is not supported for any of the 6 rows)

| id | cited test (file:line) | crashes really? | scenario match | uncovered e2e assertions | verdict |
|---|---|---|---|---|---|
| KA1 | `packages/core/test/recovery/attention-recovery.test.ts:65` QR1, via `crashed("report.before-commit",1,"ask")` → `attention-kit.ts:386,418` `fell()` (`recovery-kit.ts:72-87` asserts session end `failed`) | **yes** — real injected throw + all later commits rejected, hit #1 = the Executor's first `report` (`handlerFor`, `attention-kit.ts:349-356`; `core/src/report.ts:46`) | yes (1 Ticket, ask, answer after reopen) | variant is `"ask"`, so `assertAnsweredOnce` never runs (`:59`): ack-once, result-posted-once, one ledger key, `answerTurns`/Executor-saw-answer-once are **not** asserted after the replay. Also: exactly 3 bot texts + bot never posts in channel (`assertions.ts:118-124`), `threadCreates` deepEqual (`:112`), `ack === "sent"`, `assignments === 1`, `seal.status/reported/execCallsUnchanged` (`:131-134`), answer disposition `delivered` (`:142`), work-dir `hello.txt`/`world.txt` + evidence `printed: hi` (`:128,:143-144`), recover2 idempotence/I5 (`:151-156`, `harness.ts:140-150`), `assertStatusSequence`, Main deliver-link + no `invalid_input` (`:97-102`) | **WEAKER** |
| KA2 | `attention-recovery.test.ts:69` QR2 (`report.after-attention-commit`,1,`ask`) | yes (same mechanism; `report.ts:134`) | yes | KA2's own extra **is** covered (`askedWith()===1`, `:38`); all KA1 gaps above remain | **WEAKER** |
| KA3 | `attention-recovery.test.ts:73` QR3 (same point, `block`) | yes | yes (blocked flavour) | e2e `relaysOf(ctx).filter(r=>r.status==="blocked").length===1` and `assertMain`'s "relay carried the waiting status" (`assertions.ts:92-95`) read the relay's **status line**; QR3 reads ticket status + `relays().length===1` only. Plus the whole KA1 gap list | **WEAKER** |
| KA4 | `attention-recovery.test.ts:93` QR8 (`quiet-ask`) | **NO** — `crashAttention(undefined,…)` → `attention-kit.ts:419 else await first.stop()`: a graceful close, no failpoint, no armed storage, MemoryStorage (no WAL). e2e does `process.kill(SIGKILL)` on real SQLite (`child.ts:842-845,998`) | mode differs too: e2e never answers (`away`, `child.ts:841`); QR8 ends with `finishStory` | the only thing the point tests — surviving SIGKILL at quiescence on a real SQLite file — plus `assertWaiting`'s "no post after the restart" / `openTickets===[ticketId]` / `outcome===null` | **REFUTED** |
| KA5 | `attention-recovery.test.ts:93` QR7 (`quiet-block`); `attention-status.test.ts:169` ST5 is an explicit clean reopen | **NO** (same as KA4) | same mismatch | same | **REFUTED** |
| KA6 | `attention-recovery.test.ts:77` QR4 (`deliver.before-commit`,1,`answer-ask`); `deliver.ts:140` | yes; answer posted before the kill (`attention-kit.ts:416-418`) — matches e2e | yes (best match of the six) | KA6's named extras are covered (one ledger key, answer once, 1 period via `periodsSettled(…,1)`). Still uncovered: 3-bot-texts/threadCreates/channel-silence, `assignments===1`, seal fields, disposition, work files/evidence, **no second reopen** (QR4 opens once; e2e runs recover+recover2 and byte-compares state), status sequence, Main deliver-link | **WEAKER** |

**Counts:** CONFIRMED 0 · WEAKER 4 (KA1, KA2, KA3, KA6) · REFUTED 2 (KA4, KA5). No row meets the stated DELETE criterion ("asserts the same outcomes or stronger").

**Three most important findings**

1. **KA4/KA5 are mismatches, not weak matches.** `crashAttention(undefined, …)` takes the `else await first.stop()` branch (`packages/core/test/attention-kit.ts:419`): QR7/QR8 close the process cleanly over `MemoryStorage`. The e2e points are a real `SIGKILL` (`packages/e2e/test/recovery/child.ts:844,998`) on the real SQLite file. The audit's own caveat notes this yet still marked DELETE; deleting them removes the only coverage of "nothing in flight, killed, real WAL reopened" for the attention area, and the recovery/terminal suites it defers to are different stories.

2. **QR1–QR3 stop asserting at the ask.** `crashed()` only runs `assertAnsweredOnce` for `answer-*` variants (`attention-recovery.test.ts:59`), and QR1/QR2/QR3 use `"ask"`/`"block"`. After the replayed Report they verify one item/one relay/one ask and then merely that the Ticket settles+seals (`finishStory`). A duplicated acknowledgement, a duplicated result post, a second hand-over key, or the answer appearing twice in the Executor conversation after the replay would pass QR1–QR3 and fail KA1/KA2/KA3 (`packages/e2e/test/attention/assertions.ts:118-124,140-145`). That is crash-relevant, not cosmetic.

3. **No core attention crash test performs an idempotent second reopen for an answered Ticket.** Only QR7/QR8 reopen twice (`:106`), and they are the non-crash quiescent pair. Every DELETE row drops the e2e recover2 check — byte-identical Discord state and core reads (`packages/e2e/test/recovery/harness.ts:144-149`) plus "a Completed Ticket is never started again (I5)" (`assertions.ts:151-156`). Likewise structurally absent in core (fake messenger, fake Executor, no work dir): thread-creation shape, `ack === "sent"`, `assignments === 1`, seal `status/reported/execCallsUnchanged`, the answer's disposition on the crash path, and the real bash evidence/files.

**Next step:** if the goal is to delete KA1–KA6, first strengthen the core tests (run `assertAnsweredOnce` for the `ask`/`block` variants, add a second reopen with a no-work assertion, and assert post counts + relay status line), and replace QR7/QR8's clean stop with a real failpoint crash at quiescence — otherwise keep KA1/KA3 (or KA1+KA0b) and KA4/KA5 and only consider KA2/KA6 for deletion.

##### vd-small
# Adversarial check of the DELETE rows (compaction / concurrent scope)

| id | cited non-e2e test (file:line) | crashes really? | scenario match | uncovered e2e assertions | verdict |
|---|---|---|---|---|---|
| K0 | `packages/core/test/compaction-long-run.test.ts:39` "LR1: after two compactions an answer, a status question and an old-work request still work" (+ `compaction-summary.test.ts:25` CP2, `compaction-long-run.test.ts:161` CP10) | n/a (control; LR1 is a clean run) | partial — 3 Tickets, STATUS?, OLD:invoice all present, but LR1 drives **two** compactions (`:43`) vs e2e's `compactions === 1`; A is `blocked`, not `attention`; no filler-reply story; no reopen at all (e2e control still does `recoverTwice`, `kill-points.ts:73`) | `assertNoDuplicates` in full (`compaction/assertions.ts:39-56`): no bot message twice per channel, no Trigger/Report twice in one `main.call`, seal probe (`seal.status/reported/execCallsUnchanged`), `pendingReceipts == []`; `compactions === 1`; both fillers answered once as **posted** replies; exactly one `status:` reply posted; `cThread.length === 2` (C reported once per Assignment); `health.status === "ok"`; idempotence of the two recover opens | **WEAKER** |
| K1 | `packages/core/test/recovery/compaction-recovery.test.ts:93` → "CR1: a crash at compaction.before-summary#1 …" (template at `:93`, helper `:51-70`) | **yes** — `crashAt("compaction.before-summary")` (`recovery-kit.ts:56-71`) arms the storage proxy so every later commit throws, `fell()` asserts the session ended `failed` (`recovery-kit.ts:88-89`); hit 1 = e2e `#1` (same per-name/per-open counting: `src/failpoints.ts:92-101` vs `e2e/test/recovery/child.ts:319`). Caveat: `createCompactionHook` swallows the throw (`src/compaction.ts:160-172`), so the process keeps running and dies at the next commit — storage-equivalent, not freeze-equivalent | good: 3 Tickets (A blocked, B working, C completed), fillers until the crash inside the first blocking compaction | post-crash **OLD:invoice resume of C** (`resumed C once`, `cThread === 2`, second Assignment) — CR1's C is only probed sealed; `health.status === "ok"` (no health read in CR1/CR2); the `status:` reply as a **posted** platform message (CR1 reads `main.readResults`, `:86`); duplicate checks on the Main channel (CR1 checks only the three Ticket threads, `:81-84`); per-`main.call` Trigger/Report dedup; seal strength — core uses `probe.sealed()` = "no model configured" (`src/probe.ts:50`), e2e does a live late submit and checks `reported === false` + `execCallsUnchanged` | **WEAKER** |
| K2 | same file, same template `:92-104` → "CR2: a crash at compaction.after-summary#1 …" | **yes** — identical mechanism, point `compaction.after-summary`, hit 1 | same as K1 | same list as K1 | **WEAKER** |
| K3 | `packages/core/test/recovery/compaction-recovery.test.ts:106` "CR3: a reopen after the summary was placed runs no new compaction and starts from the summary" | **no** — CR3's first open is `withCompaction(...)` which ends in `world.stop()` (`compaction-kit.ts:370-377`); no `crashAt`, no failpoint, no failed session. CP10 (`compaction-long-run.test.ts:161`) is likewise a clean close + reopen | different: e2e kills **before** the STATUS?/OLD:invoice part of the play (`child.ts:728-732`), so the recover must replay those; CR3 reopens into a filler + STATUS? only | the whole `assertCompactStory` tail after the kill (one `status:` reply, `resumed C once`, `cThread === 2`), `health.status === "ok"`, `assertNoDuplicates` (channel duplicates, Trigger/Report dedup, live seal probe), and `compactedEvents(...).every(compactions === 1)` across two process generations | **REFUTED** (cited test contains no crash) |
| KC1 | `packages/core/test/concurrent-flow.test.ts:29` "CF1: two Tickets run at once, each in its own thread, and neither sees the other's result"; audit also leans on **e2e** `s3.e2e.test.ts:192` ES1 | n/a (control) | good for the live story (two Tickets open at once, own threads, no cross-talk); but CF1 never reopens — e2e KC1 runs `recoverTwice` after a clean exit (`concurrent.kill.test.ts:79`) | work files on disk with their own content (`concurrent/assertions.ts:19-27`) — CF1 only compares `workDirs` strings (`:71-74`); `outcome.evidence` contains `printed: <content>` (`recovery/assertions.ts:90`); "the bot posted only inside Ticket threads" (`:67`); `starts.filter(tag === "recover2").length === 0` and no duplicate post after **two** recover opens over persisted storage. The two gaps the audit closes with ES1 are closed by an **e2e** test, not a non-e2e one | **WEAKER** |

**Counts:** CONFIRMED 0 · WEAKER 4 (K0, K1, K2, KC1) · REFUTED 1 (K3).

**Three most important findings**

1. **K3's citation is not a crash.** CR3 (`compaction-recovery.test.ts:106`) and CP10 both close the first world cleanly through `withCompaction`'s `finally { world.stop() }`. The DELETE criterion ("a non-e2e test crashes at the same failpoint") is simply not met, and e2e K3 additionally kills *before* the STATUS?/OLD:invoice half of the play, so the recover-side replay it exercises is untested in core. Deleting K3 on CR3's authority removes the only coverage of "SIGKILL at compaction quiescence, then replay the rest of the conversation".

2. **The post-crash resume of the completed Ticket C is uncovered everywhere.** `assertCompactStory` requires, after each compaction kill, that `OLD:invoice` resumes C exactly once and C's thread holds exactly two ready messages (`compaction/assertions.ts:69-71`). CR1/CR2/CR3 only assert C stays sealed (`:80`); LR1 does the resume but on a clean run. So K1, K2 and K3 each carry a behaviour (find-by-text → second Assignment on an ended Ticket *after* an interrupted compaction) that no non-e2e test reproduces. Likewise `core/main-compaction` health `ok` is read by no core test outside CR4.

3. **CR1/CR2 do crash (the `crashAndReopen` trap does not apply), but weakly in two ways.** They bypass `crashAndReopen` and use `crashAt` + `fell` directly, and `fell` asserts `end.kind === "failed"` — real crash semantics at the right point and hit. However (a) `createCompactionHook` swallows the injected error, so the process lives on into Durable's model-summary fallback and only dies at the next commit, and (b) their duplicate/seal checks are structurally weaker than e2e's (ticket threads only, `probe.sealed()` instead of a live late submit). K1/K2 are therefore "mostly covered, with named holes", not safe straight deletions; if one compaction kill point is kept for fidelity, the audit's own remark that K1 beats K4 is consistent with what I see here.

## executors, watchdog

**Verdict:** FAIL (the DELETE block does not hold as written: 1 row refuted, 5 rows weaker)

| id | cited test (file:line) | crashes really? | scenario match | uncovered e2e assertions | verdict |
|---|---|---|---|---|---|
| X1 | `/Users/devkade/.pi/agent/wt/pivot-ci-rules/packages/core/test/recovery/recovery-points.test.ts:25` (template → "crash at create.after-commit#1: …", ran ✔) · `…/packages/core/test/executor-per-ticket.test.ts:159` (ran ✔) | yes — `crashAt("create.after-commit")` at both (`recovery-kit.ts:229-233`; `executor-per-ticket.test.ts:164-176`); `create.` is not in the clean-run skip list (`recovery-kit.ts:214-220`) | partial: per-ticket test has the named non-default Executor + "default never ran", but is `messengerless: true`; recovery-points has one Executor only and a messenger | `main.triggers === 2` + `triggerRefs` in order, `main.created === 1`, `main.reports === 1` (no non-e2e crash test asserts Main-card counts — only `messengerless.test.ts:26` does, without a crash); `pendingReceipts`/`ackReceipt === null` and `workDirExists` in the same run as the routing check; deliver+stop continuation after the crash | **WEAKER** |
| X2 | `…/packages/core/test/flow.test.ts:128` "S2: …" (ran ✔) | yes, but at **`ticket.after-start-commit#1`**, which fires *before* `startAssignment` (`packages/core/src/ticket-task.ts:101-102`) | **no** — `ext.start` is not a core failpoint (`packages/core/src/failpoints.ts:5-37`); S2's `extension.start` never ran, the e2e kills *inside* it after the external effect landed (`packages/e2e/test/executors/child.ts:119-127`). S2 asserts `conversations.length === 1` ("start called once"), i.e. the opposite case; no in-process test crashes mid-`extension.start` (`failStart` throws before the effect, `stop-kit.ts:185`) | the whole duplicate-`start`-after-a-landed-effect property; external dedupe via its own file; `started:[1]`, `reported:[1]`, `exec.call === []` | **REFUTED** |
| X4 | `…/packages/core/test/recovery/follow-recovery.test.ts:99` "FR2: …" (ran ✔) | yes — `crashFollowUp` uses `crashAt(point, hit)` directly (`follow-kit.ts:255,263,282`), point/hit identical | partial: same failpoint/hit, live follow-up; but one Executor with an agentProfile, ack present, no stop phase | `exec.call === []` / non-default Executor routing; `external.stopped === true` and `stage === "stopped"` after the crash; `delivered[0]` matches `/^trigger:/` (FR2 counts only); Main card counts; `ackReceipt === null` | **WEAKER** |
| X5 | `…/packages/core/test/recovery/stop-recovery.test.ts:40` (template → "QX2/QX3: crash at stop.after-intent-commit#1 on an open period…", ran ✔ ×4) | yes — `playCrash` → `crashAt` (`stop-kit.ts:486,515,525`); the `stop.*` clean-run trap applies to `crashAndReopen` only | good: same point/hit, open period, stop re-reaches the Executor, nothing restarted; delivery-preservation only in the `resume` variant | `exec.call === []` / default Executor never called; Main card counts (`triggers 2 / created 1 / reports 1`, "the stop adds nothing" is asserted only without a crash, `stop-core.test.ts:106`); `delivered.length === 1` with a `trigger:` key in the *open* variant | **WEAKER** |
| W4 | `…/packages/core/test/concurrent-flow.test.ts:301` "CF7: a reply cut off after its Receipt commit…" (ran ✔) | yes — `crashAt("reply.after-receipt-commit")` hit 1 (`:313-319`); same point as the marker reply (the ack never goes through `reply()`; ack id is `ack:<ticket>`) | partial: plain Main reply, no Ticket/Watchdog, fake messenger, MemoryStorage | all of `assertWatchdog` (`packages/e2e/test/watchdog/assertions.ts:42-79`): Ticket still `open`, `openTickets`, ack sent, `raised.length === 1`, idle last tick, stable id regex, `dispositions[id] === "main-session"`, marker exactly once in the thread and once across the platform, `posted.length === 2`, no bot post in the channel, the Trigger ref once in Main's final conversation, `accepted.length <= 1` | **WEAKER** |
| W5 | `…/packages/core/test/recovery/recovery-points.test.ts:37` (template → "crash at outbox.after-send#2 (the result's Receipt): Recovery posts it once", ran ✔, 2.0s) | yes — same point/hit; the in-doubt path is real: `restart()` rebuilds the messenger with a fresh `sentIds` (`packages/extension-api/src/testing/fake-messenger.ts:149,412-414`), so recovery goes through `earlierAttemptAt` history lookup (`:291-305`) and `assertRecovered` would fail on a double post | partial: second send, status commit lost, same structure (ack = #1, second message = #2); fake messenger, not Discord | the real messenger's nonce/history resolution under a real kill (only `K-O3b`/`K-O3d`, both e2e, cover it; `send-retry.test.ts` has no crash); all of `assertWatchdog` as listed for W4 | **WEAKER** |

**Counts:** CONFIRMED 0 · WEAKER 5 (X1, X4, X5, W4, W5) · REFUTED 1 (X2). Commands run: six `node --test --test-name-pattern …` invocations over `executor-per-ticket`, `flow`, `follow-recovery`, `stop-recovery`, `concurrent-flow`, `recovery-points`; all passed, no files written.

**Three most important findings**

1. **X2 is a wrong match and must not be deleted.** The audit's own Surprise 4 says `ext.*` is not a core failpoint; `ticket.after-start-commit` fires one line *before* `startAssignment`, so S2/FR8 verify that `extension.start` ran *exactly once in the recovery pass* — the complement of X2, where the extension's effect already landed and `start` must be safely re-entered. Nothing in `packages/core/test` or `extensions/*/test` kills or crashes inside `extension.start` after its effect. X2 is the same class as X3/X6, which the audit keeps.

2. **The executors suite's distinguishing invariants are uncovered by every X row.** `exec.call === []` (the default Executor's model never ran) after a crash exists non-e2e only for `create.after-commit` (`executor-per-ticket.test.ts:159`, messengerless) — never after a deliver or stop crash. And no non-e2e crash test asserts Main-conversation card counts at all; grep found `[ticket ` only in `messengerless.test.ts:26`. If X1/X4/X5 are deleted, "a crash does not duplicate or lose a Main card" and "a recovered Ticket never falls back to the default Executor" survive only in X3/X6/X7.

3. **W4 and W5 are safe only conditionally.** Both core matches are genuine crashes at the same point and hit, and W5's core test really exercises the in-doubt send protocol — but the real Discord nonce path under a kill lives only in `K-O3b`/`K-O3d`, and every watchdog invariant (one marker across the platform, stable id, `main-session` disposition, one ref in Main) is asserted under a kill only by the W-points. Deleting W4/W5 is defensible **iff** `K-O1`, `K-O3b`, `K-O3d` and the soak W2/W3/W6/W7 stay; that condition is not stated in the DELETE rows' reason column.

**Next step:** re-mark X2 as KEEP (or SOAK beside X3/X6), and add the conditions ("keeps K-O1/K-O3b/K-O3d", "X7 retains the Main-card and no-default-Executor invariants") to the X1/X4/X5/W4/W5 rows before deleting anything.
