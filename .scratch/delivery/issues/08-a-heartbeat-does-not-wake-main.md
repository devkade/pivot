# A heartbeat reaches the thread without waking Main

Status: needs-triage
Type: task

**From:** the review of `feat/executor-note` on 2026-11-19, where Kade weighed what it costs that every mid-work
report wakes Main, and Ultimate's `note` (`extensions/lineage/server.ts`, `leaveNote`), which appends a `write` entry
and wakes nobody.

## Problem

Every relayed `progress` Report is a Main turn: `report.ts` submits it to Main as an `input` with `whenBusy:
"followUp"`, and Main writes the thread's line with `reply` (`prompts/main.md`, the progress bullet). On the verify host
one such turn read about 5.2k input tokens (run `20261119-151431`). While it runs, a person's message waits behind it,
and Main can still misreport a heartbeat as the result, which is why `main.md` carries a rule against it.

A heartbeat needs no judgement: it says where the work stands. A note does (the brief's premise is wrong, a risky step
is next), so it should keep waking Main. The window was raised to fifteen minutes instead (`ac3c7fe`); that bounds the
cost and leaves the path.

## Target

- A heartbeat goes to the Ticket's thread as a Receipt the core sends itself, as the ack does, and is not submitted to
  Main. Main learns where a Ticket stands from `read_ticket`/`find_tickets`, or from a `write` entry that does not run a
  turn (to be decided; a `write` entry still costs context on Main's next turn).
- A note keeps today's path: Main is woken and passes it on with what it changes for the person.
- The heartbeat's text is the Executor's own words, so it is written in the person's language: the Executor's prompt or
  the progress tool says so. Today Main translated it (seen in run `20261119-151431`: the Executor's English step reached
  the thread as Korean).

## Open questions

- Does this belong to `05-one-answer-path.md`, whose list of writers to a Thread a core-sent heartbeat would change?
- `main.md`'s heartbeat rule goes away with the relay; the pin moves with it.
- Whether a stall the Watchdog reports still reads `lastProgressAt` the same way when the heartbeat no longer passes
  through `report`.
