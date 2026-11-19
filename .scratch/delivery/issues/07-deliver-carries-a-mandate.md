# A delivery that resumes a Ticket carries the work, not only the person's words

Status: needs-triage
Type: task

**From:** RC-01 ([rc-01-bare-follow-up.md](../rc-01-bare-follow-up.md)) and Kade's "don't patch it, think about the
structure" on 2026-11-16. The design is [mandate-design.md](../mandate-design.md); this issue is its first slice.

## Problem

`create_ticket` carries a brief, a statement of work Main must make self-contained. `deliver` carries only the message
the person typed (`DeliverInput`, `packages/core/src/api.ts:114`), and a resume renders it with "Continue it with what
the person wrote" (`packages/core/prompts/cards.md:26`). An open Ticket is inside its work and can read a short message
against its own transcript. A resumed Ticket cannot: its turn had ended, so it rebuilds the mandate from its own brief.

In RC-01 Kade wrote "한번 둘다 진행해봅시다". Main routed it to the right Ticket, a completed design Ticket whose brief
said "analysis only". Main knew "both" meant two reviews of the CLI proposal; the Executor got the bare sentence, read
"both" as the two tracks its brief named, and cut `release/0.1.0`. Main sent the review request 4 s later in a second
`deliver`, after the branch existed. The information was in Main's hands and never in the payload, so prompt wording
cannot close it.

Still true on `main` as of this issue: `cards.md:26` keeps the sentence, `main.md:3` asks for a self-contained text only
from a `create_ticket` brief, and `DeliverInput` has no field for the work or the referent.

## Target

The design's D1 and D2 (section 1 and 2 of `mandate-design.md`):

- `DeliverInput` and the `deliver` tool gain `instruction?` (the work, complete enough to act on alone) and
  `pointsAt?` (a Trigger the message refers back to; the core renders its text into the payload).
- A delivery that **resumes** an ended Ticket must carry one of them, or `invalid_input` names both. A delivery into an
  open Ticket may carry neither, and its payload stays byte for byte unchanged (a test says so).
- The resume payload renders the person's words and the mandate as two labelled parts.
- `TriggerDoc.delivered[]` records `pointsAt`, so a wrong mandate is visible in state.
- The tool description changes with its hash pin in the same commit.

Later slices, not this issue: the clarify gate (D3), a guard at the `bash` boundary (D4), the handler counter (D5),
the bench scene runner (D6). The open decisions with their defaults are in section 9 of the design.

## Acceptance

1. Replaying RC-01's shape in a core test (a completed Ticket, a bare follow-up, a resume without `instruction` or
   `pointsAt`) is refused with `invalid_input`.
2. The same resume with `pointsAt` set to the earlier request renders that request's text into the Executor's payload.
3. A delivery into an open Ticket without either field produces the same payload as today.
4. A `verify-pivot` journey resumes a completed Ticket through Discord and shows the labelled payload.

## Comments
