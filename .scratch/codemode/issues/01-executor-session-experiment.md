# Experiment: codemode in the Executor Session

Status: resolved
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

## Answer

The switch is in: `executors.builtin.codemode.enabled` (default false) adds `createCodemodeExtension` to the Built-in Executor's profile, as its own extension (`codemode`), so an off instance has no `codemode` tool and no extra section. The sandbox is `CodemodeSandbox` (QuickJS in a worker thread) with a 256 MB memory limit; `models.*` globals are off, so a script reaches only the session's own tools. The dependency `@earendil-works/pi-codemode` is declared by `@pivot/core`, the package that uses it.

What is proved (tests, `packages/core/test/builtin-resources.test.ts`):

1. **Shell environment.** A script that calls `tools.bash` gets the ADR 0008 environment: the test sets `PIVOT_TEST_SECRET` in the process, and the script's `printf '%s|%s' "$HOME" "${PIVOT_TEST_SECRET-unset}"` returns `<agentHome>|unset`, the same as a direct `bash` call. No secret reaches it.
2. **Declarations.** With the switch off the model's `codemode` call is refused as "Tool codemode is not available"; with it on the same call runs.
3. **No core change.** The Ticket flow, the Router and the seal are untouched; codemode is one more Durable extension next to the built-in one.

What the kill test found (`packages/e2e/test/codemode/codemode.kill.test.ts`, `npm run test:codemode` in `packages/e2e`, 5/5 repeats):

2. **Crash (acceptance 2).** The script's second of three nested calls kills the host (`kill -9 $PPID`). After Recovery:
   - every outward guarantee holds: one Trigger, one Ticket, one Report, one Main answer, the lane sealed, no pending Receipt;
   - the first two nested calls ran **once each and did not repeat** (the `calls.txt` the script appends to holds exactly `1`, `2`);
   - the script does **not** continue to its third call. Durable restarts the VM from its journal and hands it the earlier results, and the interrupted `bash` comes back as a tool error: `Tool bash was interrupted and may have partially run`, with `bash (ok), bash (error)` listed. The script throws there and the model receives that error as the tool result.
   - So acceptance 2's "the third call runs once" is **wrong for this design**: an interrupted unsafe nested call is reported, not resumed, and the model decides what to do next. The replay policy is Durable's own: the file and shell tools are `unsafe`, the codemode tool is replay-safe (it restarts from its journal), and a nested call reattaches by key and is not rerun unless its own policy says so.

3. **Seal and stop (acceptance 3).** Proved in `packages/core/test/codemode-stop.test.ts`: a stop while a script is in its second nested call stops the Ticket, seals the lane, a second stop answers `already_stopped`, no open Ticket is left, the script's next file is never written, and the model is not called again.

5. **Storage (acceptance 5).** Measured by running the same three calls twice, once through codemode and once as three direct `bash` calls:
   - codemode's own documents: 3 rows, **344 bytes** (run 100, journal 104, store 140);
   - whole database, codemode on after a kill and a recover: 21 documents / 2490 bytes / 19 revisions / 11 639 bytes, against 16 documents / 1916 bytes / 18 revisions / 11 628 bytes for the direct run: **+5 documents, +574 bytes, +1 revision**.
   - The bookkeeping grows with the number of nested calls (one journal entry each), not with their output size; the nested **results** are what grow with output, and codemode's own output limits are 4 MB per script. At 50 Tickets a day the 344 bytes of bookkeeping is about 6 MB a year, so the year-scale risk is large tool outputs held in the nested calls' documents, which is Batty's 6.6 GB lesson exactly. Worth a per-Ticket cap before this ships anywhere.

What is not done, and why this stays open for a person:

