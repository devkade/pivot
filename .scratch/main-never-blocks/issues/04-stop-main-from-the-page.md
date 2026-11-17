# Stop a stuck Main from the page, keeping its queue

Status: needs-triage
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
