# Try codemode in Pivot

Status: resolved

## Why

Pivot calls its tools one model turn at a time. pi's codemode lets a model write a short JavaScript program that calls several tools inside a sandbox, and only what the program returns comes back to the model. Pots (`pi-durable-bot`) gives it to the main agent and every child; Batty has it for all agents and uses it as the only door to MCP tools. Neither measured what it does to completion, tokens or crash safety, so Pivot would be the first to know the number.

Pivot uses codemode nowhere today. `pi-codemode` 1.5.0 is only in `node_modules` as a transitive dependency of `pi-durable`; no Pivot source mentions it (read, not run).

## Goal

Find out, by experiment, whether codemode earns a place in Main, in the Executor Session, in both, or in neither. The deliverable is a measured answer and, if positive, an ADR. This is not a commitment to ship it.

## Non-goals

- MCP support as a product feature. MCP is the 2nd-milestone Executor story; codemode is only one way to reach it.
- Changing any invariant of ADR 0001, 0002, 0008 or 0011. An experiment that needs to bend one stops and says so.

## What the reference implementations show (read in earlier sessions, not run)

| | Pots | Batty |
|---|---|---|
| Where | main agent and every child, also with no MCP server | all agents; MCP tools are discovered and called through it |
| Sandbox | QuickJS, 256 MB limit (Pots `agent/codemode.ts`) | QuickJS |
| Tool declarations | fixed from the first request, so the provider's prompt cache keeps serving; a section of the prompt lists MCP servers | not read |
| Crash handling | nested tool calls go through `api.executeTool()` with the target's replay policy; `screen` stays `replay: "unsafe"` | caller-only safe/unsafe adapters; native nested results live in documents until settlement; terminal records keep small receipts; legacy journal consumed before native calls |
| Cost found later | not reported | codemode tool results held about 6.6 GB of redundant records in a 7.7 GiB database; a separate cleanup script with a before-image backup was needed (`docs/codemode-receipts.md`) |

## Constraints Pivot adds

- ADR 0008: the Executor shell runs with `inheritEnv=false` and a filtered environment. A nested `bash` inside a script must get the same environment, not the host's.
- ADR 0001/0002: Main never works and never judges completion; every input goes through the Router. Main's tools are the core's tools; a script that calls them must not create a second path.
- Recovery: `npm run test:kill` layers kill the process at many points. A script killed mid-run must continue once, not repeat a send or a Ticket.
- Plugin boundary (`check:deps`): the dependency on `@earendil-works/pi-codemode` belongs to the package that uses it, declared there, not left to a transitive install.

## How to attach (read, not run)

`@earendil-works/pi-durable/codemode` exports `createCodemodeExtension({ sandbox })`. Pots' `src/agent/codemode.ts` is the reference for the sandbox options. Pivot's core already adds its tools to the Harness as a Durable extension, so codemode is one more extension next to them.

## Issues

- 01 Executor Session experiment
- 02 Main Session experiment

## Result

Measured, not assumed. The Executor Session experiment's answer is **negative** and the switch stays off by default ([.re0/iteration/codemode-ab/report.md](../../.re0/iteration/codemode-ab/report.md), issue 01). The Main Session experiment (issue 02) was never needed to decide this one and stays open; anyone starting it should read issue 01's answer first, because the prompt cost measured there applies to Main too.