4. **A/B (acceptance 4).** Run 2026-11-10 with `packages/e2e/eval/codemode/run.ts --yes`, on two sets: four Tickets of two or three tool calls, and two Tickets where a script should pay (`in/` 12 files to double, `notes/` 30 files to search). Same model (`opencodex/anthropic2/claude-sonnet-5-5`) and turn cap in both arms; Main scripted so only the Executor's tokens are counted. Full report with the mechanism, both tables and the correction: [.re0/iteration/codemode-ab/report.md](../../../.re0/iteration/codemode-ab/report.md).

   | set | arm | verified | turns | prompt | per turn | output |
   |---|---|---|---|---|---|---|
   | short | off | 4/4 | 13 | 32 515 | 2 501 | 1 475 |
   | short | on | 4/4 | 12 | 46 260 | 3 855 | 1 284 |
   | long | off | 2/2 | 8 | 23 574 | 2 947 | 869 |
   | long | on | 2/2 | 8 | 36 728 | 4 591 | 842 |

   **Why the prompt grows** (`run.ts --explain` counts it without a model): turning the switch on adds 4 465 characters, about 1 116 tokens, to every request — 1 636 for the `codemode` tool's own declaration (1 456 of it the description: sandbox rules, globals, `@options`) and 2 829 for the section that re-declares every callable tool **as TypeScript** for scripts (`bash` 269, `read` 310, `write` 140, `edit` 338 chars, plus `report`/`handback`). The schemas travel twice: as JSON because the model calls `codemode`, as TypeScript because a script calls `tools.read(...)`. Every later request in the Ticket also carries the script and its result.

   An earlier run of this table reported only *uncached* input (+266%, 2 108 → 7 717) because the provider's cache absorbed the rest at a 98-99% share; the prompt total above is the honest figure (+42% short, +56% long). Cost is `$0` from this provider, so tokens are the only measure.

   A third set (`--set tools`) forces calls that must be *tool* calls: twelve `edit`s with exact-match semantics and twelve image reads only `read` can attach. Still **5 turns in both arms** — the model issued them in parallel — with **output −33%** (2 697 → 1 800) and prompt +52%. The report has the table.

   **The long set settles the "longer task" question.** No turn saved (8 → 8): the off arm finished `sweep` in 4 turns, not 25, because one `bash` command loops over the twelve files, and `search` in 4 with one `grep -rl`. A shell is already the batch primitive, so a loop over files is not a loop of tool calls.

   **Answer: for the built-in Executor, codemode does not earn a place, and a longer task does not change it.** Its leverage is only over a loop whose iterations must be *tool* calls; with an unrestricted `bash`, that set is empty. Revisit only when plugin-contributed Durable tools (MCP, 2nd milestone) or image work give scripts something the shell cannot batch.

What is not done, and why this stays open for a person:

4. **A/B (acceptance 4).** Run 2026-11-10 with `packages/e2e/eval/codemode/run.ts --yes`: four program-checked Tickets, the same model (`opencodex/anthropic2/claude-sonnet-5-5`) and turn cap in both arms, Main scripted so only the Executor's tokens are counted. Full report: [.re0/iteration/codemode-ab/report.md](../../../.re0/iteration/codemode-ab/report.md), raw rows beside it.

   | arm | verified | turns | input | output | cache-read | cache share | wall | cost |
   |---|---|---|---|---|---|---|---|---|
   | off | 4/4 | 13 | 2 108 | 1 376 | 30 393 | 94% | 29.7 s | $0 |
   | on | 4/4 | 12 | 7 717 | 1 316 | 38 537 | 83% | 23.0 s | $0 |

   Completion did not move (4/4 both). Turns moved 13 → 12: each Ticket is two or three shell calls, so a script saves at most one turn. Input rose 266% because the codemode section and tool declarations ride on every request — the first Ticket of the on arm is 5 814 uncached tokens at a 49% cache share against 131 tokens off, while the next three sit at 94-95% cache share. Output fell 4%. Wall time and cost are not trustworthy at four Tickets, and the provider reports $0 cost for every call.

   **Answer: for Tickets of this shape, codemode does not earn a place.** It changes no completion, saves about one turn in thirteen, and adds a prompt section that only a warm cache makes cheap. The switch stays off by default and no ADR is written, because the answer is negative. A shape this A/B did not test — one Ticket making tens of tool calls, where a script saves most of the round trips — is the only place left where it could pay; the same harness takes it with a different fixture.
