# No turn limit by default, and who stops a runaway run instead

Status: needs-triage
Type: grilling

**From:** the review of `fix/turn-limit-hang` on 2026-11-19. Kade: no coding agent has a turn limit, so Pivot should not
need one either. The default should be no limit (a limit may stay as a setting), and stopping work that has gone wrong
must be something the Watchdog or Main can do, so nothing is ever blocked by a limit. Decide it together with the
Watchdog redesign (`../spec.md`), not on its own.

## Where it stands

- The limit is Pivot's own. Durable's `maxTurns` is optional and unset means no limit (`pi-durable`
  `harness/types.d.ts`); the built-in Executor sets `BUILTIN_DEFAULT_MAX_TURNS` (`packages/core/src/builtin-executor.ts`),
  40 at `71e440e` with no reason given, 120 since `59d96c6` after a planning Ticket was cut off three times at 40.
- At 120, 24 submissions on 16 of 51 Tickets on `pivot-dev` ended at the limit and 3 Tickets hung for ever
  (ticket 4d1a98966bb7e16e). `fix/turn-limit-hang` (`4607ac1`) answers by continuing a run cut off at the limit up to
  3 times, then reporting `failed`: the limit cuts the work and new code stitches it back.
- What the limit guarded: a run that loops (fast tool calls, no progress) spends tokens with nobody watching. `hung-step`
  (`8d84447`) catches a step that does not move, not a loop that moves fast.
- Today nobody but the person stops anything. `prompts/main.md` says "Never stop or retry a ticket because of a watchdog
  or timer trigger: only a person withdraws a ticket's mandate" (since `db51c5e`); the notice text tells Main only to tell
  the person. `../spec.md` W1 decided that the Watchdog tells Main and Main decides, without deciding what Main may do.
- The core can `stop` (final: a stopped Ticket never resumes), `retry`, and `abortMain` (Main's own run only). It has no
  way to end an Executor run and keep the Ticket open.
- The in-process Watchdog these rules live in is to be replaced by the Sidecar (`../spec.md`) and deleted
  (`structure/14`). `8d84447`'s new rules (`hung-step`, `turns-near-limit`, a silence notice only when nothing runs) are
  in that extension, so they move with whatever is decided here.

## Proposal to grill

Detection stays in the Watchdog, deterministic; judgment is Main's; what Main does alone is reversible.

1. The built-in Executor has no default turn limit. `executors.builtin.maxTurns` stays an optional setting; a run cut off
   by it is continued as `fix/turn-limit-hang` does.
2. The Watchdog's signals: `hung-step` (kept), many turns in one run (`turns-near-limit` renamed, e.g. 300, a notice and
   never a cut), a repeat loop (the same tool with the same arguments N times in one run, new), `stalled-ticket` (kept,
   and its answer is waking the Ticket, not stopping it). A cost signal (tokens or money per Ticket) is left for later.
3. Main's ladder on a notice: tell the person in the Ticket's thread and ask whether to stop; when the same signal comes
   again with no answer, end the Executor's run and keep the Ticket open, so one message resumes it (a new core entry);
   `stop_ticket` stays the person's. `main.md`'s watchdog rule and the notice text change with it, and their pins.

## Open questions

1. How far may Main go alone: ending the run (reversible), or `stop_ticket` too?
2. Is "Watchdog detects, Main decides" (W1) the shape, or does the Watchdog act on a Ticket itself (spec option A or C)?
3. Which signals: the repeat loop, a cost bound, others?
4. How long to wait for the person before acting: until the same signal is seen again, or a wall-clock threshold?
5. Does the in-process extension take any of this before the Sidecar exists, or does it all wait for the Sidecar?
6. `fix/turn-limit-hang`: its core half (`reportedSince` no longer counts a `progress` Report; a run cut off by
   `turn_limit` or `model_error` is continued) is needed with or without a limit. Its Watchdog half is in the extension
   this issue reshapes. Merge the core half alone, or hold the branch until this is decided?
