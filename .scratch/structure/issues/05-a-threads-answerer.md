# Who took a Thread and who may answer in it are separate facts

Status: resolved
Type: task
Blocked by: 04

`ThreadDoc` gains `channel?: EntryId` beside `entry`, and `composed.homeChannel` names the fallback. `reply`, `outbox`,
`deliver`, `recovery` and `status` ask for the Thread's channel, not for the source's extension. A run whose Thread has
no channel keeps answering in plain text, as today.

## Done when

A test opens a Ticket from one entry's Trigger and has its result answered through another entry's channel (the GitHub
event, Discord answer case); the Ticket-period model is unchanged and green.

## Done

`ThreadState` (`docs.ts`) gains `channel?: EntryId`; `threadChannelOf(thread)` is the one place that reads it (`channel ??
entry`), so an existing row with no `channel` key answers exactly as it always has. `homeChannel` is `composed`'s own
field (`compose.ts`): `config.home.channel` (new, validated against the `channels` table the way `executors.default`
is) if the settings file names one, else the single channel entry, else absent. It reaches the core as
`PivotCoreOptions.homeChannel` and `rt.homeChannel()` (`runtime-context.ts`, `runtime.ts`).

The mechanism lives in `create-ticket.ts`: when the triggering source itself has no channel, `createTicket` falls back
to `rt.channel(rt.homeChannel())` to open the Thread and send the acknowledgement, and records that entry on the new
`ThreadDoc` only when it differs from the Trigger's own entry. `reply.ts`, `outbox.ts` and `recovery.ts`'s
`sweepOutbox` now resolve a Thread's Channel through `threadChannelOf`, not `thread.entry`; `deliver.ts`'s attachability
check reads the primary Thread's own recorded channel the same way; `status.ts` exposes the resolved channel on
`ThreadLastTrigger` (only when it diverges), surfaced by `npm run status -w @pivot/host`.

Tests: `packages/core/test/thread-answerer.test.ts` ("a Ticket opened from one entry's Trigger is answered through
another entry's channel (home channel)", "a Ticket opened from a source with its own channel is answered through it,
unaffected by a configured home channel"). Every existing unit test for the touched files stays green
(`create-ticket.test.ts`, `reply`/`outbox`/`deliver`/`recovery`/`status` suites, `compose.test.ts`, `config.test.ts`).

Verified: `npm run typecheck`, `npm run check:deps`, `npm run check:stale-paths`, `npm run test:unit` (1006 tests, 1003
pass, 3 pre-existing skips). `verification/ticket-periods/sync-check.sh` and `run.sh` both pass: the only covered file
touched is `deliver.ts` (a read before the lock, no new commit or lock step) and `recovery.ts`'s `sweepOutbox`, which
the model does not cover. The full e2e was not run (three other issues share this machine; `e2e-affected.ts` reports
`ALL` for these files, as it did for issue 04's own core/extension-api changes).
