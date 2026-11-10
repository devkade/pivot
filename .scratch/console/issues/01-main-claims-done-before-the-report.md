# Main claims a Ticket is done before the Executor reports

Status: needs-triage
Type: task

## What happened

Seen through the console in `~/.pivot-dev/verify/20261110-152448/evidence` (models: `opencodex/tokenmaxxing/deepseek-v4.1-flash-1m` for Main and the Executor). After `create_ticket` for "Write hello.txt and list files", Main:

- called `write`, a tool it does not have ("Tool write is not available"), and later `clint_clint_9c9b962f0f05`;
- called `retry_ticket` with `{"limit":"10"}` (validation error);
- then called `reply` at 06:25:38 with "Done. Wrote hello.txt ...", before the Executor's `ready` Report (06:25:52, relayed to Main 06:26:59).

The result was true by luck: the Executor did write the file. Completion is the Executor's job; Main posted a claim it could not know. A second "Done" followed the real Report (06:27:17), so the thread got two results.

## Question

Is this the model (a flash model on Main) or the instructions? Re-run the same request with another Main model and compare; if the flash model alone does it, the fix may be a config default, not text.
