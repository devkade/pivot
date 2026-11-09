# Experiment: codemode in the Executor Session

Status: needs-triage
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
