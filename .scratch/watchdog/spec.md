# The Watchdog: an agent session outside Pivot

Status: needs-triage

The owner decided the boundary on 2026-11-12 (`.scratch/structure/issues/01-decide-the-open-questions.md`, answers 5 to
8). This file holds that boundary and the questions still open; it is the input for a grilling pass, not a design.

## Why

The Watchdog the owner meant is the one in the research
(`.re0/research/agent-systems/deepseek-super-agent/structure-analysis.md:115`): an independent session outside the main
system, driven by a schedule, that handles infrastructure faults, judges with a model whether work is really progressing
or drifting, and can be asked in natural language why something failed. Without a stall detector `NoSilentStall` and
`AllAccounted` break together (`synthesis.md` 171).

What was built instead (`d3c3df0`, following `.re0/research/pi-plugin-structure.md:55`, "attachable without a core
change"):

| Meant | Built |
|---|---|
| outside Pivot | inside Pivot's process; dies with it |
| a model judges progress and drift | fixed thresholds (30 min, 2 min, 15 min) |
| resources, telemetry, behaviour | Health and open Tickets only |
| recovery, issues | a notice to the home thread |
| a session one can talk to | no session |

The ease of attaching chose what was attached. The in-process extension is deleted once this session sends its notices
(structure ticket 14).

## Decided

- The Watchdog is a separate agent session under its own LaunchAgent, outside Pivot's process.
- Two layers: the supervisor restarts mechanically (B12, no judgment); the Watchdog watches and judges, outside. Its
  fixed rules (`extensions/watchdog/src/detect.ts`: stalled Ticket, connection down, Receipt pending) move in and run
  every tick first; the model is called only when a rule fires. A keep-alive LaunchAgent restarts the Watchdog itself.
- Whatever the Watchdog does to Pivot it does through the HTTP server, like any client (structure 01, answer 1). It
  never opens Pivot's database (B3').

## Open

1. **Does it act on Tickets?** Ticket decisions are Main's today (create, `deliver`, `stop`), and follow-ups go through
   Main on purpose (structure `spec.md`, "Open").

   | | (A) Watchdog stops or retries directly | (B) Watchdog tells Main; Main decides | (C) (B), and (A) only when Main does not answer |
   |---|---|---|---|
   | deciders per Ticket | two; they can race, a Ticket ends without Main knowing | one | one, two in an emergency |
   | the person sees | "who stopped this?" | Main explains in the same Thread | no explanation in an emergency |
   | Main dead or stuck | works | does not | works |
   | new parts | `stop`/`retry` request kinds, a write identity | none: a Trigger through `receive`, the old extension's path | both, plus a definition of "not answering" |

   Leaning (B): infrastructure is the Watchdog's to fix directly, Tickets go through Main. A stuck Main is a Pivot fault,
   which infrastructure recovery covers.
2. **Recovery authority** once the supervisor gives up (three boots that never opened, exit 78): leaning toward running
   `deploy.sh`'s tested rollback and a diagnosis, nothing that edits code or settings.
3. **What it reads**: the server's reads, telemetry spans, `npm run status`, system resources.
4. **Filing issues**: leaning toward `.scratch/bugs/NN-<slug>.md` with `Status: needs-triage`, uncommitted, plus one line
   to the person.
5. **Where the person talks to it**, and what identity it has at the server's door.
6. **The overlap at first start**: while the in-process extension still sends notices and the Watchdog starts sending
   its own, one stall can be told twice. Who stands down, and when (structure ticket 14 waits on this session).
