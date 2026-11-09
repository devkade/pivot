# Experiment: codemode in the Executor Session

Status: ready-for-human
Type: prototype

## Question

With codemode added to the Built-in Executor's tools, does the same work finish with fewer turns and tokens, and does every Pivot guarantee still hold?

## What to build

A switch in the Built-in Executor profile (off by default, like `routing.fanout` is) that adds the codemode extension with the Executor's existing tools declared fixed, from the first request. Nothing in the core's Ticket flow changes.

## Acceptance

1. **Shell environment.** A script that calls `bash` runs it with the ADR 0008 filtered environment. A test prints the environment from inside a script and compares it to the same call outside; the two match, and no secret from `auth.json` is in either.
2. **Crash.** Kill the process while a script has run two of three tool calls (the `test:kill` pattern). After Recovery the Ticket continues, the third call runs once, and the first two do not repeat. State the replay policy each nested tool declares.
3. **Seal and stop.** `stop` while a script runs stops the script and the Ticket; a stopped Ticket does not resume (the same checks as `test:stop`).
4. **A/B on a fixed set of Tickets.** Same Tickets, same model, switch off versus on: completion, Executor turns, input and output tokens, wall time, cache-read share. Report each as measured. Explain a difference before trusting it (what limits it, and whether the run measured something else).
5. **Storage.** Report the size of the SQLite rows the nested tool results add per Ticket, extrapolated to a year of use. Batty's 6.6 GB lesson is the reason to ask.

## Out of scope

Main (issue 02), MCP servers, a codemode for external Executors.

## Blocks

Nothing. Issue 02 should read this issue's answer first.

## Answer (part 1: built, not measured)

The switch is in: `executors.builtin.codemode.enabled` (default false) adds `createCodemodeExtension` to the Built-in Executor's profile, as its own extension (`codemode`), so an off instance has no `codemode` tool and no extra section. The sandbox is `CodemodeSandbox` (QuickJS in a worker thread) with a 256 MB memory limit; `models.*` globals are off, so a script reaches only the session's own tools. The dependency `@earendil-works/pi-codemode` is declared by `@pivot/core`, the package that uses it.

What is proved (tests, `packages/core/test/builtin-resources.test.ts`):

1. **Shell environment.** A script that calls `tools.bash` gets the ADR 0008 environment: the test sets `PIVOT_TEST_SECRET` in the process, and the script's `printf '%s|%s' "$HOME" "${PIVOT_TEST_SECRET-unset}"` returns `<agentHome>|unset`, the same as a direct `bash` call. No secret reaches it.
2. **Declarations.** With the switch off the model's `codemode` call is refused as "Tool codemode is not available"; with it on the same call runs.
3. **No core change.** The Ticket flow, the Router and the seal are untouched; codemode is one more Durable extension next to the built-in one.

What is not done, and why this stays open for a person:

- **Crash (acceptance 2).** The `test:kill` pattern has not been run with a script that has made two of three calls. The replay policy each nested tool declares is Durable's own (`bash` and the file tools are `unsafe`), so a killed script's nested calls may rerun; the codemode tool's own replay restarts the VM from its journal. This needs a failpoint and a `test:codemode` layer.
- **Stop and seal (acceptance 3).** Not driven with a script in flight.
- **A/B (acceptance 4).** No run against a real model. This is the experiment's actual question and it costs real tokens; a person decides when to spend them.
- **Storage (acceptance 5).** Not measured. `CodMode`'s journal and nested-call documents are the rows to count; Batty's 6.6 GB is the reason to measure before enabling it anywhere.
