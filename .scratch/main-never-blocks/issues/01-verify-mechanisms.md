# Verify the detach, arrival and abort mechanisms on Durable

Status: resolved
Type: prototype

## What

Prove with faux-model tests (the setup of `extensions/coding-tools/test/bash.test.ts`: `MemoryStorage`,
`NodeExecutionEnv`, `fauxProvider`) that the pieces issues 02-04 rely on behave as read from the code. Each point
below is an expectation from reading, not yet run.

1. **The process survives the call.** `env.exec()` kills its child only on the abort signal of the context it was
   given (`pi-durable/dist/env/node.js`, `onAbort` → `killProcessTree`). Run it with a context the tool owns
   (`withCancel` from `@earendil-works/chord/context`), return the tool result before the process ends, and show the
   process keeps running and its exit is observed.
   - Risk: an `onOutput` callback that throws kills the process (`failCallback`). After detach, output must go to a
     file or buffer, never to `api.output` of a settled call. Show what `api.output` does after the call settled.
2. **A background task carries the job.** From the tool, `api.createTask(task, input, { ownership: { kind:
   "conversation" }, background: true, abandonOnRestart: true })` with a task the extension registers; the task awaits
   the in-memory job and submits `[job … finished]` through `runtime.conversation(id).submit(...)` with
   `whenBusy: "followUp"`. Show the submission reaches the conversation and starts a run when it is idle.
3. **Arrival is visible to a running tool.** `api.watchDoc(InboxDoc, api.conversationId, ctx)`: show that a
   `followUp` input queued during the call appears as an item (`mode: "followUp"`, `entry.kind` `pivot.trigger` or
   `pivot.report`) while the tool still runs.
4. **Aborting a run keeps the queue.** Abort only the conversation's own non-background tasks with
   `harness.abortTask` (Ultimate's `/abort`), not `Conversation.abort()`. Show (a) queued inputs stay, (b) Ticket
   tasks (background) survive, and (c) whether the queued follow-ups start a run on their own afterwards. Ultimate's
   comment suggests they wait for the next input; if so, the abort must submit a `continue` (or equivalent).
5. **Restart.** With `abandonOnRestart`, reopen the Harness on the same storage: show what the abandoned job task does
   and that the conversation can be told "job j1 was lost at restart".

## Done when

One test file per point (or one file with five cases) passes, and this issue's `## Answer` states for each point:
holds / does not hold, the test name, and what 02-04 must change if it does not hold.

## Answer

All five hold on the current Durable (`pi-durable` 1.5.0) with the changes noted. Evidence:
`.scratch/main-never-blocks/spike/detach.test.ts`, 5/5 passing (`node --test`, Node 26.13, 2026-11-16). The spike's
tool and task stand in for `@pivot/coding-tools`; an entry's Durable `tasks` already reach the registry
(`packages/core/src/runtime.ts:116`, duplicate check in `packages/host/src/agent-entries.ts:59`).

1. **Holds.** `env.exec()` run with a context the tool owns (`withCancel(BACKGROUND_CONTEXT)`) outlives the call:
   test "1+2" returns in under 1.5 s while `sleep 2` runs on. `api.output` after the call settled **throws**
   ("Tool call … has settled", test "api.output after the call settled"), which through `onOutput` would kill the
   process (`failCallback`). 02 must switch output to a buffer/file at detach.
2. **Holds.** A background task (`ownership: conversation, background: true, abandonOnRestart: true`) created from
   the tool awaits the job and submits `[job j1 finished]` with `whenBusy: "followUp"`; it starts a run on an idle
   conversation and the model sees the output (test "1+2"). The task must also end its phase on `runtime.signal`:
   without that, `harness.close()` waited 30 s for the command (first spike run), so a Pivot restart would hang on a
   job.
3. **Holds.** `api.watchDoc(InboxDoc, conversationId)` shows a `followUp` input queued during the call
   (`mode: "followUp"`, its `entry.kind`); the call detached and the second message was answered in about 0.5 s
   instead of 30 s (test "3").
4. **Holds, with a `continue`.** Aborting the root's own non-background tasks (`harness.abortTask` on
   `pi.generation`, as Ultimate's `/abort`) keeps the queue and the background job task. The queued input **does not
   start a run by itself** (2 s wait, nothing); a following `{ type: "continue" }` places it and the model answers it
   (test "4"). So 04 submits `continue` after the abort. If the tool treats the call's abort signal as "detach"
   rather than "kill", the abort takes 6 ms instead of waiting out the command; an aborted call cannot be relied on
   to create the job task, so that path needs its own adopter (or the abort route detaches first, then aborts).
5. **Holds.** With SQLite storage, a job task left running at close is abort-marked in the next Harness; its `abort`
   handler submits `[job j5 lost at restart]` and the model receives it (test "5").
   - New risk: `exec` starts the shell in its own process group (`detached: true` on non-Windows), so after a real
     crash the command may still be running with nobody holding it. 02 should store the pid in the task input so the
     abort handler can kill the group, or say it may still run.
