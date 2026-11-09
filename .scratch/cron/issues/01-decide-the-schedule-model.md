# Decide Pivot's schedule model

Status: resolved
Type: grilling

## Questions to settle

1. **Who owns the clock.** A Source plugin (like the Watchdog's timer) that persists deadlines and calls `receive`, or the core? ADR 0006 and 0011 favour a plugin with no core change; check that durable deadlines can live in a plugin's own storage without a second writer to the core's documents (`check:deps` forbids that).
2. **What a firing becomes.** A Trigger from a `schedule` source, with a stable id of (job, occurrence). Main then decides: create a Ticket, deliver to an existing one, or reply. Or a direct-to-Ticket mode like Batty's `direct`; that bends ADR 0002 and would be its own decision.
3. **Missed occurrences.** Skip (Pots), coalesce into one (Batty), or fire each? Pick one per job type; say what happens to a one-shot that was due during downtime.
4. **Overlap.** If the last run's Ticket is still open when the next occurrence fires, skip, queue as a Trigger to the open Ticket (a follow-up), or open a second Ticket?
5. **Failure.** Pots wakes the bot once per failure streak. Batty reports an internal failure to main. What does Pivot show: a Report `failed` on the Ticket, a Health board entry, a Watchdog finding? Avoid one notice per failure.
6. **Cost-free checks.** Pots lets a routine run a shell command that wakes the bot only when needed. Is a similar "check first, raise a Trigger only on a hit" worth having, and who runs the command: a plugin, never an Executor shell (ADR 0008)?
7. **Creation.** How does a person or Main create a job: a Main tool through the core API, a CLI command (see `.scratch/cli`), or a config entry? Main's only writes today are Tickets and replies.
8. **Silent result.** Batty has `NO_REPLY`. Pivot's Ticket ends Completed after the Executor reports Ready; check whether a scheduled Ticket that has nothing to say needs a way to end without a message in the thread.

## Added after reading Dori and Ultimate

9. **Runaway limit.** Should a schedule pause itself when it fires too often (Ultimate: the 7th fire in an hour)? Pick a limit and where it is checked.
10. **Failure streak.** Pick the count and what resets it (Ultimate resets on a fire or an hour of running; Dori stops at 2 attempts and asks). Who is told: a Report `failed` on the Ticket, a Health entry, or a Watchdog finding?
11. **Global kill switch.** Is there one file or setting that stops all scheduled work (Dori `loop/stop`), separate from deleting jobs? Operator-only.
12. **Admission.** Should a scheduled firing be held when open Tickets already fill the Executor limit or the host is loaded (Dori: `max-lanes`, load and memory gates)? Pivot has no host-load check today.
13. **Idempotent creation.** Use a caller-given key so creating the same schedule twice returns the first (Ultimate `key`; compare ADR 0004's deterministic Ticket ids).
14. **Questions to the person.** A scheduled item that needs a decision should wait and be asked once, with one reminder (Dori: after 6 hours), not retried (the Ticket's Blocked state may already cover this; check).

## Acceptance for closing

A recorded answer per question. If a plugin follows, a prototype with `test:kill`-style repeated kills across a firing: one Trigger per occurrence, no duplicate Ticket, no lost occurrence that the chosen rule says must run.

## Decided so far

Questions 1, 2 and 7 are answered: the clock is in the core; a firing becomes a Trigger to Main, and Main decides; Main and the operator create Crons (proposal R3-6). Questions 3-6 and 8-14 (missed occurrences, overlap, failure, cheap checks, silent results, hourly limit, failure streak, kill switch, admission, idempotent creation, questions to a person) are open. Overlap may need no Cron rule: the firing carries the Cron's linked Tickets as candidates, so Main sees an open one and can deliver to it (R3-4). Record: `.scratch/layout/decisions.md`.

Round 5 (record: `.scratch/layout/decisions.md`): missed occurrences coalesce into one firing (R5-3); one-shots fire once after downtime (R5-4); a firing Main ignores is not a failure, and the last firing's outcome is shown (R5-6); operator-only global pause (R5-7); time zone stored per Cron (R5-8); only Tickets created from a firing are linked (R5-1); removal keeps links (R5-2). R5-5: no firing limits (no minimum interval, no hourly cap, no count cap); a wrong schedule is accepted as a risk. Mitigation: `create_cron` returns the next few firing times in words and Main tells the person.

## Answer

All questions answered; record in `.scratch/layout/decisions.md` (Q7, R2-4, R2-5, R3-4 to R3-6, R5-1 to R5-8). Implementation: `cron/issues/02`.
