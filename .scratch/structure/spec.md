# The whole structure: a small core, surfaces, executors, and reserved judgment seams

Status: needs-triage

The owner described the structure he wants over several rounds on 2026-11-11 and 2026-11-12, in Korean. This file is the
one input for the design pass (`architect`) that follows. It separates what the owner decided from what was only proposed
to him, because the design pass must not treat a proposal as settled.

## Why

Pivot's parts grew one at a time: a Discord messenger, a socket for a headless client, a console process on that socket,
a built-in Executor inside the core. The owner wants one shape instead: a core that holds only what must not change, and
everything else attached through a few contracts, so that a web UI, a messenger, a desktop app, GitHub or Linear, and
either kind of Executor all connect the same way. The purpose behind it is the one the super-agent research names: a
person should not have to move between sessions, should be answered where they asked, and should hear from Pivot only
when there is something to say (`.re0/research/agent-systems/deepseek-super-agent/synthesis.md`, `cases.md`).

## The line between core and extension

Proposed, and the organising rule of this file: **the core is what holds whatever a model chooses; an extension is what
depends on a model, a prompt or an outside checker being right.**

The super-agent analysis found that code and model checking guaranteed custody, ownership, order and duplication of
messages in every interleaving, while every judgement (is this new work, which Ticket, is it done) lived in prompts and
was measured by nobody (`synthesis.md` sections 2 and 8). Pivot's own model (`verification/ticket-periods`) covers the
same half. So:

| | Holds | Changes |
|---|---|---|
| Core | documents, the Ticket period (create, assign, report, deliver, stop, retry, recovery), `receive`, Receipt and Outbox, the seal a stop leaves | rarely; a change here re-runs the model |
| Extension | surfaces, executors, routing policy, intake judgement, completion checking, stall handling, tool bundles, prompt sections | often |

## The shape

```
host        supervisor (owns the port) + server (HTTP API, web UI)        sketch: .scratch/one-server/
core        state, Ticket period, receive, Outbox, stop's seal            verified, small
contracts   surface (trigger + channel + read) / executor / judgement seams
extensions  surfaces    Discord, Slack, web UI, desktop app, GitHub, Linear
            executors   built-in (a pi-durable conversation)  |  multiplexer (herdr, rex, tmux running claude, codex, pi)
            judgement   intake filter, completion binding, stall to decision, Main's tools, subagents
```

A surface is one adapter that fills any of inbound, outbound and read. How it reaches the core (in-process gateway, the
host's HTTP server, a local socket, a webhook) is a separate axis; today both are folded into `kind: "messenger"`.

## Decided by the owner

| # | Decision | Where it stands |
|---|---|---|
| 1 | The core is minimal and close to unchanging; functions leave it for extensions | this file's rule is a proposal for what "minimal" means |
| 2 | One server: the supervisor owns the public port, the host serves the HTTP API and the page | sketched, `.scratch/one-server/` (`needs-triage`) |
| 3 | The person is the user and the door is the server; "operator" retires as a name | in the sketch's step 5 |
| 4 | Fan-out is gone; typing straight into a Ticket's Executor (`receive`'s `deliverTo`) stays | done, `e7d78c7` |
| 5 | Extensions attach as triggers, not as messengers: many kinds of input can be subscribed to (agent-messenger sources, GitHub, Linear) | not started |
| 6 | Surfaces are many and equal: a web UI, messengers, a desktop app | not started |
| 7 | Internal agent functions are split into extensions, one per function | not started |
| 8 | Both Executor structures stay open in the design: built-in only, or a terminal multiplexer running outside coding agents | not started |
| 9b | A swap overlaps the way Ultimate's does: prepare the next generation before releasing the old one (P9); applying a change stays the watcher's job (P10) | decided 2026-11-12 |
| 9 | The three judgement seams below get a place in the contracts now and no implementation | this file |
| 10 | **The whole structure is approved** (2026-11-12): capabilities per entry, a Thread's answerer apart from its
  source, one server with the push slot, one executor contract | `.scratch/structure/{spec,rationale,sketch}` |
| 11 | **One tool, one package**, with period tools staying in the core's reserved bundles; a non-tool capability (a hook,
  a prompt section, a subagent) is one entry per package; a package name maps to its tool name | `.scratch/structure/issues/13` |

## Reserved seams (a place in the contract, nothing built)

Each is a judgement, so by the rule above it is an extension's work; the contract only has to leave it somewhere to attach.

