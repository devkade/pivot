# The three judgement seams keep a place and no caller

Status: ready-for-agent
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
