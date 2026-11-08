# Fan-out experiment: superagent-style delivery to the Executor

Status: **experiment plan.** Branch `experiment/superagent-fanout`, cut from `main` at `66c42ed`. It is not a milestone commitment: [docs/roadmap.md](../../../docs/roadmap.md) lists Fan-out as an option of the 2nd milestone, and this branch tests it early with the evidence from [the superagent analysis](../../research/agent-systems/deepseek-super-agent/structure-analysis.md), [the source reading](../../research/agent-systems/deepseek-super-agent/code-reading.md) and [its TLA+ verification](../../research/agent-systems/deepseek-super-agent/tla/README.md).

## The question

ADR 0002 bought one entry point and one decision maker by sending every Trigger, follow-ups included, through the Main Session. The superagent prototype buys the opposite: a follow-up in a Thread a Ticket subscribes to goes straight to that Ticket's Executor, and the Executor decides whether it belongs there.

**Does Pivot keep the promises a person relies on when a follow-up goes straight to the Executor, and what does keeping them cost?**

1. Which promises break if the ownership protocol is not there? Answered in the model before any code.
2. What does the protocol cost in Main Session turns, tokens and failure modes, against what fan-out saves?
3. Can an Executor that is not a durable conversation take part at all?

## What we borrow from superagent, and what we do not

**Borrow** (each traces to code in the prototype):

| Borrowed | What it means in Pivot |
|---|---|
| Fan-out on subscribed Threads | A Trigger in a Thread a live Ticket follows reaches that Ticket's Executor without a Main Session turn. |
| Ownership | The Executor decides whether a follow-up is inside its work, rather than Main deciding in advance. |
| Handback, once | An Executor can return a Trigger with a reason; it becomes a candidate for Main again, and the Ticket cannot take it a second time. |
| Release of unread inputs | When a Ticket ends, is stopped, or loses its Mandate, the inputs its Executor never read go back to Main instead of disappearing. |
| "Unread is not accounted for" | A message counts as handled only when a step of the Executor really took it into its history. |
| Main may only stop an owned message | The Main Session cannot accept, deliver or ignore a message a live Executor owns. |

**Not borrowed** (deliberately, with the reason):

