# Stop a stuck Main from the page, keeping its queue

Status: resolved
Type: task
Blocked by: 01

## What

Today the only way to free a stuck Main is to kill its child process by hand (`spec.md`). Add to the core API and the
host server (`packages/host/src/server/`, admitted as a person's write route):

1. **Cancel one tool call.** `POST /api/abort` with `{ "call": <callId> }`: ends that call with the output so far and
   a notice, as an ordinary result; the run goes on. Ultimate's `CancelAction` does this through a conversation
   document the running call watches (`extensions/coding-tools/server.ts:178-201`).
2. **Abort Main's run.** `POST /api/abort` with `{ "target": "main" }`: abort the root conversation's own
   non-background tasks with `abortTask`, never `Conversation.abort()`, which withdraws queued inputs. Ticket tasks are
   background and must survive. If 01 shows queued follow-ups do not start a run by themselves, submit a `continue`.
3. A button on the page for each, in the Main conversation view.

## Done when

Faux tests: a cancelled call returns and the run continues; an aborted run leaves every queued Trigger and Report in
place and they are answered next; an open Ticket keeps running. A `verify-pivot` journey with a hanging command in Main
freed from the page.

## Answer

Built in d50a56d and a5511b7.

- Core `abortMain()` (`packages/core/src/abort-main.ts`): aborts every live task of the root conversation that is
  neither owned nor background (`harness.abortTask` and `waitForTask`, until none), then submits `continue` when the
  inbox still holds inputs, because a queued follow-up does not start a run by itself (01, point 4). Ticket tasks
  are background and keep running.
- Routes: `POST /api/abort {"target":"main"}`, `GET /api/jobs`, `POST /api/jobs/<id>/kill`, person write routes
  (an Origin is required: a POST without one answered 403 on the lab host).
- Page: a "stop" button in the top bar while Main works, and a Jobs section in the right panel with Kill.
- "Cancel one tool call" is not a separate control: a Main shell command no longer holds Main (02), and a running job
  is killed from the Jobs list.

Evidence: `packages/core/test/jobs.test.ts` JB6 (abortMain keeps the queue and it is answered next), JB7 (killJob);
`packages/host/test/server-http.test.ts` "the job routes read the jobs, kill one and stop Main, each as a person's
write". Lab host, 2026-11-17: `POST /api/jobs/j1/kill` ended the process group and recorded "a person stopped it from
the page"; the Ticket's Executor then reported dropped; `POST /api/abort` on an idle Main answered ok and nothing
changed. The standing dev instance serves `stopMain` and `jobs.js` (checked with curl).

Not shown live: an abort that frees a genuinely stuck Main. Through the person's surface Main could no longer be
stuck: bash detaches, `read` refuses a FIFO, and codemode refuses a promise that can never settle. The page was not
driven in a browser (headless Chrome hung on the page's event stream); its wiring was read, not clicked.
