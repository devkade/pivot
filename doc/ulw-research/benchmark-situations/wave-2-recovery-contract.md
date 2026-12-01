# Wave 2 — the recovery contract, graded against Pivot

Axis: AX2 (missing families) + AX4 (adoption mapping), lane `recovery-contract`. Date: 2026-11-12.
Parent: `wave-1-families-longhorizon.md` §6 and §8 (row I17). Situation ids in §6 below are `I17.x`, extending that wave's I-list.
Repo read at HEAD `42d990f` (worktree `pivot-benchmark`). Papers read from the wave-1 download tree `/tmp/pivot-bench-situations2/` (`pdftotext -layout` output).

Numbers are tagged **MEASURED** (a command I ran here, with its output), **PAPER** (the source says it, anchor given) or **INFERRED**.

## 0. Collection trace

Reads, in order, all in this session:

1. `doc/ulw-research/benchmark-situations/brief.md` (full).
2. `doc/ulw-research/benchmark-situations/wave-1-families-longhorizon.md` (full, 308 lines) — for what wave 1 already took from these two papers (§6, §8) so this record does not repeat it.
3. `/tmp/pivot-bench-situations2/2608.03836.txt` — *Resume Means Resume*, v3: abstract, §1 (contributions + "What is and is not claimed"), §2 (plane and primitives), §3.1 (Definition 1), §3.2 (Properties 1–6 with Remarks), §3.3 (fork intent, Definition 2, Property 7, Definition 3, Lemma 1).
4. `/tmp/pivot-bench-situations2/2610.05622.txt` — *UndoBench*: abstract, §2.2 (five fault boundaries), §2.3 (physical invocation vs committed mutation vs semantic effect), §2.4 (metric definitions), §3 (design), §4.5 + Table 4 + §5 (three-boundary results).
5. `packages/core/src/recovery.ts` (301 lines, full), `failpoints.ts` (101, full), `deliver.ts` (288, full), `stop.ts` (190, full), `outbox.ts` (84, full), `docs.ts:1-50`, `runtime.ts:200-260`, `builtin-executor.ts:1-200`, `api.ts:1-20,448-585`, `reply-guard.ts:1-30`.
6. `packages/e2e/test/recovery/{recovery.kill.test.ts, kill-points.ts, harness.ts, assertions.ts, cascade.kill.test.ts, child.ts:225-265, scenarios.ts:351-394}`, `packages/e2e/test/attention/{kill-points.ts, assertions.ts:100-180}`, `packages/core/test/{recovery-points, recovery-kit:240-270, recovery-outbox, recovery-latch, recovery-terminal, recovery-report, recovery-cursors, stop-recovery, stop-races, attention-recovery, compaction-recovery, concurrent-recovery, follow-resume, receive}.test.ts` (titles + the assertions cited).
7. `node_modules/@earendil-works/pi-durable/README.md:127,216,260-300,320-330,856,881`, `dist/harness/types.d.ts:275-300`, `dist/documents.d.ts:9-58`, `dist/harness/agent.d.ts:11`, `dist/tools/{bash,write,edit}.js` (grep for `replay`).
8. `GLOSSARY.md:128-130` (Recovery) and `:125-126` (Resume).
9. `https://github.com/NousResearch/hermes-agent/issues/49201` (fetched, full).

Searches (web_search):

