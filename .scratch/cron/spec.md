# Scheduled and recurring work

Status: needs-triage

## Decided (grilling, see `.scratch/layout/decisions.md`)

- The name is **Cron** (glossary: _Avoid_ schedule, timer, routine, job; the Watchdog's timer Triggers keep their name).
- Cron is part of the core, not an extension. The core keeps each Cron and its next firing time durably.
- A firing is a Trigger that goes through `receive` and the Router to Main. Main decides: create a Ticket, deliver, reply, or nothing. ADR 0002 holds.
- R3-4: a firing goes to Main with the Tickets linked to that Cron as candidates; it is not a Thread message and never takes the fan-out path. The Cron's reply Thread (where it was made) is where Main answers and where a new Ticket starts. See "Cron firing" in `.scratch/layout/decisions.md`.
- R3-5: the card carries the Cron's name, the original request verbatim, the occurrence time, and a line saying no person sent it now.
- R3-6: Main has `create_cron`, `list_crons`, `remove_cron`; the operator has `pivot cron`; both through the core API.

The earlier text below that puts the clock in a Source extension, or lets a Cron create a Ticket itself, is superseded.

## Why

Pivot reacts to people. Its only clock today is the Watchdog, which reads Health and raises timer Triggers (`extensions/watchdog`, roadmap S7). A person cannot say "every Monday, check X" or "remind me at 5 pm" and get a Ticket. Pots and Batty both have this, built differently, and each has a rule Pivot would have to choose on purpose.

## What the others do (docs read; code not read for this)

| | Pots | Batty |
|---|---|---|
| Object | timed wake (`pots wake`, once) and routine (`--every` or `--cron`, named) | cron job with a title; one schedule or several triggers (`at`, `every`, `cron`) under one job |
| What a run does | `--note` wakes the bot with the note; `--run` runs a shell command that decides itself whether to wake the bot, so a watch costs no model call until something happens | each run starts a fresh worker in the chosen workspace; its final result is delivered |
| Missed times | skipped; the next run is the next time from now | coalesced into one run, including overdue ones after downtime; consumed one-shots stay consumed |
| Overlap | skipped while the last run of the same routine still runs | runs and queues stay distinct |
| Failure | a failed run wakes the bot once, then stays quiet until a run succeeds | direct delivery failure sends main an internal failure report |
| Delivery | to the bot, which decides | `assistant` (main delivers) or `direct` (shown to the user; main keeps it as already delivered); `NO_REPLY` result creates neither |
| Offline | not stated | due jobs wait for network connectivity; a model request retried during an outage without writing errors to history |
| Fallback | a check-in every 120 minutes when no timed wake is pending | none stated |
| Storage | same SQLite as everything | durable deadlines per trigger |

## What Pivot already has

- A timer Source exists in spirit: the Watchdog raises timer Triggers into Receive. The Source seam is already the right place for a clock.
- ADR 0002: every input goes through the Router. A scheduled run is a Trigger, not a side door to an Executor.
- ADR 0004: deterministic Ticket IDs. A scheduled run needs a stable id (job plus occurrence) so a Recovery after a crash does not create two Tickets for one occurrence.
- Recovery and `test:kill` already test repeated kills for duplicates; a scheduler must pass the same.

## Two more references (read later; see `.re0/research/dori.md`, `ultimate.md`)

| | Dori hourly loop (`dori-superagent`, code read) | Ultimate automations (docs read; code not read) |
|---|---|---|
| Object | a backlog item (`open / running / done / dropped`) that becomes a lane when the loop starts it | an automation with one trigger: schedule (`cron`, `at`, `in`, `every`), event, context threshold, or a supervised script |
| Run | once an hour: gate, sync with live lanes, audit, pull, ask, record | prompt run (a fresh conversation per fire) or subscribers (wake existing conversations) |
| Missed times | the hourly run is skipped when a stamp says one ran less than an interval ago | overdue fires run **once** after a restart |
| Overlap | a lock file made whole with a hard link and taken over by rename; a stale lock is taken over | an overlapping prompt run is recorded as **skipped** |
| Limits | at most `max-lanes` (3) open, `max-starts` (2) per run, none when load or memory is bad | the **seventh fire within an hour pauses** the automation and escalates |
| Failure | an item whose lane was lost goes back to open; after 2 attempts it gets a `decision` (a question for the human) and is never started until answered | a script that fails 3 times in a row (a fire, or an hour of running, resets the count) stops as `failed` and escalates; the watcher agent repairs it |
| Human input | an item with a `decision` waits; asked once, reminded once after 6 hours | questions go through @ultimate, which weighs in and asks the user |
| Kill switch | a `loop/stop` file | pause per automation; the user can pause |
| Idempotent create | item id is the lane key; a running or open id is refused | `create` with a `key` returns the automation that already has it |
| History kept | last 168 run records | last 50 runs per automation |
| In use here | the `backlog/`, `receipts/` and `loop/runs/` directories were empty when read; no usage evidence | not run |

Common rules the four references (Pots, Batty, Dori, Ultimate) agree on, which Pivot can take as the starting set:

1. An overlapping run is skipped and recorded, not queued and not run twice.
2. Missed occurrences become **one** run (Batty, Ultimate) or are dropped (Pots); none run each.
3. A runaway schedule stops itself (Ultimate: 7th fire in an hour; Dori: slot and start limits).
4. A repeating failure asks a person once, and is not retried forever (Dori: 2 attempts then a decision; Ultimate: 3 failures then escalate; Pots: a failed run wakes once until it succeeds).
5. Creating the same schedule twice does not make two (Ultimate `key`, Pots routine name).
6. There is a kill switch that stops all scheduled work without editing the schedules (Dori `loop/stop`).

## Constraints Pivot adds

- ADR 0001: Main decides whether to hand work over; a schedule must not complete a Ticket or judge it.
- The Router stays reachable while Executor Sessions come and go; a long scheduled run is an Executor Session, not a Main turn.
- Time zone and daylight changes: say which clock (Pots uses the computer's zone, Batty stores a zone per cron trigger).

## Issues

- 01 Decide the schedule model and its failure rules (grilling)
