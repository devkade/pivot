# Fan-out model (F0)

`FanOut.tla` asks the question of [the plan](../../../.re0/iteration/v3-superagent-fanout/plan.md) before any code exists: **when a follow-up in a Thread a live Ticket follows goes straight to that Ticket's Executor, does Pivot keep the promises of routing every input through Main, and what must be added to keep them?**

`FanOut` is the switch. `FALSE` is Pivot today (every message is decided by the Main Session); `TRUE` is the experiment (a live follower takes it, Main may only stop it).

## Run it

```bash
./run.sh              # about 6 minutes; needs a Java runtime (brew install openjdk@21)
./run.sh trace NAME   # the TLC output of one check, e.g. `./run.sh trace release-current-f4e`
```

Exit 0 only when every check gives the result it declares. 63 checks over two models, `FanOut.tla` (routing, below) and `FanOutRelease.tla` (where a Trigger ends up, at the end of this file). The jar (TLA 1.7.4) is shared with `verification/ticket-periods`.

## What it covers

One Thread, two messages, two Tickets, one crash. Actions map to code:

| Model action | Code |
|---|---|
| `Receive` | `receive.ts`: dedupe, fan-out to subscribers, relay to Main unless a live Ticket takes it |
| `EvalStarts`, `MainCreates`, `MainDelivers`, `MainIgnores`, `MainStops`, `EvalExpires` | `create-ticket.ts`, `deliver.ts`, `stop.ts`, and the Eval piece the 2nd milestone adds |
| `ExecutorTakes` | `deliver.ts`'s delivery ledger and the run the Executor Session gets |
| `ExecutorReports`, `RunEnds`, `SelfCheckReports` | `report.ts`; a run that ends without a Report is nudged and ends in `failed` (the built-in Executor's nudge loop) |
| `ExecutorHandsBack` | fan-out only: outside this Ticket, back to Main as a candidate |
| `TicketEnds` | `ready`/`dropped`; what no Report covered goes back to Main |
| `Stall`, `WatchdogFinds` | a run that never ends, and the Watchdog reporting it to a person |
| `Crash`, `Recover` | process death and Recovery |

Fairness is stated per message and per Ticket, literally in the `Spec` (TLC reads only literal WF/SF conjuncts). The Main Session, a crash and a stall are not fair: what a person did not decide, did not happen.

## Results

**Safety holds in both settings.** With every guard in place, `CustodyKept`, `NoDoubleRouting`, `StoppedHoldsNothing`, `HandedBackNotTaken` and `StoppedStaysStopped` hold with `FanOut=FALSE` and `TRUE`, in both scenarios (two requests; a request then a stop). A message never leaves every hand: it is waiting for Main, decided, held by a Ticket, or reported on.

**Each guard is load-bearing, except one.**

| Guard removed | What breaks |
|---|---|
| `OwnerBlocksMain` | `NoDoubleRouting`: Main ignores a message a Ticket is working on |
| `ReleaseOnStop` | `StoppedHoldsNothing`: a stopped Ticket keeps holding its inputs |
| `ReleaseOnEnd` | `AllSettled`: what an ended Ticket never reported on stays with it for ever |
| `Deadline` | `AllSettled`: a message Main never decides waits for ever |
| `HandbackOnce` | **nothing**: `deliver` already records what it handed to which Ticket, so a handed-back Trigger cannot come back to that Ticket. Superagent needs the guard because its Workers hold the Trigger themselves; in Pivot the deliver record does the work |

**A stall needs two things, not one.** With a run that can stop without ending (`CanStall`), `NoSilentStall` fails until a Watchdog reports the Ticket, and `AllSettled` fails too: the inputs that run took are never settled. The Watchdog reporting (`Watchdog=TRUE`) fixes both in this model, because the Ticket then goes on and takes what it held.

**The stall path is the weak point of the whole design, in both settings.** It is the only place where a person's message can sit unattended, and it is the same in today's Pivot and with fan-out: the difference is only who could have noticed earlier.

## Bugs this model found in itself

Written down because each one survived a full safety run before a liveness check or a scenario caught it:

1. **`Recover` was dead.** After the bulk edit that added `up` to every `UNCHANGED` list, `Recover` both set `up' = TRUE` and kept `up` unchanged, so it could never fire. One crash froze the system, and three liveness checks failed for that reason alone. TLC's fairness was fine all along.
2. **Fairness behind a name is ignored.** `Spec == Init /\ [][Next]_vars /\ Fairness` with `Fairness` a defined operator: TLC does not read the WF conjuncts, so every liveness check failed. They must be literals in the `Spec` (and not under `\A`).
3. **Released but not requeued.** Twice, at `end` and at handback: the owner was removed but nothing sent the message back to Main, which broke `CustodyKept`. The rule the model now states in one place: *removing an owner from a message that no Report covers and that has no decision makes it Main's to decide again.*
4. **A stopped Ticket kept what it had reported.** "Let go of what nobody reported" is not enough: an ended or stopped Ticket must hold nothing at all.
5. **Deliver had no idempotency.** Without the `gave` record, Main could deliver the same Trigger to the same Ticket twice; the second run never took it (the Ticket had already taken it), so the message never settled. Pivot has this record (`trigger.delivered`), the model did not.
6. **An ending Report settles what the run took.** `ready`/`dropped` is a Report; the inputs the run took are covered by it. Without that, the model produced messages that an ended Ticket had taken and never reported on.

## What this says for the code (F1 and later)

- The ownership protocol needs three pieces, not the six the plan listed: the **owner record** (fan-out puts it on the Trigger's Disposition), the **release-and-requeue rule** (one place, used by end, stop and a refused Resume), and **deliver's existing once-per-Ticket record** (which already gives handback-once).
- `HandbackOnce` as a separate guard is unnecessary. The plan's F2 slice can drop it and say why.
- `AllSettled` needs `Deadline` (an Eval that nobody decides must be recorded) and the nudge-to-`failed` path. Both exist today except the Eval deadline, which the 2nd milestone's Eval brings.
- A Watchdog that only reports is enough to settle the inputs *in this model*, because the Ticket goes on afterwards. Whether it is enough when the person does not go on is not modelled: a Ticket marked `failed` that nobody resumes keeps its inputs, and that is the same today.

## Limits

- **Two messages, two Tickets, one crash**, and a Thread that never forks. Correlation, bots and CI, PR or issue completion, pause and retry are out.
- **The model is a reading of the code**, not a proof of it. The claims it encodes come from `receive.ts`, `deliver.ts`, `create-ticket.ts`, `stop.ts`, `report.ts`, `executor-context.ts` and the built-in Executor's nudge loop, read in this session; no counterexample was replayed against the code yet (that is F4's job).
- **No "unread" state.** Pivot cannot tell whether an Executor read an input; the model uses "a Report after taking it" as the proxy, which is what `ExecutorRun.outcome.reported` gives the core. A stronger release rule would need the extension contract to say more (the plan's third falsifier).
- **A stalled Ticket that nobody resumes** keeps its inputs; the model lets it go on, which is why `stall-watchdog-reports` passes. Modelling the person staying away would need a `failed` state that blocks taking, and then the release would matter.

# Where a Trigger ends up (F4e)

`FanOutRelease.tla` is the second model, and it exists because five rounds of verification each found a new instance of one class at a new site (F3b, F4b, F4c, F4d, F4e). `FanOut.tla` above asks whether the routing protocol is sound, with custody as one variable. This one asks the question that kept re-opening:

> A Trigger must end in exactly one place, the Ticket's Executor or the Main Session. The decision to release it to Main is taken at four sites, from three different records. Can those records disagree?

They can. The model says so in 14 steps, and it says what closes it.

## The records it tracks

One Thread, one Ticket, its periods one after another (only the newest exists, as in Durable), one crash.

| Model | Code |
|---|---|
| `disp`, `delv`, `hb` | `TriggerDoc.disposition`, `.delivered[]`, that entry's `handback`. Session scope, so they outlive a period's seal |
| `fact` | the proposed `TriggerDoc.answered`. Nothing in the code yet |
| `pend` | `TicketThreadsDoc.pending`, written by `receive.ts`'s fan-out commit beside the Disposition (F4b) |
| `led` | `TicketStateDoc.deliveries`. Task scope, so Durable retires it at the terminal seal, which is the whole of F3b |
| `res`, `sup` | `TicketInput.resume`'s Trigger and `TicketStateDoc.resumeSuppressed` (F2d) |
| `took`, `ansd`, `relayed` | the model's own ground truth. What the Executor was handed, what a Report ended up answering, what reached Main |

`ExactlyOnePlace` is stated over the last row and never over the documents, so a rule that keeps its own books tidy while losing the Trigger still fails. It has three parts. Never both places. Never the same place twice. And, once nothing is running and the boot is over, never nowhere.

## What the current rule does

| Check | Result |
|---|---|
| `release-current-live-path` | **holds.** The live hand-over, a crash in its window, a hand-off that fails after the commit, a faulted end and its release: every fix from F1 to F4d does its job |
| `release-current-f4e` | **fails in 14 steps.** F4e |
| `release-current-stop` | **fails in 5 steps.** A stop cannot release a Trigger only the index names |
| `release-current-handback` | **fails in 7 steps.** An Executor can hand back a Trigger an earlier period already answered |

The F4e trace, in plain words. The Ticket is open, so a follow-up is handed to it and the Disposition and the index key land together. The period ends before `deliver` runs, so `deliver` takes its resumed branch, bakes the text into a new period's input and writes no ledger entry. That period's Executor answers it and the period completes. The settle prunes only the keys its own ledger names, and the ledger is empty, so the index key stays. A later, unrelated period faults with no Report. At the next boot `releaseFaultedTriggers` finds the key, sees a Trigger still owned by the Ticket with no handback, and sends an already-answered message to the Main Session. Both places.

The other two are the same class at other sites, and neither was on the queue. The stop one is the mirror image: the Trigger is in the index but not in the ledger `releaseStranded` reads, so the stop ends the Ticket and leaves it nowhere. `release-current-stop` is the first check to fail, in five steps, which is why `release-current-f4e` turns stop and handback off to reach F4e.

**The model describes the code, and the four `release-no-*` checks are the evidence.** Take away `receive.ts`'s index write and F4b comes back. Take away `deliverLanded` and F4c/F4d come back. Take away the settle's prune and F3b's stale key comes back. Take away the faulted-period release and the Trigger is simply lost. Each one fails on the live path alone, where everything else passes.

## The rule that closes it

Four sentences. The first three are the brief's proposal; the model needed the fourth and an amendment to the second.

1. A Trigger's own record gets one write-once terminal fact, `answered`.
2. It is set in the same commit as a period's terminal `completed` seal, for every Trigger that period answered: the keys of its ledger, **and the Trigger its own `TicketInput.resume` carries** unless a release already marked that text inert. The second half is the amendment. Without it, F4e survives the whole rule, which is what `release-no-mark-resume` shows.
3. A release is allowed only when the Trigger's record says `disposition = ticket(X)` and carries neither `answered` nor a `handback` for X. `releaseRecord` checks it itself. No caller's own reading decides.
4. The index is for finding candidates, never for deciding, and **every site finds through it**, `stop` included. That is the second amendment. `stop` reading only its period's ledger leaves the resume-carried Trigger nowhere, which is what `release-no-index-discovery` shows.

`release-proposed` holds with every action on, with one Trigger and with two. Each of the four sentences is load-bearing on its own (`release-no-terminal-fact`, `release-no-mark-resume`, `release-no-trigger-decides`, `release-no-index-discovery`).

**It replaces one existing guard and no more.** With the terminal fact in place, a key the settle forgot to prune is refused by the rule instead of released, so the F3b prune stops being load-bearing for safety (`release-settle-prune-moot` passes). Keep it anyway: it is what bounds the index's growth, which this model cannot see. The other two guards stay load-bearing under the new rule, and the two checks say so. `release-prop-no-index` is F4b again, because a rule that reads the Trigger's record still needs something to find the Trigger by. `release-prop-no-landed` is F4c/F4d again, because a release the rule permits is still a release, and `deliverLanded` is what stops the caller asking for one. A deeper fix for that would be to make the start phase refuse a ledger entry whose Trigger no longer names this Ticket; not modelled, not proposed here.

## What the model cannot check

1. **A Report answers everything the run was handed.** Nothing in the code links a Report to a delivery. `deliveries[].answers` is the list of *question ids* a delivery closed, written by `deliver` when it is called with `input.answers`, not evidence that the Executor dealt with that Trigger. So `answered` can only ever mean "this period's run was handed it, and the period ended on its own Report". An Executor that finishes while ignoring one of its inputs is called answered by the code and by this model alike, on every ending since F4g, the faulted one included. `FanOut.tla` rests on the same proxy; doing better needs the extension contract to say more.
2. **A run that reports done has read its inbox.** The model will not let a period complete, or fault after its Report, while something it was handed has not reached the Executor (`SettleCompleted` and `FaultAfterReport` share that precondition). The code's own redrive (`driveDeliveries`, at the start phase and at every open) is what makes that close to true. A hand-off that fails and is never retried before the period ends loses the Trigger under both rules, which is a different hole.
3. **"Nowhere" means no site can still find it.** A Trigger still named by the index, still owned by the Ticket and still releasable by the rule counts as not-yet-lost. The model does not require that a restart actually happens, and `releaseFaultedTriggers` runs only at boot (`runtime.ts` calls `noticeFaulted` inside `open`).
4. **One admission per commit is not a constraint on this design.** The settle would write several `TriggerDoc`s in one commit. Doc writes are not admissions, and `stop.ts`'s `releaseStranded` already writes several of the same records in one commit and says so in its own comment. Modelling it would not change the result, so it is not modelled.
5. **The boot passes run alone.** In the code the messengers start before `noticeFaulted`, so a live Trigger can arrive while the faulted-period release is running. The model does not interleave them.
6. **A stop, and a switch, end their period at once.** The window between the intent commit and the period's convergence is collapsed, so `deliver`'s refusal of a *stopping* period is modelled as its refusal of a stopped one. `RetrySwitch` collapses the same way: the code writes the result, releases and creates the new period in one commit, and the seal follows in the settle's own commit, with a crash window between them. What can land in that window is only what `deliver` does to a period whose result is recorded, which is to wait for the seal and resume (modelled: `DeliverLive` needs `~result`).
7. **Bounds.** One Ticket, at most three periods, one crash, one or two Triggers. A fault is an action, not a count of restarts: the model does not represent the restart limit, only the ending it produces.
 Other work that drives a Resume period is abstract (`OtherResume`), which is why a second concrete Trigger only repeats the shape. `release-proposed-two` runs it anyway.
8. **This is a reading of the code, not a proof of it.** The claims come from `receive.ts`, `deliver.ts`, `handback.ts`, `stop.ts`, `report.ts`, `ticket-task.ts`, `recovery.ts`, `runtime.ts` and `docs.ts`, read in this session. No counterexample was replayed against the code here; F4e's was already replayed by the sweep that found it.

## The rule in the code

The four sentences are implemented on `experiment/superagent-fanout`. Each row is one piece of the model and the one place the code carries it.

| Model | Code |
|---|---|
| `fact[t]` | `TriggerDoc.reported` (`docs.ts`), `{ ticketId, at }`, written once and never cleared. It is named for what the records can actually say: the run that was handed the Trigger ended on its own Report. A document stored at version 1 has no such field, and absent reads as not set (`migrate`) |
| `TerminalFact` and `MarkResume`, i.e. `AnsweredSet`, with `FactAtReport` | `handback.ts`'s `markReported`, called by `report.ts` in the commit that records the Report that ends the period (F4g below; it was the settle's seal commit until then). It reads the period's delivery ledger and the Trigger its own `TicketInput.resume` carries (skipped when `resumeSuppressed`), and sets `reported` on each |
| `RuleOK(t)` | `handback.ts`'s `releasable(trigger, ticketId)` |
| `TriggerDecides` | `releaseRecord` calls `releasable` itself and returns `undefined` instead of releasing. No caller takes its own reading any more |
| `StopSet` with `IndexDiscovery` | `stop.ts`'s `releaseStranded` takes its candidates from `TicketThreadsDoc.pending` and the period's ledger together |
| `PendSet`, `BootStuckRelease` | `recovery.ts`'s `releasePendingKey`, which relays what `releaseRecord` gives back and prunes the key it refuses |
| `Stamped(S)` | `releaseRecord`'s `recorded.handback = { reason, at }` |
| `Handback(t)` under `TriggerDecides` | `handback.ts`'s `handback`, which turns the refusal into the `trigger_reported` error |
| `SettlePrune` | the same settle's prune of `pending`, kept for growth, no longer load-bearing for safety |
| `IndexAtReceive` | `receive.ts`'s fan-out commit, unchanged |
| `LandedCheck` | `deliver.ts`'s `deliverLanded`, unchanged |
| `ResumeSuppress` | `releaseRecord`'s `openState.resumeSuppressed`, unchanged |
| `CanFaultRelease` | `recovery.ts`'s `releaseFaultedTriggers`, run from `noticeFaulted` at boot, unchanged |
| `DeliverResumed` | `deliver.ts`'s resumed branch, unchanged |
| `~result` on `DeliverLive`, `DeliverLiveFails`, `Stop` | `deliver.ts`'s `kind: "wait"` and `stop.ts`'s `state.result !== null` refusal: a period whose result is recorded takes no delivery and is not stopped, so nothing can be handed to, or taken from, a period a Report or a switch has ended |
| `RetrySwitch`, `switched` | `retry.ts`'s Executor switch (F4f below). `switched` is the model's own bookkeeping now: with the fact written by the Report's own commit, the code needs no flag on the result to tell the two endings apart (F4g) |
| `SwitchReleases` | `retry.ts`'s own call to `releaseStranded`, in the commit that ends the period |
| `FaultAfterReport` | the restart limit ending a period whose Report is already recorded, `faulted` (F4g) |

The three failing checks are replayed against the real core, each one failing before the rule landed and passing after, in `packages/core/test/fanout-release-rule.test.ts`.

| Check | Test |
|---|---|
| `release-current-f4e` | `F4e-reported-not-released` |
| `release-current-stop` | `F4e-stop-index` |
| `release-current-handback` | `F4e-handback-reported` |

Two places where the code is wider than the model, and what it does there:

1. **A Trigger the Main Session itself delivered.** The model has only fan-out hand-overs, so `disp = "ticket"` covers everything it represents. The code also carries Triggers Main handed to a Ticket with `deliver`, which fan-out never owns and which keep their own `main-session` Disposition. `releasable` recognises those through their delivery record, and the settle marks none of them, so `handback` keeps the behaviour F2 gave it for a Trigger Main routed.
2. **`DeliverRefused`'s own rule check.** `receive.ts`'s `fallbackToMain` is the other half of that model action, and it only ever runs for a Trigger received in the same call, which no period can have reported on yet. Reading the rule there would be dead code, so it is not read there. Recovery's half of the same action (`releaseStuckHandover`) does read it, through `releasePendingKey`.

Assumption 4 above held: the settle writes several `TriggerDoc`s in the commit that seals the period, and pi-durable counts only an admission (`submit`) and a table read after a table write, not plain document writes. The settle makes no admission at all, and `stop.ts`'s `releaseStranded` already wrote several of these records in one commit. No design change was needed.

# A period that ends without a Report (F4f)

A second-family read of the code against the model found an action the model did not have, and one defect behind it. `retry({executor: ...})` ends the open period by writing a `dropped` result of its own (`retry.ts`), and the settle took **any** result for the period's completing Report (`ticket-task.ts`), so every Trigger that period had been handed was marked `reported`. After that no site may release it (`handback` answers `trigger_reported`), the new Executor starts from the brief alone and never hears of it, and nothing goes back to Main. The person's follow-up is in nobody's hands. Assumption 1 is why the model could not see it: `reported` was defined as "the run ended on its own Report", and `SettleCompleted` could only follow `ExecReports`.

**The model has the action now (`RetrySwitch`, `switched`), and the rule as it landed fails on it.** `release-current-f4f`, 7 steps (`./run.sh trace release-current-f4f`): the Ticket is open, its run starts, a follow-up is handed to it, `deliver` takes the live branch, the switch ends the period with no Report, and the settle writes the fact and prunes the key its ledger names. `relayed` and `ansd` are both false and nothing can find the Trigger, so `NoLostTrigger` fails.

| Check | Result |
|---|---|
| `release-f4f-fact-only` | **fails.** Writing no fact is not enough on its own: the settle still prunes the index key its ledger names, and the new period is handed nothing, so the Trigger ends nowhere |
| `release-f4f-release-only` | holds. The release at the switch is the load-bearing half |
| `release-f4f-fixed`, `release-f4f-two` | hold, with every action on, one Trigger and two |
| `release-reach-switch-holds` | the state the fix is about (a switch ending a period that still holds a Trigger) is reachable |

So the model decides the shape of the fix, and not all of it. The switch must release; the two ways of keeping the record straight afterwards (restrict the fact to a period's own Report, or keep marking and rely on the release having moved the Disposition first) are the same on safety. The code takes the first, which is what the fact already claims to mean, and what the audit below needs to be true at every ending. The second is the same bet the F3b prune is now: correct today, held up by a fact stated somewhere else.

**The new Executor does not get the follow-up, and that is the existing contract, not a new choice.** A switch starts a period with `resume: null`, `lane: null` and `retrySwitchText`, which restates the brief and what the old Executor reported, because the new one has no earlier session (`executor-per-ticket.test.ts`: "gets the original brief, since it has no earlier session"). Nothing of the old period's inputs crosses. So the follow-up goes back to the Main Session as an ordinary candidate, with the Ticket itself among them, and Main can deliver it into the new period if it belongs there. That is what a stop already does, through the same `releaseStranded`.

## Every ending of a period, and what it says about the Triggers it held

This table is **the writers of a `completed` or `dropped` result found by grep in `packages/core/src`, plus the ways a period ends without one**. It is not the whole set by construction, and saying so is the point: a verifier found an ending it lacked (the faulted seal, F4g below) the round after it was written, because the audit asked which code writes a result and not which code ends a period. The restart limit ends one from outside `packages/core` entirely.

| Ending | Model | Can end a period holding a fan-out Trigger | `reported` |
|---|---|---|---|
| `report.ts`, a `ready`/`dropped` Report | `ExecReports` | yes | **set, in that same commit, and this is the only ending that writes it.** The Report is what the core has instead of evidence the Executor read each input (assumption 1) |
| `ticket-task.ts`, the settle that seals a period `completed` | `SettleCompleted` | it ends the period the Report above already ended | nothing to set: the Report's own commit wrote it. The settle prunes the index keys its ledger names, for growth (F3b) |
| the restart limit cutting off the seal of a period whose Report is recorded | `FaultAfterReport` | yes | **already set** by the Report's commit, which is the whole of F4g. The seal never runs, and the task-scoped `TicketStateDoc` that held the result is retired with the task, so nothing else could say it |
| `retry.ts`, the Executor switch | `RetrySwitch` then `SettleCompleted` | yes | not set: no Report of this period's own ever ran, and the switch releases what the period held in its own commit. F4f |
| `retry.ts`, a retry of a *faulted* period | outside the model (a new period after `SettleFaulted`) | yes, the faulted period held them | not set unless that period reported first. The new period is the newest one, so `noticeFaulted` skips the faulted record from then on and **the next boot does not release what it held**: a stop, a handback, or a later period of the same Ticket faulting is what reaches those keys, and until then they stay ticket-owned and releasable, which is assumption 3's "not yet lost" |
| `ticket-task.ts`, the settle with `result === null` | `SettleFaulted` | yes | not set, correctly: no run reported, so the keys stay in the index for the boot's faulted-period pass |
| the restart limit cutting off a period in its start phase | `SettleFaulted` | yes: a hand-over can land on a period whose start phase has not committed | not set, correctly. This is the one fault that happens before any Report, and `F3b-release-kill` drives it |
| `stop.ts`, the intent commit | `Stop` | yes | not set, correctly: `releaseStranded` releases in that same commit. A period whose result is recorded is refused instead |
| `ticket-task.ts`, the start phase refusing a stopping Ticket, and the task's `abort` handler | part of `Stop` | yes | not set, correctly: the stop's own commit already released, and neither path writes a result |
| `recovery.ts` | `Recover`, `BootAssign` | it restarts periods and replays stops; it writes no result at all | nothing to set. Its releases go through `releasePendingKey`, which asks `releaseRecord` |
| the built-in Executor's nudge, the Watchdog, the self-check | `ExecReports` | they call `report`, so they are the first row; a `failed` Report ends nothing | as the first row |

Two things follow. The fact is written where it is decided, so no later commit has to survive for it to be true. And every ending that is not a Report releases what it held in the commit that ends it, except the two faulted ones, which have no commit of their own and wait for the boot pass.

# A seal that faults after the Report (F4g)

A second-family verifier found the ending the audit above lacked. A period records its Report in `TicketStateDoc.result`, and the settle that turns that into the terminal `completed` seal is cut off, over and over, until the restart limit ends the task `faulted` instead (`scheduler.js`'s `restart_limit`; `test/compaction-kit.ts`'s `faultTicket` drives exactly this). The fact was written in the seal's own commit, so no fact was ever written, and the next boot's `releaseFaultedTriggers` read a Trigger that was still ticket-owned, unmarked and unhanded-back, and sent a message the Executor had already answered to the Main Session. Both places.

**Nothing of the period survives that fault.** The result and the delivery ledger live in `TicketStateDoc`, which is task-scoped, and the Session retires a task's documents in the commit that ends it, a fault included. `packages/core/test/fanout-release-rule.test.ts`'s `F4g-reported-fault` asserts both halves: the ledger names the Trigger while the period is open, and `scanDocuments` over that task's scope is empty once it has faulted. So the proposal that started this round, "skip the release when the period's `TicketStateDoc.result !== null`", cannot be written: at recovery time there is no such document. The records that outlive the period are the session-scoped ones, and the Trigger's own is the one that already carries the fact.

**So the fact moves one commit earlier, to the commit that records the Report.** That commit is the last one that can read the period's ledger, and nothing can be handed to a period whose result is recorded (`deliver`'s `kind: "wait"`), so the set it marks is the set the seal would have marked. `release-current-f4g` fails in 12 steps on the rule as it landed in `88627c1` (`./run.sh trace release-current-f4g`), with the boot's own release as the last step, and `release-f4g-fixed` holds with every action on.

| Check | Result |
|---|---|
| `release-current-f4g` | **fails in 12 steps.** Stop and handback are off so the counterexample is the boot release; with them on, the same gap lets a later period's Executor hand the Trigger back |
| `release-f4g-fixed`, `release-f4g-two` | hold, with every action on, one Trigger and two |
| `release-f4g-f4e` | holds: F4e, the stop and the handback stay closed with the fact written at the Report |
| `release-f4g-own-report-moot` | holds **without `FactOnOwnReport`**: a switch's result is not a Report, so moving the write to the Report leaves nothing for F4f's own flag to turn off. The code drops `TicketStateValue.result.switched` for that reason |
| `release-f4g-no-switch-release` | fails: F4f's other half, the release at the switch, is still load-bearing |
| `release-f4g-fault-release-still` | fails: the boot's faulted-period release still has its job, for a period that faults before it can report |
| `release-reach-reported-fault` | the state is reachable: a Trigger a period answered, that period faulted, the key still in the index |

**One modelling error came out with it.** `Stop` had no `~result` guard, so the model let a stop end a period whose Report was already recorded. `stop.ts` refuses that before writing anything (`state.result !== null` returns `ended`), the same window `deliver` and `retry` refuse. Under the old rule the gap was invisible; under the new one TLC found it at once, because a stop in that window would release a Trigger the Report had just covered. The guard is in the model now and every earlier check gives the same result with it.

**What it costs, and who pays.** A period that reported and then faulted now keeps what it was handed, including an input its Executor never read. Before this round that input went back to the Main Session, but only on the faulted path: on the ordinary completed path the seal has marked it since F4e, and before F4e the settle's prune lost it. Any correct fix makes the two paths agree, because no record tells an input the Report covered from one it ignored (assumption 1), and the verifier's own proposal would have made the same trade. The person is told when a Ticket faults, which is what is left for the unread case. `F4g-unconsumed` and `F4g-consumed` in `fanout-faulted-reachability.test.ts` are the same story with and without the Executor having read the text, and they now end the same way, which is the honest version of what the records can say.

**The counterexample replayed, and the coverage it moved.** `F4g-reported-fault` fails before the fix with the Disposition reading `main-session` where the rule wants `{ticket}`. Four tests that asserted the old faulted-path release (`F4g-unconsumed`, `F4g-consumed`, `F3b-legacy-pending`, `F3d`) assert the new one, and `F3b-release-kill` keeps the release itself under test by driving the one fault that happens before any Report: a period cut off in its start phase, which never commits, with the hand-over already in its ledger.
