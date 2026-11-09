# Decisions from the grilling session

Status: recorded

The operator answered in conversation, in Korean, over several rounds. This file records the outcome. Numbers (Q1, R2-4, ...) are the round and question they came from; later answers replaced earlier ones where noted. Nothing below is implemented.

## The layout

```
<PIVOT_HOME>/                      nothing else at the root
  bot/            0700             Main's side; the operator's and the system's files
    AGENTS.md                      Main's instructions (replaces SOUL.md and MAIN.md)
    (.agents/skills/<name>/)       reserved for Main's skills; not created now (Main skills deferred)
    config.json
    auth.json     0600
    state/                         machine-written: pivot.sqlite (+wal, shm), telemetry.sqlite, operator.sock, logs/
  agent/          0700             the Executors' side; trusted as a read source
    AGENTS.md                      Executors' instructions (replaces EXECUTOR.md)
    .agents/skills/<name>/         Executors' skills
    tickets/<ticketId>/            a Ticket's cwd (replaces work/<ticketId>)
    home/                          the shell's HOME (unchanged)
    <anything else>                what the agent keeps across Tickets
```

Why the split is by role: a Ticket's cwd is `agent/tickets/<id>`. Searching upward from there, as pi's loader does for `AGENTS.md` and `.agents/skills` (stated in Pots' prompt text, not tested), passes `agent/`, `<PIVOT_HOME>` and the user's home, and never `bot/`. So any Executor, external ones included, finds the Executors' instructions and skills by the standard search and never Main's. Main reads no files; the host reads `bot/` for it.

## Decided

| # | Decision |
|---|---|
| Q1 | Change the layout in one go, not in stages. Move the prod data with one script. No period in which both layouts work; an old layout fails with a message naming the script |
| Q3, Q4 | The Executors' side (`agent/`) is trusted as a read source. Each Ticket has its own folder, `agent/tickets/<id>` |
| R3-1, later | Executors' skills are `agent/.agents/skills/`, plus allow-listed skills from `~/.agents/skills` (S1-S3). No separate `agent/skills/` and no `workspace/` folder |
| Main skills, later | When Main skills are built, they live in `bot/.agents/skills/`. No `config/skills/` |
| Q5 | If Main gets skills, it is through a `skill` tool (option 1 of `skills/issues/02`), from `bot/.agents/skills/`. **Deferred**: Main gets no skills for now; nothing is built and the folder is not created |
| Q6 | `SOUL.md` is removed |
| R4-5 | Each role reads one instruction file, its folder's `AGENTS.md`. `MAIN.md` and `EXECUTOR.md` are removed. Text both roles need is written in both |
| R4-6 | No operator-only Executor instruction file for now. Accepted consequence: an Executor can edit `agent/AGENTS.md`; its change reaches later Tickets, not the running one (a Ticket's instructions are applied when its conversation is created, ADR 0013) |
| Q2 | Withdrawn: skills are not copied into each Ticket folder |
| Q7, R2-4 | The name is **Cron**. Cron lives in the core, not a plugin. A firing is a Trigger that goes through the Router to Main; Main decides what to do (create a Ticket, deliver, reply, nothing). ADR 0002 holds |
| R2-5 | `GLOSSARY.md` gets **Cron**, with _Avoid_: schedule, timer, routine, job. The Watchdog's timer Triggers keep their name |
| Q8 | Executors get no `pivot` command in their shell (option 1 of `cli/issues/06`) |
| R3-7, R3-8 | Resolved by the layout: Main's skills and instructions are not on an Executor's upward path |

## Decided in the last round

| # | Decision |
|---|---|
| R3-2 | An Executor's skill list is **re-read on every request** (option b), as Pots and Batty do. A skill written in `agent/.agents/skills/` appears in running Tickets at their next request. Accepted costs: the prompt cache misses when the list changes, and a running Ticket can see a skill another Ticket wrote. Instructions (`AGENTS.md`) are still applied once, when a Ticket's conversation is created (ADR 0013) |
| R3-4 | A Cron firing goes to **Main**, with the Tickets linked to that Cron attached as candidates. It never goes to an Executor directly. Details in "Cron firing" below |
| R3-5 | The firing's Trigger card carries the Cron's name, the original request verbatim, the occurrence time, and a line saying no person sent it now |
| R3-6 | Main gets `create_cron`, `list_crons`, `remove_cron`; the operator gets `pivot cron …`; both go through the core API (ADR 0011). Main's writes now include Crons; the ADR says so |
| R4-1 | Inside `bot/`, only machine-written files move to `bot/state/`; operator files, `auth.json` and `.agents/skills` stay directly in `bot/` |
| R4-2 | `<PIVOT_HOME>` holds only `bot/` and `agent/`; verification homes move under the dev home (`layout/issues/04`) |
| R4-3 | **No Workspace concept.** `agent/` is just the Executors' folder; the glossary gets no Workspace entry. Text that said "workspace" for it is superseded |
| R4-4 | No reserved-names rule. Nothing is written about `tickets/`, `home/`, `.agents/`, `AGENTS.md` inside `agent/` |

## Cron firing

Why not "into the Thread": in Pivot a Thread is a messenger's stream, such as a Discord thread (glossary). A firing that entered a Ticket's Thread as a message would be routed like a person's follow-up. With `routing.fanout` on, a message whose own Thread subscribes exactly one open Ticket goes straight to that Ticket's Executor and not to Main (`receive.ts`, `fanoutOwnerOf`, read). That is the case the operator raised, and it would let a Cron reach an Executor without Main. So a firing is not a Thread message:

- The core keeps, per Cron, the Tickets created from its firings (a link like a Subscription, ADR 0005). When Main calls `create_ticket` with a Cron firing's triggerRef, the core records the link.
- A firing is a Trigger from the core's `cron` source. Its candidates are the Tickets linked to that Cron, not a Thread's Subscriptions. It never takes the fan-out path, whatever `routing.fanout` says.
- The Cron remembers the Thread it was made in (if any) as its **reply Thread**: where Main's reply and the Start Thread of a Ticket created from the firing go, so the result reaches the person in the messenger. With no reply Thread (the operator made it from the CLI), Main answers in its own conversation, as for the operator source today.
- Main then decides as it does for any Trigger: deliver to an open linked Ticket, create a new one, reply, or nothing.

## Built-in Executor skills (S1-S3)

| # | Decision |
|---|---|
| S1 | The Built-in Executor may use the user's `~/.agents/skills` (shared with pi and the user's other agents). Main has no skills, so nothing of Main's can leak; this is a deliberate choice. It is an exception to ADR 0012: the folder is outside `PIVOT_HOME`, so prod, dev and lab share it |
| S2 | Skills from configured paths are filtered by an **allow list**: none load unless named. Reason: of 155 skills in `~/.agents/skills` (counted), many are for interactive use with a person, and their names and descriptions alone are about 40 KB per request (first lines only, so an underestimate) |
| S3 | `agent/.agents/skills/` stays: Pivot's own skills and those an Executor writes. Same name in both: `agent/` wins |

Config shape (proposal for the implementing task): `executors.builtin.skills = { paths: ["~/.agents/skills", "<PIVOT_HOME>/agent/.agents/skills"], include: [names] }`. Whether skills in `agent/.agents/skills/` also need to be listed in `include` is decided in that task (proposal: no; Pivot's own folder is always loaded).

## Risks accepted, stated so they are not rediscovered

- An Executor runs as the same OS user (ADR 0008). It can read `bot/` by absolute path. The layout never points it there; it does not prevent it.
- What an Executor writes to `agent/AGENTS.md` or `agent/.agents/skills/` becomes instructions for later Tickets. This is the price of trusting `agent/`.
- An external Executor that searches upward also reaches the user's own `~/.agents/skills` and `~/AGENTS.md`, because the search follows real paths, not `HOME`. The Built-in Executor loads with explicit paths and the defaults off; the plugin SDK contract must say external ones do the same.
- Text from one person's Thread left in `agent/` can be read by another Thread's Ticket.
- A skill an Executor writes reaches other running Tickets at their next request (R3-2 b).
- The user's `~/.agents/skills` is shared by every Pivot instance and by the user's other agents; an Executor can edit it (same OS user). Only allow-listed skills load (S1, S2).

## Decided in round 5

| # | Decision |
|---|---|
| R5-1 | Only Tickets that Main creates from a Cron firing are linked to that Cron. A Ticket a person asks for in the reply Thread is not linked |
| R5-2 | `remove_cron` stops and removes the Cron; its linked Tickets are untouched and the links are kept for history |
| R5-3 | Occurrences missed while Pivot was down (or the Cron was paused) are **coalesced into one firing**. The card says how many were missed and the last scheduled time; Main decides |
| R5-4 | A one-shot (`at`) Cron whose time passed while Pivot was down fires once at start and is then done. A firing counts as consumed once its Trigger is received |
| R5-6 | A firing Main does nothing with is not a failure. Its Disposition is recorded, and `list_crons` and `pivot status` show each Cron's last firing and what Main did (Ticket created, delivered, replied, nothing). Repeated Ticket failures are the Ticket's `failed` report and the Watchdog's concern, not a Cron rule |
| R5-7 | A global kill switch for the operator only: `pivot cron pause --all` or `cron.enabled: false` in `config.json`. Crons are kept; occurrences missed while paused are coalesced on resume (R5-3). Main does not get it |
| R5-8 | A `cron` expression is stored with a time zone (the machine's by default). Daylight-saving gaps and overlaps follow the library's rule |
| R5-9 | The verification skills default to `~/.pivot-dev/verify` and `~/.pivot-dev/verify-env`, under the dev home, not `~/.pivot-lab` as first written: ADR 0012 gives dev "code work and `verify-pivot`", lab is for research and benchmarks, and `verify-pivot` already copies its settings from `~/.pivot-dev`. They already read `PIVOT_VERIFY_ROOT` and `PIVOT_ENVCHK_ROOT` (`scripts/env.sh`), and `launch.sh` now refuses a root inside `~/.pivot` in both skills. Existing `~/.pivot/verify*` are listed for the operator, never deleted by a script |
| R5-10 | The bug note in `bot/issues/` moved to `.scratch/bugs/`; `bot/` keeps operational files only |
| R5-5 | **No firing limits**: no minimum interval, no hourly cap, no cap on the number of Crons. A Cron fires as its schedule says; the schedule bounds it, and missed occurrences coalesce (R5-3). Accepted risk: a Cron made with a wrong schedule (for example every minute instead of every morning) fires as written until someone pauses or removes it. Mitigation: `create_cron` returns the next few firing times in words, and Main's instructions say to tell the person those times |

## Still open

- The ADR: a draft is in `adr-draft.md`.