- `benchmark agent crash restart whether user must repeat themselves conversation state` → 10 hits: Zylos session-continuity note, two hermes-agent GitHub issues (#9673, #49201), OpenClaw restart-recovery docs, Crab paper, an alphaXiv "crash continuity in persistent memory" abstract, and `huggingface.co/datasets/ghiuoi/agent-crash-recovery-tests` (a synthetic kill-point matrix). No benchmark that scores *user repetition*.
- `"UndoBench" recovery benchmark duplicate external effects agent` → the arXiv abstract, an agentpatterns.ai summary page, an AI Engineer talk page, and four mirrors. No critique, no replication.

Commands run for counts (**MEASURED**, output quoted in §2.3 and §5):

- `sed -n '5,39p' packages/core/src/failpoints.ts | grep -c '^  "'` → **33**.
- `grep -c 'id: "K-' packages/e2e/test/recovery/kill-points.ts` → **26**; distinct `killAt` values there → **17** (15 failpoints + `main.call` + `exec.call`).
- `comm -23` of the 33 failpoints against every `killAt` in `packages/e2e/test` → **3 not SIGKILLed anywhere**: `handback.after-commit`, `receive.after-fanout-commit`, `recovery.after-release`.
- `grep -c 'id: "KA' packages/e2e/test/attention/kill-points.ts` → **13**; `packages/e2e/test/stop/kill-points.ts` → **16**.
- `ls packages/e2e/test/*/*.kill.test.ts | wc -l` → **17**; `grep -rl "crashAndReopen|crashAt(" packages/core/test/*.test.ts | wc -l` → **17**.
- `grep -rl "CP-R1" .` → only `packages/e2e/test/recovery/kill-points.ts` and `packages/e2e/test/stop/kill-points.ts`. **The "S2 contract" whose section 4.3 those tables claim to be does not exist in the tree.**
- `grep -c "replay" packages/core/src/builtin-executor.ts` → **0**.

## 1. The contract, verbatim

Resume Means Resume's abstract names the set: "The RESUME CONTRACT states six properties over the persistence API — prefix continuation, effect exactly-once, fork determinism, checkpoint validity, consume-once, recovery determinism — plus fork-intent and liveness obligations." [PAPER 2608.03836.txt:4-6]

The abstraction every property is stated over [PAPER :225-232]:

> **Definition 1 (Resume plane).** A run executes tasks 1..N in order; task t carries one non-idempotent external effect e_t. One task IP is interrupt-gated: its effect fires only after a resume value v ∈ V is consumed. Completing task t appends a checkpoint record ⟨t, valid⟩ to a durable log and advances the durable frontier F to max(F, t). A crash erases volatile state; a recovery chooses a continuation point as a function of the durable log. A resume addressed to the interrupt checkpoint carries a value v_k and yields a branch outcome o_k.

**Property 1 (PC: Prefix continuation).** [PAPER :252-262]

> Recovery continues from the durably recorded frontier state: execution after recovery begins in the state S_F recorded at frontier F, or in a state re-derived deterministically from the durable log alone that equals S_F. Memoized replay conforms: prefix code may re-run during recovery provided every prefix effect is served from the durable record (so EO is preserved) and the re-derived state is a pure function of the log. Re-deriving state from initial values, or traversing the prefix against live effects, violates PC. Equality here is observable-state equality, and observable state is … exactly what is retrievable through the framework's public state-inspection API by the caller and by subsequent tasks; internal representation is unconstrained.

**Property 2 (EO: Effect exactly-once).** [PAPER :278-286]

> For every task t, effect e_t fires at most once on a branch across any sequence of interrupts, crashes, and resumes (as a safety invariant EO is at-most-once; the "exactly" is supplied by pairing with the liveness obligation of Sec. 4). EO constrains observable external effects only, never message delivery: an effect that commits while its acknowledgment is lost counts as fired, and the retry discipline for lost acknowledgments is the idempotency-key composition of Remark 4.

**Property 3 (FD: Fork determinism).** [PAPER :288-294]

> If resumes carrying fork intent (Definition 2) with values v_1, …, v_m are addressed to the same interrupt checkpoint, then each branch outcome satisfies o_k = f(v_k) for the branch semantics f; in particular v_j ≠ v_1 ⇒ o_j ≠ o_1 whenever f is injective. Here f is the decision function: the framework's routing of the supplied value into the gated branch decision, deterministic by construction of the gate; model or tool nondeterminism downstream of the decision is outside f, so FD is well-defined for nondeterministic agents.

**Property 4 (CV: Checkpoint validity).** [PAPER :223-225]

> Every persisted checkpoint record satisfies the state schema: a write that would persist schema-invalid state is rejected with an error, not stored.

**Property 5 (CO: Consume-once).** [PAPER :226-241]

> Two clauses, named here because the rest of the paper quantifies over them separately. (CO-c, consumption count) An interrupt is consumed by at most one resume. (CO-e, effect inertness) A resume without fork intent addressed to a completed run or an already-consumed interrupt — including byte-identical re-delivery of a prior resume — is inert with respect to effects.
>
> The clauses are not interchangeable, and the distinction is load-bearing twice below. CO-e is violated when a stray delivery fires something; CO-c is violated when authority is taken twice, whether or not a second effect follows — a gate that serves its effect idempotently from the durable record can consume one human approval twice while the effect count stays at one, which leaves the approval trail wrong and the effect ledger right.

**Property 6 (RD: Recovery determinism).** [PAPER :246-252, :258-266]

> The recovery decision (which tasks to skip versus re-execute) is a function of durable state: two recoveries from identical durable logs make identical decisions.

Under RD's name the paper carries a second obligation, order-invariance, motivated by a reported LangGraph ordering defect (#8039): "a crash inside the unbarriered window is compatible with more than one legal log, and a recovery deterministic in each yet divergent across the two leaves post-crash behavior unreproducible."

**Property 7 (FI: Fork-intent expressibility).** [PAPER :310-317] — an obligation on the *interface*, deliberately not model-checked:

> The resume API must make the discriminator of Definition 2 expressible on the wire. … an API that cannot express fork intent forces implementations to resolve retry-versus-fork by guessing, and cannot satisfy FD and CO simultaneously.

with Definition 2 [PAPER :303-308]: "A resume carries fork intent iff it bears a branch discriminator distinguishing it from re-delivery of a prior resume: a distinct resume ordinal, an explicit fork flag, or an address the framework's own documentation designates as branch-creating."

**Lemma 1 (FD–CO incompatibility without a discriminator).** [PAPER :338-346] On a wire whose resumes carry no discriminator, no responder satisfies both intent-indexed FD and CO on all traffic. The practical consequence: a system without a fork bit must *choose* CO (stray re-delivery inert) and say so, because FD is then unachievable, and FI names the gap that made the ambiguity possible.

**Liveness.** EO is only at-most-once; the "exactly" comes from a separate liveness obligation (Sec. 4; summary at :591: "The liveness row closes a vacuity hole: a framework that [never fires the effect]"). Both LangGraph's crash path and the paper's own reference sequencer bound recovery with `restartLimit`-style counters.

## 2. Pivot's recovery plane

### 2.1 What the plane is

Pivot's own written contract is `packages/core/src/api.ts`, and it states the property in the same vocabulary: "A call that cannot be answered rejects with a `CoreError`. `retryable` says whether the same call may be repeated unchanged; **every entry point is safe to repeat**" (`api.ts:12-13`), with a per-method note — e.g. `reply`: "Idempotent: the same `idempotencyKey` returns the same Receipt and never posts twice, **even after Recovery**" (`api.ts:496`); `deliver`: "Idempotent per (ticketId, source, triggerId), `attached` included: a repeat delivers nothing new" (`api.ts:481-482`).

The durable frontier is the pi-durable store. `recoverAssignments` is the whole boot pass:

```ts
// Open Tickets are re-driven from where they were cut off. Everything here is idempotent, so a crash inside the pass is
// just another crash.
export function recoverAssignments(rt: Runtime): Promise<void> {   // recovery.ts:25-27
```

and it reads only durable state (`scanTickets(tx)`, `snapshot(TicketStateDoc, …)`), then branches: `state.stopping === true` → `carryOutStop`; `checkpoint.phase === "settle"` with a recorded result → abort the latch; otherwise, if the Executor is available, `startAssignment` plus a replay of every `state.retries` entry plus `driveDeliveries` (`recovery.ts:31-77`).

Four other recovery surfaces: `completeFanoutHandovers` (a crashed fan-out hand-over, F4b), `releaseFaultedTriggers` (F3b), `noticeFaulted` (one note per faulted period, request-id deduped), `sweepOutbox` (attempt-counted retry with backoff, capped at `OUTBOX_MAX_ATTEMPTS = 8`, `recovery.ts:19`).

### 2.2 The fault injection surface

`failpoints.ts:1-39` is a closed list of 33 awaited points: "Closed list of awaited points in the core. They are no-ops unless `PivotCoreOptions.testHooks.failpoint` is set; a test (or the SIGKILL harness) acts at the exact program point and never at a time." **MEASURED 33.**

That sentence is the same design move as the Resume paper's deterministic harness ("no LLM calls, no timing windows", :40-41) and as UndoBench's boundary-indexed injection: the fault is indexed by *protocol position*, not by wall-clock. Comparison point: the Resume paper's fault matrix is 39 TLC runs and a 39-cell matrix (:36-39); Pivot's is 33 in-process points plus 26 SIGKILL points, 13 attention points and 16 stop points.

**MEASURED gap:** 30 of the 33 points are killed with a real SIGKILL somewhere in `packages/e2e/test`; the three that are not are exactly the fan-out points (`receive.after-fanout-commit`, `handback.after-commit`, `recovery.after-release`), covered only by the in-process crash injection in `fanout.test.ts` and `fanout-faulted-reachability.test.ts`. **MEASURED:** the "S2 contract" the kill tables cite ("Section 4.3 of the S2 contract") is not in the repository — `grep -rl "CP-R1" .` returns only the two test files. The properties below are therefore defined by the tests, not by a document.

### 2.3 What the tests assert (the de-facto contract)

`packages/core/test/recovery-kit.ts:244-263` (in-process crash at one failpoint, then reopen):

```ts
// Invariants I1 to I5 and I7 after Recovery settled: one Ticket, one thread, one ack, one result, final Receipts, sealed.
assert.equal(messenger.openedThreads.length, 1, "one thread per start message (I1)");
assert.equal(posts.filter((post) => post.text.startsWith("On it:")).length, 1, "one acknowledgement (I2)");
assert.equal(posts.filter((post) => post.text === RESULT_TEXT).length, 1, "one result (I3)");
…assert.equal((await pivot.core.read({ kind: "receipt", … }))?.status, "sent", "Receipts end sent (I7)");
```

`packages/e2e/test/recovery/assertions.ts:68-82` repeats it at the platform level after a real SIGKILL (`one thread per start message (I1)`, `one acknowledgement (I2)`, `one result message (I3)`, `no other bot message`), and `harness.ts:140-150` pins determinism: a second recover must leave `discord.json` and the core's reads **byte-identical** ("a second recover changed the Discord state").

The Attention path adds the person-facing clause — "the question once":

```ts
assert.equal(count(texts, (t) => t === askedText(kind)), 1, `the question once; …`);   // e2e/test/attention/assertions.ts:116
assert.equal(count(texts, (t) => t === resultFor(WORLD.file)), 1, `the result once; …`); // :117
assert.equal(ctx.answers.length, 0, "no answer was posted");                            // :160 (waiting mode)
```

and `packages/core/test/attention-recovery.test.ts:77-88` is a consume-once suite in miniature:

- QR4 "crash before the commit of an answer: answered once"
- QR5 "crash after the commit of an answer: Recovery re-drives it and the Executor sees it once"
- QR6 "crash after the hand-over of an answer: no second submission"

### 2.4 What is *not* in the plane: the Executor's own effects

The Executor is a separate session with a work directory (`workDir: join(options.workRoot, assignment.ticketId)`, `builtin-executor.ts:142`) and the four coding tools:

```ts
tools: [
  createBashTool({ prepare(execution) { execution.inheritEnv = false; execution.env = shellEnv(process.env, options); } }),
  createReadTool(…), createWriteTool(), createEditTool(),
],
```

`grep -c "replay" packages/core/src/builtin-executor.ts` → **0**. pi-durable's tool registration defaults to unsafe: "**Whether an interrupted execution may rerun on recovery. Default `unsafe`**" (`dist/harness/types.d.ts:283-284`), and "If the process dies mid-call, the tool reruns on reopen only when it is declared `replay: "safe"`; otherwise the model gets an `interrupted` error result with the output committed so far" (`pi-durable/README.md:277`).

So at the Executor boundary Pivot guarantees, and only guarantees:
1. the *submission* into the Executor session is exactly-once — `conversation.submit(assignmentInput(assignment), \`assign:${number}\`)` with "The fixed key dedupes in the core: starting again after Recovery returns the original run" (`builtin-executor.ts:162-163`), and the delivery equivalent `deliver:${delivery.key}` (`:181-182`);
2. the *tool call* is not re-run after a crash, and the model is told `interrupted`;
3. nothing about whether the command's effect landed, and no key by which a model-initiated retry could be deduplicated.

Pivot's own comment admits where the boundary ends — a Recovery that hands the same text over twice is caught only one layer down: "Recovery handed the same text to that Executor again (**only the extension's own key dedupe hid it**)" (`packages/core/test/fanout.test.ts:220`).