- **PR-defined completion.** Coding-domain. Pivot's completion is the Executor's Ready report (ADR 0001); a Source that follows something (a pull request, an issue) is a later, separate item.
- **Eval, Gate, Mandate and observe mode.** These answer a different question (may work nobody asked for start?), and their glossary entries are marked "terms not used yet". A later cycle, not this branch.
- **Worker-to-Worker coordination through shared subscriptions.** It exists in superagent because Workers report to no one else; in Pivot a Thread's Tickets are visible to Main, which is the coordination point.
- **The superagent vocabulary** (Ticket stages, Reports, Disposition names are Pivot's). Only the mechanisms come across.

## Design: one switch

`routing.fanout` in the settings file, default **off**. Off is today's behaviour, byte for byte. On changes only the path of a Trigger that a live Ticket follows.

**Receive (fan-out on).** The core records the Disposition with the kind it already defines for this case, `{ kind: "ticket", ticketId }` (plus the other subscribers when a Thread has several), and does not relay to the Main Session. It hands the Trigger to the owner Executor through the same per-Ticket lock and delivery ledger `deliver` uses, so idempotency, the Delivery record, Resume and the `deliveredTo` bookkeeping keep one implementation.

**Main Session (fan-out on).** It receives a notice, not a decision: the Trigger, its owner, the reason it went there, and the one action it may take, `stop_ticket`. `create_ticket`, `deliver` and "ignore" are refused by the core for an owned Trigger, as superagent refuses them with `workerDecides`.

**Executor.** Two additions:

- `handback`: returns the Trigger with a one-sentence reason. The core records it on the Disposition, refuses a second handback for the same Ticket, and turns the Trigger into a candidate card for Main when no other Ticket owns it.
- The Executor is told, in its prompt, that an input it did not ask for may be outside its work, and that dropping it silently is not an option: it either works on it, replies through `report`, or hands it back.

**Release.** On the end of a period, on `stop`, and when a Resume is refused because the Mandate no longer holds, the inputs the Executor never read go back to Main as candidates. This is superagent's `letGo`, and it is what keeps "no message disappears" true without fan-out deciding it.

**Constraint: only conversation-owned Executors.** An Executor without an `agentProfile` is an external agent whose contract (`start`, `deliver`, `stop`) has no way to say whether it read an input, and no tool for `handback`. While fan-out is on, a Trigger on a Thread whose Ticket runs on such an Executor takes the old path through Main, and the Health board says so. This is a finding about the plugin contract, not a shortcut: the experiment should say whether the contract needs a fourth call.

## Promises, and where each is checked

| Promise, in the reader's words | Model | Deterministic test | SIGKILL |
|---|---|---|---|
| A person's message never disappears | `CustodyKept`, `AllAccounted` | yes | yes |
| A message a worker owns is not also handled as new work | `NoDoubleRouting` | yes | yes |
| A Ticket a person stopped takes nothing, ever | `StoppedGetsNothing`, `StoppedStaysStopped` | yes (exists) | yes (exists) |
| Something unseen is finally seen: a stall, an unanswered message, a refused Resume | `NoSilentStall` | Watchdog test | — |
| The same answer is not sent twice; a stopped Ticket's work is not reported as done | existing Ticket-periods model | exists | exists |

## Slices

Each slice ends with something a person can try. Order is fixed: the model first, because it is the cheapest place to find out that a promise cannot be kept.

| Slice | What is visible when it is done | Check |
|---|---|---|
| **F0** ✅ | The model has a `FanOut` switch; both settings hold every promise, or the difference is written down | done: [`verification/fanout`](../../../verification/fanout/README.md), 25 checks, all as declared |
| **F1** | With fan-out on, a follow-up in a Ticket's Thread reaches its Executor with no Main Session turn, and the Disposition says `ticket` | behaviour test: turn count, Disposition, duplicate follow-up under concurrency |
| **F2** | Main cannot take an owned message except to stop it; an Executor can hand it back and Main decides again | behaviour test: refusal codes, the candidate card. F0 found that "hand it back once" needs no guard of its own: deliver already records what it handed to which Ticket |
| **F3** | An ended, stopped or Mandate-lost Ticket gives back what no Report covered | behaviour test: release paths, no duplicate candidate, a stopped Ticket holds nothing. F0 puts the rule in one place (remove the owner, requeue if no Report covers it) |
| **F4** | The new points are kill-safe: no lost message, no double delivery | new failpoints + `test:fanout` SIGKILL suite |
| **F5** | A number: what fan-out costs and saves | A/B run, report in this folder |

## Success criteria, and what would falsify the experiment

**Success** means all of these:

1. Every promise in the table above holds with fan-out off **and** on, in the model and in the deterministic tests.
2. The Main Session's work per follow-up drops measurably (turns and tokens), and no message ends up owned by a Ticket that a person cannot see.
3. The added surface is bounded: one switch, one entry point, two tools, the release paths, and the tests that cover them.

**A falsifier**, any of which ends the experiment with a written finding rather than a merge:

- A promise can only be kept by a guard that needs a Main Session turn anyway, so fan-out saves nothing.
- Ownership cannot be released without a new capability (for example a running Executor has no way to answer "did you read it?"), so the design needs the plugin contract changed first.
- With fan-out on, a person's message can sit owned by a Ticket that never reports, and neither the Watchdog nor a Main Session turn can see it.

## Risks

- **Two Tickets, one Thread.** The superagent model shows both subscribers can take and acknowledge the same message (F4 there). Pivot must decide, in this branch, whether fan-out goes to every subscriber or to one owner chosen deterministically; the model answers it before the code does.
- **Ownership outliving a dead Executor.** Release happens at the end of a period, so a Ticket whose Executor died while holding an unread message waits for the Watchdog. That is the existing stalled-Ticket path, and it is why the model now has a stall detector at all.
- **Doubled surface.** Every fan-out behaviour has to hold with the switch off too, and the switch must not become a second product.
- **The glossary already defines Fan-out.** If the code ends up meaning something else, the glossary changes with it, in the same commitment.

## Out of scope

Eval, Gate, Mandate and observe mode; external-harness Executors taking part in fan-out; PR- or issue-defined completion; Watchdog L2; the panel; long-term memory.

## Evidence to produce

- The model and its checks, under `verification/fanout/`.
- Behaviour tests and a SIGKILL suite in `packages/core/test`.
- `report.md` in this folder: what the model found, what the code did, and the A/B numbers, including the cases where the answer was no.
