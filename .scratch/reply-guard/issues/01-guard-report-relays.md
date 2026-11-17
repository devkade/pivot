# Guard the report relays too

Status: resolved
Type: task

The reply guard (`packages/core/src/reply-guard.ts`) covers an addressed person's message from a messenger source. A run that relays a Ticket's Report (`[report ticket ...] state: ...; reply in thread X`) can fail the same way: a flash-class Main model ends it with the result as plain text and the person never sees it. In verify-pivot run `20261110-165043` Main replied itself, so this path is unmeasured, not shown safe.

Extend the guard to report relays whose card says `reply in thread X`, with the same nudge, then send. Keep `idle` and `progress` reports in mind: `idle` needs no answer, and a heartbeat may be skipped.

Done when: a test like RG1/RG2 for a `ready` Report, a `repro.ts` case with a report as the last input, and a verify-pivot new-ticket run where the result reaches the thread.

## Answer

The guard is not coming back; the rule moved into `main-answer.ts`, which now answers two kinds of input from the run's
final text: an addressed person's message, and a Report relay whose card names a thread (`[report ticket …] state: …;
reply in thread X`). A `progress` or `idle` Report asks for nothing, and a Report whose card says the answer stays in
the conversation is left alone. The reply's idempotency key is the Report's (`main-answer:report:<ticketId>:<seq>`), so
a replay or a Recovery posts once.

Found while verifying this: verify-pivot run `20261112-012254` (HEAD `d2cbf78`) reproduced the failure on a real
Discord Ticket — completed, thread held only the ack, no `pivot.outbox.send` for a result. The record is
`.scratch/bugs/2026-11-12-result-never-reaches-the-thread.md`.

Tests: `packages/core/test/main-answer.test.ts` MA7 (a `ready` Report reaches the Ticket's start Thread),
MA8 (a heartbeat posts nothing, the `ready` after it posts once), MA9 (a Report with no channel keeps its answer in the
conversation). MA8 fails without the change. `npm run check:fast`: 912 tests, 911 pass, 1 skip.
