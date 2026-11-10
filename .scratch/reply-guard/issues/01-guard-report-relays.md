# Guard the report relays too

Status: ready-for-agent
Type: task

The reply guard (`packages/core/src/reply-guard.ts`) covers an addressed person's message from a messenger source. A run that relays a Ticket's Report (`[report ticket ...] state: ...; reply in thread X`) can fail the same way: a flash-class Main model ends it with the result as plain text and the person never sees it. In verify-pivot run `20261110-165043` Main replied itself, so this path is unmeasured, not shown safe.

Extend the guard to report relays whose card says `reply in thread X`, with the same nudge, then send. Keep `idle` and `progress` reports in mind: `idle` needs no answer, and a heartbeat may be skipped.

Done when: a test like RG1/RG2 for a `ready` Report, a `repro.ts` case with a report as the last input, and a verify-pivot new-ticket run where the result reaches the thread.
