# Implement Cron in the core

Status: needs-triage
Type: task
Blocked by: layout/02 (paths), docs ADR for Cron (see below)

## What

Per `.scratch/layout/decisions.md`:

- A core document per Cron: id, schedule (`at`, `every`, or a `cron` expression with its time zone), the original request verbatim, the reply Thread (optional), paused flag, next firing time, last firing and its outcome, linked Ticket ids.
- A durable wait for the earliest next firing. At the time, the core calls `receive` with a Trigger from the `cron` source whose triggerId is (Cron id, occurrence time), so Recovery dedups it (`receive.ts` keys Triggers by source and triggerId).
- The Trigger's candidates are the Cron's linked Tickets, not a Thread's Subscriptions; it never takes the fan-out path (`fanoutOwnerOf`).
- Card: Cron name, the request verbatim, the occurrence time, missed-occurrence count and last scheduled time when coalesced, and a line saying no person sent it now. The card's fixed sentences go in `instructions/cards.md` (hash-pinned).
- When Main calls `create_ticket` with a firing's triggerRef, the core links the Ticket to the Cron and uses the reply Thread as its Start Thread (or the plain-text path when there is none).
- Main tools: `create_cron` (idempotent by a key; returns the next few firing times in words), `list_crons` (with each Cron's last outcome), `remove_cron` (keeps links). Tool descriptions in `instructions/tools/`. One sentence in `main.md`: tell the person the next firing times after creating a Cron. Both are hash-pinned; update the hashes and rerun the fan-out evals that measure Main's text.
- Core API entries for the same operations (ADR 0011), and a global pause read from `config.json` `cron.enabled`.
- No firing limits (R5-5).

## Acceptance

1. Kill the process between firing time and `receive`, and after `receive` (`test:kill` pattern): one Trigger per occurrence, no duplicate Ticket.
2. Downtime over three occurrences: one firing, card says three missed. A passed one-shot fires once after start and never again.
3. With `routing.fanout` on and one open linked Ticket, a firing still reaches Main.
4. A firing Main ignores is recorded and shown by `list_crons`; nothing retries it.
5. Global pause: no firings; on resume, one coalesced firing per Cron.
6. Time zone: a Cron made in one zone fires at that zone's wall time after the host's zone changes.
7. `npm run check` (including `check:deps`) passes; the wording-hash tests are updated in the same commit.

## Before starting

Write the Cron ADR: Cron is a core capability; a firing is a Trigger to Main; Main's writes now include Crons; no firing limits; missed occurrences coalesce. Add **Cron** to `GLOSSARY.md` (_Avoid_: schedule, timer, routine, job).
