# The three judgement seams keep a place and no caller

Status: resolved
Type: task
Blocked by: 01

`extension-api/src/seams.ts`: `IntakeKind` (a synchronous rule, then a model judgement), `CompletionKind` (observes a
stored `Binding`; it answers and ends nothing), `StallKind` (between `detect.ts` and the stop or retry the core already
has). One decider per slot; a second provider is refused at load.

01 left the slots as they are: the core's retry path stays for `StallKind` (answer 2), and no provider exists yet. Whether
the outside Watchdog ever becomes one is open in `.scratch/watchdog/spec.md`.

## Done when

`tsc` passes, nothing in the core calls any of them (a test says so), and `verification/ticket-periods` is untouched and
green.

## Owner decisions recorded during this pass

- Names: `StartJudge` (was `IntakeKind`) and `CompletionJudge` (was `CompletionKind`). File
  `packages/extension-api/src/judges.ts`, not `seams.ts`. `kind` discriminants are `"start"` and `"completion"`.
- The stall slot (`StallKind`) is **not** built here: its input (`detect.ts`) moves to an outside Watchdog; whether the
  Watchdog becomes its provider is an open question in `.scratch/watchdog/spec.md`. `StallSnapshot`/`StallAction` are
  not added.
- Shapes come from `sketch.ts` lines 293-320: `IntakeKind` to `StartJudge` (`admit`/`judge`), `CompletionKind` to
  `CompletionJudge` (`observe`, `Binding`, `CompletionVerdict`). `CompletionVerdict.completed` carries `Evidence`
  (`sketch.ts` ~227); `Evidence` did not exist yet, so it was added to `packages/extension-api/src/executor.ts` along
  with the `TicketPath` brand it points at (nothing else of 07: no `ticketPath()` constructor, `Claim`, or
  `ClaimStore`). `Binding.entry` uses `EntryId`; since unit 02 (entry id) landed in the same pass, `EntryId` already
  existed in `packages/extension-api/src/entry.ts` when this unit started.
- No composer slot and no "second provider refused" check: nothing can provide a judge until capabilities declare
  `provides` (04). Recorded in `judges.ts`'s own closing comment as the reason, so a later reader does not go looking
  for a check that cannot exist yet.
- Exported from the package index (`entryId`/`isEntryId`/`EntryId` from `entry.ts`; `StartJudge`/`CompletionJudge`/
  `Binding`/`CompletionVerdict` from `judges.ts`; `Evidence`/`TicketPath` from `executor.ts`). A test
  (`packages/extension-api/test/judges.test.ts`) asserts both that the types compile to the sketch's shapes and that no
  file under `packages/core/src` names `StartJudge` or `CompletionJudge`. `verification/ticket-periods/sync-check.sh`
  ran clean: the files it covers that this pass also touched (`deliver.ts`, `recovery.ts`, `report.ts`, `runtime.ts`)
  changed only field names (`source.entry`, from unit 02), not control flow.
