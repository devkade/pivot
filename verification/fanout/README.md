# Fan-out model (F0)

`FanOut.tla` asks the question of [the plan](../../../.re0/iteration/v3-superagent-fanout/plan.md) before any code exists: **when a follow-up in a Thread a live Ticket follows goes straight to that Ticket's Executor, does Pivot keep the promises ADR 0002 buys, and what must be added to keep them?**

`FanOut` is the switch. `FALSE` is Pivot today (every message is decided by the Main Session); `TRUE` is the experiment (a live follower takes it, Main may only stop it).

## Run it

```bash
./run.sh              # about 5 minutes; needs a Java runtime (brew install openjdk@21)
./run.sh trace NAME   # the TLC output of one check, e.g. `./run.sh trace no-owner-blocks`
```

Exit 0 only when every check gives the result it declares. The jar (TLA 1.7.4) is shared with `verification/ticket-periods`.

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
- **No "unread" state.** Pivot cannot tell whether an Executor read an input; the model uses "a Report after taking it" as the proxy, which is what `ExecutorRun.outcome.reported` gives the core. A stronger release rule would need the plugin contract to say more (the plan's third falsifier).
- **A stalled Ticket that nobody resumes** keeps its inputs; the model lets it go on, which is why `stall-watchdog-reports` passes. Modelling the person staying away would need a `failed` state that blocks taking, and then the release would matter.