Two more boundary facts:

- **No cross-process lock.** `rt.lock(key, body)` is an in-memory promise chain (`runtime.ts:246-256`, `const tails = new Map<string, Promise<void>>()`), and pi-durable states the assumption plainly: "One process owns a storage at a time; **there is no cross-process locking**" (`README.md:881`).
- **Storage durability caveat.** SQLite's WAL mode runs `synchronous = NORMAL`: "commits survive process crashes; the newest may be lost on power or host failure" (`README.md:856`).

## 3. Grading each property for Pivot

Verdict vocabulary: **SATISFIED** (named test proves it), **PARTIAL** (true for part of the plane, and the boundary is stated in code), **NOT MET** (the property is claimed nowhere and no test exists), **NOT EXPRESSIBLE** (the situation the property constrains cannot arise through Pivot's API).

| # | Property | Verdict | Proof / anchor | Quote |
|---|---|---|---|---|
| 1 | **PC** prefix continuation | **SATISFIED** (within the plane) | `core/test/recovery-points.test.ts:31` (crash at each of 29 points → `assertRecovered`); `recovery-terminal.test.ts:133` ("a Completed Ticket is not started again by any later open"); `flow.test.ts:128` ("an Assignment interrupted before its first submit is resumed by Recovery and runs once") | `recoverAssignments` reads `scanTickets` + `TicketStateDoc` only (`recovery.ts:31-77`); the resumed work is served from the durable submission: "The fixed key dedupes in the core: starting again after Recovery returns the original run" (`builtin-executor.ts:163`) — the memoized-replay clause of PC, met exactly |
| 2 | **EO** effect exactly-once | **PARTIAL** | satisfied half: `e2e/test/recovery/assertions.ts:68-82` under 26 SIGKILL points × `PIVOT_KILL_REPEATS` (default 5); messenger lost-ack: `extension-api/src/extension.ts:33-37` + `testing/messenger-contract.ts:351` + `test/fakes.test.ts:150`; unmet half: `pi-durable/README.md:277`, `types.d.ts:284` | messenger: "`messageId` is stable per outgoing message so a retry after Recovery does not post twice… When `attempt.earlierAttemptAt` is set the extension must first establish whether that attempt landed and answer "sent" without posting if it did. If it cannot establish that, it throws; **it never posts blind**" (`extension.ts:33-37`). Executor: no `replay`, no effect ledger |
| 3 | **FD** fork determinism | **NOT EXPRESSIBLE** | `deliver.ts:216-230` | delivering to an ended Ticket creates a *successor* period (`prev: latest.id as number`, `:220`) with `resume: { …, after }`; there is no API that addresses an old checkpoint id, so two branches of one interrupt cannot be requested |
| 4 | **FI** fork-intent expressibility | **NOT MET** | `deliver.ts:152-159`; `docs.ts:28-29` | the only identity of a hand-over is (source, triggerId, ticketId); a repeat finds `const recorded = trigger.delivered.find(…)` and returns the stored result. The `delivered` record is "the once-only guard" (`docs.ts:28-29`) — Pivot takes the CO side of Lemma 1 and has no discriminator |
| 5 | **CV** checkpoint validity | **PARTIAL / weak** | `docs.ts:42-50` (`defineDocFamily<TriggerState, null>({ kind: "pivot.trigger", version: 2, …, migrate: … })`); `pi-durable/dist/documents.d.ts:33-40` | Pivot has *version and kind* rejection at read — "without it every Trigger written before this row throws on its next read" (`docs.ts:47-49`). It has **no runtime validator**: `AnyDocDefinition` is `{kind, version, initial, migrate?, checkpointWhen}`. A shape-invalid value with a valid version is stored. The property's exact sentence ("rejected with an error, not stored") is **not met** |
| 6 | **CO-c** consumption count | **SATISFIED** in-process; **OUT OF SCOPE** cross-process | `attention-recovery.test.ts:77-88` (QR4–QR6); `e2e/test/attention/kill-points.ts` KA8 ("the answer was submitted under one key"); `stop-races.test.ts:13-157` (RC1–RC7); `stop-recovery.test.ts:21-128` (QX1–QX9) | one answer → one submission under one key. Cross-process: `runtime.ts:246-256` + `pi-durable/README.md:881` ("there is no cross-process locking"). Nothing *detects* a second host; the paper's cross-process saturation (36/40 cells) is excluded by assumption, not by guard |
| 7 | **CO-e** effect inertness | **SATISFIED** | `receive.test.ts:8` ("receive dedupes by source and triggerId: one relay, one Main model call"); `follow-resume.test.ts:179` ("the same Trigger delivered twice at once to an ended ticket resumes it once (I8)"); `recovery-outbox.test.ts:49` (gone is final); kill points K-O4a/b (`nothingResent`) | a re-delivery returns `{ kind: "recorded" }` before any write (`deliver.ts:152-159`); "a Receipt that already left pending is final" (`outbox.ts:20-21`) |
| 8 | **RD** recovery determinism | **SATISFIED** | `recovery-points.test.ts:53` ("a second open changes nothing and never starts the finished Ticket again (I5)"); `harness.ts:140-150` (`recoverTwice`, byte-identical `discord.json` + core reads), applied by every e2e kill test | recovery is a pure function of the durable log: `recoverAssignments` takes no clock, no counter and no in-memory state as input (`recovery.ts:27-77`). Order-invariance: the ordering unit is one atomic commit ("pi-durable allows exactly one admission per commit", `stop.ts:32-33`), so the #8039 shape has no analogue — except through the storage caveat (`README.md:856`) |
| 9 | **Liveness** | **PARTIAL, and bounded by declaration** | `recovery-terminal.test.ts:60` ("a Ticket cut off at the restart limit ends faulted: nothing duplicates on the way and Main is told exactly once"); `DEFAULT_RESTART_LIMIT = 5` (`pi-durable/dist/harness/agent.d.ts:11-12`) | Pivot's liveness is *bounded*: after 5 cuts the Ticket faults and the person is told (`noticeFaulted`, request id `fault:<ticketId>:<periodId>`), rather than retried forever. That is a stated design choice, closer to the paper's `restartLimit` than to a guarantee |

**One-sentence grade.** Pivot's recovery plane satisfies PC, CO-e and RD outright, satisfies CO-c inside one process, takes the CO-over-FD side of Lemma 1, has only version-level (not schema-level) CV, and stops exactly at the line where the Executor's own effects begin — where the property is not claimed, not tested, and not measurable with the current harness.

## 4. The Executor's exposure to UndoBench

UndoBench's five boundaries [PAPER 2610.05622.txt:148-162], and its numbers [PAPER :39-42, :380-390, :413-433, :442-449]:

| Boundary | UndoBench | Pivot layer | Pivot's state |
|---|---|---|---|
| **PRE_MUTATION** — transport failure before remote initiation | 78.44% CRSR (B0), 78.86% B2, 77.78% B5, 77.34% B6; "zero duplicate effects occurred among 3,028 nominally capable trials" | Router bookkeeping (`receive`, `deliver`, `report`, `stop`) and the Executor's *call intent* | **Covered.** The intent commit precedes the effect (`failpoints.ts:11-24`), and 30/33 points are SIGKILLed. UndoBench's finding that pre-mutation recovery is *not* where methods differ matches Pivot's design: the cheap half is already handled |
| **DURING_MUTATION** — failure mid-mutation, intermediate external state | B0/B2/B5 → **0.00% CRSR**, DER **82.50 / 81.56 / 82.50%**; only verify-retry (B6) recovered (25.89%, DER 54.37%) | **The Executor's shell**, `workDir` on the host filesystem | **Exposed, uncovered.** A SIGKILL lands inside a `bash` command; the tool task records `interrupted` and is not re-run, and the workdir holds whatever prefix the command reached. No journal, no inverse, no state witness, no test. `builtin-executor.ts:142,163`; `pi-durable/README.md:277` |
| **POST_MUTATION_PRE_ACK** — mutation commits, ack lost | frozen study: nominal **83.54%**, CRSR **46.72%**, unsafe retry **53.33%** duplicate effects; POST row: B0 43.13%, B2 45.98%, B5 45.57%, **B6 75.00%** | two different answers below | **Message send: covered, and B6-shaped.** The `send` contract forces in-doubt verification ("it never posts blind", `extension.ts:33-37`), the attempt counter is committed *before* the send (`outbox.ts:44-56`), and K-O3a–K-O3d prove both windows (nonce open → deduped repost; nonce closed → read history and find its own message). **Tool result: exposed.** The model receives `interrupted` and nothing else — it cannot tell "the command never ran" from "it ran and the ack died", and it has no idempotency key to offer, so its retry is exactly UndoBench's B0 |
| **POST_ACK_PRE_CHECKPOINT** — client crashed after ack, before durable checkpoint | part of the frozen POST window | pi-durable's tool task owns this | **Covered by the library, not by Pivot.** "the output committed so far" is kept (`README.md:277`); Pivot's own analogue is `outbox.after-status-commit` (K-O4a/b) |
| **DURING_COMPENSATION** — fault during rollback | not faithfully reproducible by UndoBench either (:544-546) | — | **Absent.** Pivot has no compensation concept: `handback` returns a *Trigger*, not an effect (`api.ts:558-575`); `retry` starts a new Assignment, it does not undo one (`stop.ts:29-50`) |

**The answer to the assignment's question.** Pivot's Executor — a coding agent with a shell — is exposed to two of UndoBench's five situations, and they are the two where every baseline collapses:

1. **DURING_MUTATION.** This is the cell where *all* non-verifying baselines score exactly zero. For Pivot the case is not exotic: a killed `git rebase`, `mv`, `npm install`, or `git push` leaves the workdir *and possibly a remote* in a half-applied state that nothing in Pivot records. UndoBench's classification matters here: a file write is REVERSIBLE, a `git push` or a deploy is IRREVERSIBLE (:167-170), and Pivot's guarantees are identical for both — none.
2. **POST_MUTATION_PRE_ACK at the tool result.** Pivot is *better than the naive baseline by construction* (it tells the model the call was interrupted rather than silently re-running it) and *worse than B6* (it gives the model no way to verify, and no key to make the retry idempotent). The failure is therefore displaced from the harness into the model's judgement, where Pivot has no test at all: `execRouter` in `e2e/test/recovery/scenarios.ts:368-393` never re-issues a command after an error.

The real-world shape is documented, and it is worse than a duplicate effect: a resumed agent re-ran `ssh … "docker restart …"`, which killed the gateway again, which resumed it again — "The user had to send `/stop` twelve times to break the loop" (hermes-agent #49201, 2026-06-19). Motivation only, not measurement — the same rule the Resume paper applies to its GitHub issues ("We treat the issues as motivation, never measurement", :47-48). Pivot is on the safer side of *this* mechanism (`interrupted`, not blind re-run) and on the same side of the loop: the retried model request can emit the same command again, because each call is a new tool task with a new position key.

## 5. Situation list for episodes

The person-facing criterion is Pivot's own, from `GLOSSARY.md:128-130`:

> **Recovery**: Pivot continuing its work from where it was cut off after it went down and came back. **People do not have to explain again, and stopped Tickets do not restart.**

This splits into four measurable clauses, which is what an episode must assert:

- **R-a** the person's message is not lost (it is answered, or it is visibly still being worked on);
- **R-b** the person does not have to **send it again** (no second post needed to trigger the work);
- **R-c** the person does not have to **answer again** (no question is re-asked that was already answered);
- **R-d** the person does not see the work **twice** (one ack, one result, one question, one thread), and a stopped Ticket stays stopped.

Clause counts are exactly what `assertRecovered` and `assertAttention` already count — but they count them for a *single ask in a fresh directory*. What none of the 33 failpoint tests, 26 SIGKILL points, 13 attention points or 16 stop points does is put a **person mid-conversation** across the crash and count what that person had to do. That is the episode.

Person states (the `S` in each row): **P1** asked, no answer yet; **P2** answered a question the bot asked; **P3** following up in the Ticket's Thread while the Executor works; **P4** said stop or retry; **P5** reading a thread that was just compacted.

| id | failpoint class (points) | person state at the crash | what the person must not have to repeat | Pivot today | what the episode must assert that no test does |
|---|---|---|---|---|---|
| **I17.1** | intake — `receive.before-commit`, `receive.after-commit` (`failpoints.ts:6-7`) | P1 | send the message again; receive two acks | guaranteed: K-R1/K-R2, `receive.test.ts:8` (dedupe by source+triggerId) | a *paired control*: the same utterance with no crash. Count person→bot messages in both; the faulted run must be **+0**, not merely "one ack". UndoBench's paired-trial construction (:95-110) applied to a conversation |
| **I17.2** | ticket creation — `create.after-open-thread`, `create.after-commit` (`:9-10`) | P1 | answer "which ticket?"; see two threads | guaranteed: K-C1 (Discord shows one thread; the replay gets `existing`), K-C2 | that the *person* never sees the orphan thread. K-C1 asserts the platform's thread count; it cannot see that a crash at `after-open-thread` leaves a thread whose Ticket failed to commit. Episode: crash there, then **do not** replay — reconnect instead — and assert the thread is adopted, not abandoned |
| **I17.3** | hand-over — `deliver.before-commit`, `deliver.after-wait`, `deliver.after-commit`, `deliver.after-handoff` (`:11-14`) | P3 | send the follow-up again; have it arrive twice in the Executor | guaranteed in-process (F4b: "a person's message must not disappear", `recovery.ts:187-192`); **not SIGKILLed** (MEASURED: `deliver.*` absent from the recovery kill table, present only in the attention/stop tables) | the follow-up is **one** Executor-visible turn after a real kill between the ledger commit and the hand-off — and the assertion is on the Executor's user-message count, not the final file. `K-S3` allows the first turn to run **twice** ("at most the cut-off generation and its resumption"), which is exactly the at-least-once seam |
| **I17.4** | start / submit — `ticket.before-start-commit`, `ticket.after-start-commit`, `exec.after-submit` (`:16-18`) | P1 | repeat the brief; get the brief twice | guaranteed: K-S1/K-S2/K-S3, `builtin-executor.ts:163` | that the brief reaches the model **once** as a user message. The key dedupes the *submission*; the episode asks for the model-visible count, which is what the person's brief is |
| **I17.5** | report — `report.before-commit`, `report.after-commit`, `report.after-attention-commit` (`:19-21`) | P1 (waiting on the result) | be told "done" twice, or be told "done" and then "still working" | guaranteed: K-P1/K-P2/KA2/QR2–QR3 ("the replayed report relayed no second question") | ordering across a crash: a `progress` Report committed before the crash, then the `ready` after. The episode asserts **no out-of-order status** on the person's side (playbook: Async-RBench `Staleness and ordering`, wave-1 I4) |
| **I17.6** | question asked / answer given — the Attention path | P2 | answer the question again; be asked a question she already answered | guaranteed: QR4 (answered once), QR5 (Executor sees it once), QR6 (no second submission), KA8 (one key), `assertions.ts:116` "the question once" | the *cost* side: the person's answer must not be re-solicited even when the Executor **faults** after receiving it (QR10 covers `faulted` + stale ids refused). Episode: fault after the answer, Resume the Ticket, assert the new period is not asked the same question and the old answer is in its context — the case where Recovery is correct but the person's *information* can still be lost |
| **I17.7** | stop / retry — `stop.*` (4 points), `retry.*` (3 points) | P4 | say stop again; see a stopped Ticket restart | guaranteed: QX1–QX9, RC1–RC7, 16 stop SIGKILL points; GLOSSARY "stopped Tickets do not restart" | a stop that lands **while the person is mid-sentence** on a second message. The stop must win over the in-flight message deterministically, and the person must be told once, not twice (RC1/RC2 give the ordering; the episode asks what the *person* sees when the two collide) |
| **I17.8** | settle / seal — `settle.before-seal`, `settle.after-seal` (`:29-30`) | P3 | have a sealed Ticket answer | guaranteed: K-Z1/K-Z2, `assertRecovered`'s `submitLate` → `{status:"unanswered", reported:false}` (`recovery-kit.ts:267-269`) | nothing new mechanically; the episode's value is the **control** for I17.3 (a follow-up that must *not* reopen) |
| **I17.9** | outbound — `reply.after-receipt-commit`, `outbox.after-attempt-commit`, `outbox.after-send`, `outbox.after-status-commit` (`:31-34`) | P1 / P3 | read the result twice | guaranteed, and this is the strongest cell: K-O3a–d (nonce dedupe, then history fallback), K-O4a/b, `recovery-outbox.test.ts:19-47` | the **nonce-window-closed** case on a real platform rather than the fake (`foundInHistory`, K-O3c/d). The fake answers history synchronously; a real Discord read has latency and paging. Also: what the person sees when the sweeper gives up at `OUTBOX_MAX_ATTEMPTS = 8` (`recovery.ts:19`) — today: silence, and the Receipt stays `pending` |
| **I17.10** | recovery itself — `recovery.after-assignments`, `recovery.after-release`, `compaction.before-summary`, `compaction.after-summary` (`:35-38`) | P5 | repeat a decision made before the summary | recovery: `recovery-points.test.ts:71` (a crash inside Recovery is just another crash), K-V1; compaction: CR1–CR4 ("a reopen after the summary was placed runs no new compaction and starts from the summary"), with `compaction.before-summary` / `compaction.after-summary` SIGKILLed only in `packages/e2e/test/compaction/kill-points.ts` (MEASURED: those two are in the union of e2e `killAt` values only through that file) | the person's decisions surviving compaction **and** a crash. `compaction.ts` builds the summary from durable state (`SUMMARY_MAX_CHARS = 8000`, `SUMMARY_OPEN_MAX = 40`), so ids survive; whether a *refusal* survives ("I said no to the migration") is not asserted anywhere. This is the one row where the missing assertion is about a fact, not a count |

Three of these are structural for Pivot because they need no new domain, only a fault index and a message counter: **I17.1** (the paired control), **I17.3** (the double-delivery seam), **I17.6** (the information loss after a fault). One is the genuinely new measurement: **I17.3**'s cousin — an Executor that **re-issues a mutating command after `interrupted`**, which no Pivot test scripts and which is the only way to reproduce UndoBench's POST cell inside Pivot. Call it **I17.11**: *the model, told "interrupted", runs the command again* — scored on duplicate shell effects, not on final bytes.

## 6. Limits

- No rollout, no crash run: everything here is read from source and tests. Whether `recoverAssignments` really leaves zero duplicates under a real SIGKILL is claimed by 26 tests × 5 repeats; I did not run them.
- The Executor's tool-replay claim rests on a documented default (`types.d.ts:284`) and on Pivot passing no `replay` — not on an observed `interrupted` result. An Executor extension supplied by an operator could be replay-safe, or could journal its own effects; nothing in Pivot forbids either, and nothing requires them.
- UndoBench and Resume Means Resume are both preprints; UndoBench's four authors are all listed as independent researchers. Their numbers are directionally useful and should not be used as Pivot base rates.
- Pivot is single-process by assumption (`README.md:881`); every CO-c statement above is conditional on that assumption holding.
- The S2 contract document is absent from the tree, so the "contract" graded here is the one the tests encode plus `api.ts`'s per-method notes. A property could be intended and untested, or tested and not documented.

## SOURCES

1. https://arxiv.org/abs/2608.03836 — *Resume Means Resume: A Machine-Checked Conformance Contract for Checkpoint, Interrupt, and Resume Semantics in Workflow Persistence Layers*, Sajjad Khan, v3 8 Aug 2026. Text at `/tmp/pivot-bench-situations2/2608.03836.txt`. Accessed 2026-11-12. Quotes: Definition 1 (:225-232); Property 1 (:252-262); Property 2 (:278-286); Property 3 (:288-294); Property 4 (:223-225); Property 5 (:226-241); Property 6 (:246-266); Definition 2 (:303-308); Property 7 (:310-317); Lemma 1 (:338-346); "no LLM calls, no timing windows" (:40-41); "We treat the issues as motivation, never measurement" (:47-48).
2. https://arxiv.org/abs/2610.05622 — *UndoBench: Separating Task Competence from Recovery Capability in Tool-Using AI Agents*, Sah, Sah, Jain, Sah (independent researchers), 4 Oct 2026. Text at `/tmp/pivot-bench-situations2/2610.05622.txt`. Accessed 2026-11-12. Quotes: five boundaries (:148-162); frozen study "nominal competence reached 83.54% while … CRSR fell to 46.72%, with naive retry producing duplicate external effects in 53.33% of trials" (abstract, :20-24); Table 4 (:380-390); PRE/DURING/POST narrative (:413-449); REVERSIBLE/COMPENSATABLE/IRREVERSIBLE (:167-170); "POST_ACK_PRE_CHECKPOINT (not faithfully re[producible])" (:544-546).
3. `packages/core/src/failpoints.ts:1-39` — Pivot, HEAD 42d990f. "Closed list of awaited points in the core. They are no-ops unless `PivotCoreOptions.testHooks.failpoint` is set; a test (or the SIGKILL harness) acts at the exact program point and never at a time." 33 entries.
4. `packages/core/src/recovery.ts:25-27,31-77,89-106,108-161,163-195,189,197-218,219-244,246-283` — "Open Tickets are re-driven from where they were cut off. Everything here is idempotent, so a crash inside the pass is just another crash." (:25-26); "a person's message must not disappear, so it goes back to Main" (:189).
5. `packages/core/src/deliver.ts:144-160,216-241` — the `recorded` branch and the Resume successor period (`prev: latest.id as number`, :220).
6. `packages/core/src/stop.ts:29-50,34-75,146-186` — `releaseStranded` called from inside the intent commit (`if (state.stopping !== true) { … releaseStranded … }`, :164-172); "pi-durable allows exactly one admission per commit" (:32-33).
7. `packages/core/src/outbox.ts:19-23,44-60` — "A Receipt that already left pending is final." (:20-21); the attempt counter committed before the send.
8. `packages/core/src/docs.ts:26-50` — `TriggerDoc` v2 with `migrate`; "its presence is the once-only guard" (:28-29); "without it every Trigger written before this row throws on its next read" (:47-49).
9. `packages/core/src/runtime.ts:246-256` — `lock` is an in-memory `tails` map.
10. `packages/core/src/builtin-executor.ts:56-78,162-186` — the four coding tools with no `replay`; "The fixed key dedupes in the core: starting again after Recovery returns the original run" (:163).
11. `packages/core/src/api.ts:12-13,455-482,496,558-575` — "every entry point is safe to repeat"; `deliver` "a repeat delivers nothing new"; `reply` "never posts twice, even after Recovery".
12. `packages/e2e/test/recovery/{kill-points.ts:1-26,assertions.ts:63-120,harness.ts:140-150,recovery.kill.test.ts:1-33,cascade.kill.test.ts:1-30,child.ts:225-250,scenarios.ts:351-394}` — 26 K-points, `recoverTwice`, "one thread per start message (I1)" … "one acknowledgement (I2)", "one result message (I3)".
13. `packages/e2e/test/attention/{kill-points.ts:35-80,assertions.ts:100-180}` — 13 KA-points, "the question once" (:116), "no answer was posted" (:160), KA8 "the answer was submitted under one key".
14. `packages/core/test/{recovery-points.test.ts:1-108, recovery-kit.ts:244-270, attention-recovery.test.ts:65-90, recovery-terminal.test.ts:24-160, recovery-outbox.test.ts:19-63, stop-recovery.test.ts:21-128, stop-races.test.ts:13-157, fanout.test.ts:220, follow-resume.test.ts:179, receive.test.ts:8}` — the in-process contract.
15. `packages/extension-api/src/extension.ts:23-37` — the `send` contract: "it never posts blind".
16. `packages/extension-api/src/testing/messenger-contract.ts:351-370`, `packages/extension-api/test/fakes.test.ts:150` — "an adapter that posts blind on earlierAttemptAt" fails.
17. `node_modules/@earendil-works/pi-durable/README.md:127,216,277,328,856,881` and `dist/harness/types.d.ts:283-284`, `dist/documents.d.ts:33-40`, `dist/harness/agent.d.ts:11-12` — pi-durable 1.5.0. "Default `unsafe`" (:284); "One process owns a storage at a time; there is no cross-process locking" (README :881); "the newest may be lost on power or host failure" (:856); `DEFAULT_RESTART_LIMIT = 5`.
18. `GLOSSARY.md:125-130` — **Resume** and **Recovery**: "People do not have to explain again, and stopped Tickets do not restart."
19. https://github.com/NousResearch/hermes-agent/issues/49201 — "Bug: Session resume after gateway restart causes reboot loop — interrupted tasks re-execute blindly", opened 2026-06-19, closed. Accessed 2026-11-12. Quote: "The user had to send `/stop` twelve times to break the loop." Motivation only.

## CLAIMS

- CLAIM: Pivot's recovery plane satisfies prefix continuation, consume-once (effect inertness) and recovery determinism outright; the tests encode those three and nothing else directly. - RISK: normal - SOURCES: local repo - COUNTER: the "S2 contract" the tests cite is not in the tree, so "satisfies" means "the tests assert it", not "a written property is met" - PRIMARY: `packages/e2e/test/recovery/kill-points.ts` + `packages/core/src/api.ts` - OBSERVED: read `recovery.ts` (full), `deliver.ts` (full), `recovery-kit.ts:244-263`, `e2e/test/recovery/assertions.ts:63-120`; `grep -rl "CP-R1" .` → only the two kill-point files.
- CLAIM: Pivot claims effect-exactly-once only up to the Executor boundary; the Executor's shell effects are uncovered, unjournaled and untested. - RISK: high (this is the record's central claim and it rests on a library default) - SOURCES: local repo, pi-durable README - COUNTER: an operator-supplied Executor extension could journal its own effects, and a `replay: "safe"` tool would behave differently; nothing in core forbids either - PRIMARY: `packages/core/src/builtin-executor.ts:56-78` - OBSERVED: `grep -c "replay" packages/core/src/builtin-executor.ts` → 0; `pi-durable/dist/harness/types.d.ts:283-284` "Default `unsafe`"; `README.md:277`.
- CLAIM: Pivot has no fork capability, so fork determinism is not violated but fork-intent expressibility fails; Pivot takes the consume-once side of the FD–CO incompatibility. - RISK: normal - SOURCES: local repo, arXiv - COUNTER: the Resume (person speaking in a linked Thread) is a *successor* period, which a reader could mistake for a fork; it is linear (`prev: latest.id`) and cannot address a checkpoint - PRIMARY: arXiv 2608.03836 Lemma 1 (:338-346) - OBSERVED: read `deliver.ts:216-241`; `api.ts:455-482` lists no branch parameter.
- CLAIM: Pivot's checkpoint validity is version-level, not schema-level: a value that is shape-invalid but version-valid is persisted and read back. - RISK: normal - SOURCES: local repo, pi-durable types - COUNTER: TypeScript typing plus `migrate` catches the realistic failure (an older record), which is the failure LangGraph's silent-invalid-persistence case is about - PRIMARY: `pi-durable/dist/documents.d.ts:33-40` - OBSERVED: `AnyDocDefinition` = `{kind, version, initial, migrate?, checkpointWhen}`; `docs.ts:42-50`.
- CLAIM: 30 of Pivot's 33 failpoints are SIGKILL-tested; the three that are not are exactly the fan-out points. - RISK: normal - SOURCES: local repo - COUNTER: those three are crash-tested in-process (`fanout.test.ts`, `fanout-faulted-reachability.test.ts`), so the gap is injection fidelity, not coverage of the code path - PRIMARY: `packages/e2e/test/recovery/kill-points.ts` - OBSERVED: `comm -23` of the 33 names against every `killAt` in `packages/e2e/test` → `handback.after-commit receive.after-fanout-commit recovery.after-release`.
- CLAIM: UndoBench's DURING_MUTATION cell is where all non-verifying baselines reach 0.00% CRSR, and Pivot's Executor is in that cell with no instrumentation. - RISK: high (single preprint, four independent authors, no replication found) - SOURCES: arxiv.org - COUNTER: UndoBench's DURING_MUTATION set is only 4 composite workflows (1,280 pairs), and Pivot's shell effects are local files, which are compensatable in a way the benchmark's cloud/Git/DB mutations are not - PRIMARY: arXiv 2610.05622 Table 4 - OBSERVED: read `2610.05622.txt:380-390`; the 0.00% row is B0/B2/B5, B6 at 25.89%.
- CLAIM: Pivot's messenger send path is verify-retry (UndoBench B6) enforced as an interface contract, not a convention. - RISK: normal - SOURCES: local repo - COUNTER: the contract binds extensions; the built-in/fake messenger implements it, but a third-party messenger that posts blind is only caught by the conformance suite if the suite is run - PRIMARY: `packages/extension-api/src/extension.ts:33-37` - OBSERVED: read `extension.ts:23-37`; `messenger-contract.ts:351`; `fakes.test.ts:150` ("fails an adapter that posts blind").
- CLAIM: Consume-once across processes is excluded by assumption, not guarded: Pivot's lock is in-process and pi-durable states there is no cross-process locking. - RISK: normal - SOURCES: local repo, pi-durable README - COUNTER: a host that opens the same storage twice is a misconfiguration the host owns, and pi-durable may fail loudly on it (not checked here) - PRIMARY: `pi-durable/README.md:881` - OBSERVED: read `runtime.ts:246-256` (`const tails = new Map`), README:881.
- CLAIM: No existing benchmark scores "the person does not have to repeat themselves" after a crash; the closest constructs are crash-continuity of memory and per-step effect ledgers. - RISK: normal - SOURCES: web search, arxiv - COUNTER: `huggingface.co/datasets/ghiuoi/agent-crash-recovery-tests` is a kill-point × expectation matrix that may score more than effects; not opened - PRIMARY: none - OBSERVED: two searches, 20 results; no benchmark title contains user repetition or conversation recovery.
- CLAIM: A resumed agent re-executing a side-effecting command is a documented production failure with a person-facing cost (12 `/stop` messages). - RISK: normal - SOURCES: github.com - COUNTER: one issue, one deployment, and the reporter's own proposed fix is a prompt-level marker — it measures nothing - PRIMARY: hermes-agent issue #49201 - OBSERVED: fetched and read the issue body.

## EXPAND

- LEAD: `https://huggingface.co/datasets/ghiuoi/agent-crash-recovery-tests` — a dataset whose rows look like `started_record_location | inside the step's transaction | kill after effect before step commit | 10 | 2 | record rolled back`. - WHY: if it is a real kill-point × expectation matrix it is the closest prior art to I17.11 and could supply the effect-counting oracle Pivot lacks. - ANGLE: open the dataset card and one row; check whether it counts effects or only final state, and whether the harness is public.
- LEAD: *Beyond Recall Accuracy: Evaluating Integrity and Crash Continuity in Persistent Memory for Tool-Using Language Agents* (alphaXiv 2609.persistent-memory-integrity-agent-evaluation, Sep 2026). - WHY: "crash continuity" of memory is the nearest construct to R-c ("the person does not have to answer again"), which no benchmark scores. - ANGLE: find the arXiv id, read the taxonomy, check whether any metric is about the user rather than the memory store.
- LEAD: Resume Means Resume's Remark 4 (idempotency-key composition for lost acknowledgments) and its `⟨checkpointId, resumeIndex⟩` keying (REMITT). - WHY: Pivot's `messageId`-based send dedupe is a hand-rolled version of exactly this; a side-by-side of the two keying schemes would settle whether Pivot's is sufficient or merely adequate. - ANGLE: read §3.3 and §7.3 of 2608.03836 for the keying rules; compare with `outbox.ts:44-60` and `extension.ts:33-37`.
- LEAD: The paper's `restartLimit`-bounded liveness versus Pivot's `DEFAULT_RESTART_LIMIT = 5` → `faulted` + one note. - WHY: this is the only place Pivot makes an explicit liveness promise to a person ("we tried 5 times, here is what is wrong"), and no benchmark scores *when* a system should give up vs keep trying. - ANGLE: search for benchmarks that score abandonment/give-up quality (the first pass's F4 "the user leaves" is adjacent).
- LEAD: `packages/e2e/test/recovery/scenarios.ts:368-393` scripts an Executor that never retries after an error. - WHY: an episode for I17.11 needs a model script that *does* re-issue the command; writing it is the whole test. - ANGLE: none needed — this is a repo change, not a search.

- DEAD END: A benchmark of "the user had to explain again" - no such construct found - PROBED: two web searches (crash/repeat/coversation; UndoBench critique); the alphaXiv memory-integrity paper and the HF dataset are the nearest, both unchecked.
- DEAD END: A published critique or replication of UndoBench's 46.72% / 53.33% - none found - PROBED: searched the paper title and read all 10 results (arXiv, four mirrors, one summary site, one talk page); no review, no replication, one month old.
- DEAD END: The S2 contract document Pivot's kill tables claim to encode - absent - PROBED: `grep -rl "CP-R1" .` and `grep -rl "S2 contract" .` → only test files; no `.md` in the tree names the table.
- DEAD END: A cross-process CO-c test for Pivot - not constructible as the system stands - PROBED: read `runtime.ts:246-256` (in-process `tails` map) and `pi-durable/README.md:881` ("no cross-process locking"); two hosts on one storage is out of contract, so an episode would measure a misconfiguration.
