# The in-process Watchdog is deleted once the outside Watchdog tells the person instead

Status: ready-for-agent
Type: task
Blocked by: 02
Deferred: until the outside Watchdog (`.scratch/watchdog/spec.md`) sends the stalled Ticket, connection-down and pending Receipt notices itself

`extensions/watchdog` was built as an in-process timer with fixed thresholds; the Watchdog the owner meant is an agent
session outside Pivot (01, answers 5 and 6). Its rules move out and the extension goes.

## What

Port `detect.ts`'s rules (stalled Ticket, connection down, Receipt pending) to the outside Watchdog, reading through the
server. Then delete `extensions/watchdog` with its settings, its hash-pinned notice sentence and the host's reader
(`host/src/watchdog.ts`); `migrate` drops an old `watchdog` entry. Docs keep "Watchdog" for the outside session only.

## Done when

For each of the three cases, a person receives a notice in the same situation before and after the deletion (named
test or `verify-pivot` run); `npm run check:dev` passes; a grep finds the in-process extension only in `.re0/`.
