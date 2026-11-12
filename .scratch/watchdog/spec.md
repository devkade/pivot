# The Watchdog: an agent session outside Pivot

Status: ready-for-agent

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

- The Watchdog is a **Sidecar** (GLOSSARY): an extension package like any other (settings entry, check-config,
  `enabled`), run as the supervisor's second child beside Pivot's process, not inside it, with its own Durable store
  (`bot/state/watchdog.sqlite`) for its conversation and earlier judgments. One LaunchAgent, one deploy, one log and the
  same live reload as Pivot; launchd's keep-alive covers the supervisor itself. Decided 2026-11-12 (W0, option b over a
  separate scheduled LaunchAgent and over a session inside Pivot, which is the original misbuild).
- Names (N1, N2): "Sidecar" says where it runs, "Watchdog" what it does. The new package takes `@pivot/watchdog`
  (`extensions/watchdog/`); the in-process extension it replaces is renamed `@pivot/health-notices` first (entry id
  `health-notices`, moved by `migrate --settings-only`) and deleted by structure 14.
- Two layers: the supervisor starts and restarts mechanically (B12, no judgment); the Watchdog watches and judges. Its
  fixed rules (`extensions/watchdog/src/detect.ts`: stalled Ticket, connection down, Receipt pending) move in and run
  every tick first; the model is called only when a rule fires. A keep-alive LaunchAgent restarts the Watchdog itself.
- Whatever the Watchdog does to Pivot it does through the HTTP server, like any client (structure 01, answer 1). It
  never opens Pivot's database (B3').

## Decided in the grilling (2026-11-12)

- W1, Tickets: it tells Main, Main decides (B below). A notice is a Trigger through the server from a new source,
  `watchdog`; Main answers in the same Thread. `StallJudge` stays unbuilt.
- W4, issues: `.scratch/bugs/NN-<slug>.md`, `Status: needs-triage`, never committed, one line to the person; a cause
  already filed gets appended to, not filed twice.
- W5, where the person talks to it: one Watchdog thread in the production Discord channel; it posts through
  agent-messenger itself, so it still speaks while Pivot is down. Its signals to Pivot come in as source `watchdog` over
  loopback.
- W6, the overlap: once the Watchdog has finished its first clean tick it says so, and the in-process extension is
  deleted when the person approves structure 14, not by itself.

- W2, recovery: L0 diagnose and tell the person, always. L1, Pivot up but sick: reload the extensions, then ask the
  supervisor to restart Pivot; no approval, nothing changes code, settings or data. L2, the supervisor gave up: propose
  a rollback to the previous deploy tag and run `deploy.sh` only after the person says yes in the thread (the database
  backup drops activity since the deploy). L2', exit 78: name the key; if the error names `migrate`, propose it and run
  it only on a yes. Never edit code or settings. A deliberate stop (pause marker, `enabled: false`) is left alone.
- W3, reads: supervisor events over IPC; Pivot's state through the server's reads; `telemetry.sqlite` read-only
  directly (it must be readable while Pivot is down; B3' covers `pivot.sqlite` only); the tails of `pivot.out.log` and
  `pivot.err.log`; processes, free space on the home's volume, model providers' `/models`; `git` read-only (current
  commit, last deploy tag, clean tree). Never `pivot.sqlite`, never Discord beyond its own thread.
- W7, cadence: the tick and the thresholds are settings (`tickSeconds`, `stalledAfterMinutes`, ...), read through the
  injected clock; AGENTS.md's tunable rule now names this exception.

## Questions as they were first asked

1. **Does it act on Tickets?** (decided: B) Ticket decisions are Main's today (create, `deliver`, `stop`), and follow-ups go through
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
