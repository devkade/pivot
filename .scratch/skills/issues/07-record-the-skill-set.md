# Record which skills a Ticket ran with

Status: needs-triage
Type: task

## Why

A changed skill changes behaviour the way a changed prompt does, and prompts are pinned by hash so that a change is deliberate and measured. Benches compare runs; without a record of the skill set, two runs that differ only in skills cannot be told apart. The operator agreed this should be recorded (2026-11-25).

## What is asked

- A hash of the effective skill set (per role: names plus content hashes, after layering) written to each Ticket's telemetry when the Executor starts, and again when the set changes mid-Ticket (the list is re-read on every request).
- Bench results carry the same hash, so a report can say which skill set each arm ran with, and a run with skills can be compared with a run without them.
- Which `SKILL.md` files the Executor actually opened (with `read`), not only which were listed.

## Open questions

1. Is the per-request re-read (R3-2) kept, given that a mid-Ticket change makes one Ticket run under two sets?
2. Where does the hash live: telemetry only, or also on the Ticket record a card shows?
