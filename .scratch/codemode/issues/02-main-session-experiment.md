# Experiment: codemode in the Main Session

Status: resolved
Type: prototype
Blocked by: 01

## Question

Can Main use codemode without breaking ADR 0001 and ADR 0002, and does it help? This is the harder half: Main has no work tools, so a script in Main can only compose the core's own tools (`create_ticket`, `deliver`, `reply`, `stop`, read tools).

## Why this is separate and blocked

Main's context and instructions are the part the experiments measured byte for byte (ADR 0013 keeps the core layer unreplaceable). Adding a tool changes the tool declarations and therefore the prompt. Issue 01 says first whether the idea pays off at all in the place with real tools.

## Risks to test, not assume

- **A second write path.** A script that calls `reply` twice, or `create_ticket` in a loop, must still hit Receipts and the deterministic Ticket ID (ADR 0004). A test calls the same tool twice from one script after a kill and sees one Receipt and one Ticket.
- **Main does the work.** If a script lets Main compute or fetch things that an Executor should, ADR 0001 is bent. Define which tools a Main script may call; the likely answer is the read tools plus the existing writes, and nothing that touches files or shell.
- **Prompt cache.** The tool list must be fixed from Main's first request so existing conversations keep their cached prefix. Report cache-read share before and after.
- **Non-blocking turns.** Main turns are submitted with `whenBusy: "followUp"`. A long script holds the turn; measure the time a new Trigger waits behind it.

## Acceptance

1. A table: which of the above held, which did not, each with the command or test that showed it.
2. A/B on Main turns and tokens for a fixed set of Triggers, with the same explanation rule as issue 01.
3. A recommendation: Main gets codemode, Main does not, or Main gets it for named read-only tools only. If the answer is "does not", record why in a short ADR so the question is not reopened without new evidence.

## Answer

Built and measured. `main.codemode.enabled` (default off) installs the Executor's codemode extension for the Main Session: the sandbox, the memory limit and the tool set are the same, so a script can only compose Main's own tools. Two tests in `packages/core/test/codemode-main.test.ts`: off, Main's `codemode` call is refused as "not available"; on, a script's `tools.list_tickets({})` runs and its result reaches the model.

The A/B (`packages/e2e/eval/codemode/run-main.ts`, raw rows in `.re0/iteration/codemode-ab/codemode-main-ab.json`): six finished Tickets built **without Main**, so the question is not answerable from its history, asking for a field only the Ticket record holds.

| arm | complete | turns | prompt | tools |
|---|---|---|---|---|
| off | yes | 2 | 13 771 | `read_ticket` × 6, all in one turn |
| on | yes | 3 | 28 482 | `codemode`, `reply` |

**Main does not get codemode.** The off arm issued six `read_ticket` calls in a single assistant turn: the model already batches independent calls, so a loop of reads is one turn, not six, and codemode has no turns to collapse. Its section also re-declares all eight Main tools, doubling the prompt. [ADR 0015](../../../docs/adr/0015-codemode-stays-off-in-main-and-the-executor.md) records the answer, which the issue asked for in the "does not" case.

The four risks, as asked:

- **A second write path: not driven.** No test calls `reply` twice from one script after a kill. What is known: a script's calls go through the same tool execution API, so the Receipt rules and the deterministic Ticket id are unchanged by construction (ADR 0002/0004), and a replayed call reattaches by key. This stays a gap; the recommendation makes it moot, because Main gets no codemode.
- **Main does the work: it would have, and that is the second reason not to ship it.** A script in Main can only call Main's own tools, so it cannot fetch or compute anything an Executor should; but it does let Main compose work in one turn, which pushes toward Main doing more than routing (ADR 0001). Not measured, not shipped.
- **Prompt cache: measured.** The tool list stays fixed from the first request in both arms (cache read 10 733 off, 25 543 on), so the cache works; the section simply doubles the prompt it serves.
- **Non-blocking turns: not measured.** A long script holds Main's turn; followers queue with `whenBusy: "followUp"`. With no codemode shipped, there is nothing to queue behind.