| Seam | What it would do | Evidence it is needed |
|---|---|---|
| Intake filter | Between `receive` and the Main Session: a deterministic rule, then a model's judgement, deciding whether an unaddressed message starts work; with it, a Ticket that starts without an acknowledgement and speaks only when it has a result | `cases.md` 1.2, 1.3, gaps G6 and G7; roadmap 2nd milestone (Eval, Gate, observe mode) |
| Completion binding | A surface ties a Ticket to an outside object (a pull request, a Linear issue) whose state ends the Ticket: the glossary's Followed Thread | `cases.md` 1.1, gap G9; `limits-pivot.md` P1; `synthesis.md` 10.2 says to cut this hole in the surface contract, not in the core |
| Stall to decision | A detected stall can lead to a stop or a retry, not only to a notice | `limits-pivot.md` P5 and P6; `synthesis.md` 4.1: without a detector two liveness properties fail together |

## Proposed, not yet confirmed by the owner

| # | Proposal | Measured basis |
|---|---|---|
| P1 | Keep `@pivot/core` as one package and shrink its surface (option B), rather than dissolving it into always-on extensions as Ultimate does (option C) | core is 49 files; C re-homes all of it and its 378 test cases for uniform packaging only |
| P2 | One extension kind for a surface, `trigger`, with `channel` (send, open a thread, home thread) as an optional capability; `SourceExtension` already has the inbound half | `MessengerExtension` is named in 24 places, `rt.messenger(` in 9, the optional thread capabilities in 12 |
| P3 | Key extensions, Threads and thread keys by settings entry, not by package name, so one package can run two connections | the extension table is keyed by `extension.name`; a Discord thread key is `discord:<id>` with no instance; `ThreadDoc.extension` stores the package name |
| P4 | An open slot in the server's request surface for a surface that is pushed to (`/hooks/<entryId>`), where the extension verifies the sender's signature | the sketch's `Request` is a closed union and admission knows only loopback and tailnet |
| P5 | Allow Tailscale Funnel for that slot | `tailnet.ts` classifies a Funnel mapping as foreign and refuses it |
| P6 | The multiplexer Executor is one extension and touches no core code: one pane per Ticket named from the Ticket id, re-attached after a restart, input injected only when the pane is idle, completion read from a claim file that must carry evidence, a count limit on live sessions | an Executor without `agentProfile` gets only `context.core.report`; the Dori precedent in `.re0/research/dori.md` |
| P7 | Four properties hold for either Executor and so belong in the executor contract: a progress signal (a stall is not "time since the last Report"), evidence with a minimum form, a count limit per Executor, one work directory per Ticket | `limits-pivot.md` P2 and P5; verify-pivot run `20261112-012254` found an Executor writing outside its Ticket directory |
| P8 | A subagent lives inside an Executor, as the glossary defines it | `.scratch/builtin-executor/issues/05-decide-subagents.md` is open |
| P9 | A generation swap overlaps like Ultimate's: the next child loads its config, composes the extensions and binds its port (not the database), reports `prepared`, and only after the old child answers `released` does the next one open the database and become `ready`. While the old child exits the supervisor holds connections | storage is opened lazily inside `core.open` (`assemble.ts:136`), so preparing touches no database and the single-writer rule holds; a compose or bind failure is then caught while the old generation still serves, which today's gate cannot do |
| P11 | An entry may be switched off without being deleted: `extensions.<entryId>.enabled: false` composes nothing
  for it, and the off state keeps today's behaviour byte for byte, with a test per capability. Turning it back on is
  the same line, so a feature is managed by a flag rather than by editing an entry out of the file | the owner asked
  for on/off management; deleting an entry loses its settings, and an absent capability is already the contract's
  off state |
| P10 | Watching the checkout stays the only trigger for applying a change. A manual restart, if one is wanted, is a person's (`POST /api/restart` sets a flag the supervisor reads), never an agent tool | Pivot's watcher applies extension and core changes both, behind a gate, so it is a superset of Ultimate's `restart` tool; adding the tool would give one task two ways |

## Open

- The read surface (`tickets.list`, `chat.follow`, `health.read`) is neither inbound nor outbound. Under decision 2 it is
  core plumbing served by the server; whether a desktop app or a second web UI reads through that same server or through
  a contract of its own is not answered.
- Whether `retry_ticket` stays (`.scratch/slim-core/review.md`).
- The four open questions of `.scratch/one-server/rationale.md`.
- Follow-ups a person sends to a Ticket's thread still go through the Main Session. The super-agent prototype sends them
  straight to the worker, at the cost of an ownership protocol whose eight guards each carry a promise
  (`synthesis.md` 10.1). Nothing here reopens that.

## What exists today

Done on `refactor/slim-core-tools`: fan-out removed with `deliverTo` kept (`e7d78c7`), the console's work merged, a
Ticket's result posted in its thread whoever ends the run (`e7a7c59`; a real Discord journey on that commit has not run).
Everything else in this file is on paper.

## Next

One design pass over decisions 2, 5, 6, 7 and 8 together, with proposals P1 to P8 as its starting position and the
reserved seams as constraints on the contracts. The surface contract and the server's request surface must be drawn in
the same pass: adding the push slot (P4) after the server is built reopens it.
