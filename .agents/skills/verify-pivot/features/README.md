# Pivot verification map

This directory is the maintained source for verifying what a person can do with Pivot in Discord. Read this index, then use the matching feature file as the recipe. Commands assume `S=.agents/skills/verify-pivot/scripts` from the repo root.

| Feature | Recipe |
|---|---|
| Ask for work in the channel, get a thread, Main's start line and the result | [New Ticket](new-ticket.md) |
| Follow up in a Ticket's thread; reopen an ended Ticket | [Follow-up and Resume](follow-up-and-resume.md) |
| Stop a Ticket | [Stop](stop.md) |
| Ask what is going on without starting a Ticket | [Status reply](status-reply.md) |
| Recover after a crash | [Restart and Recovery](restart-recovery.md) |
| Verify prompt layers | [Prompts](prompts.md) |

Not mapped yet: the host web page and its extension settings, Executor questions and answers, retry after a failed Report, attaching a Ticket to another thread by link, several Tickets from one message, Watchdog notices, `read_health`, and a Receipt that ends `failed` after Discord refuses an answer.

## Baseline preconditions

- Export the operator settings in [Verify Pivot](../SKILL.md#isolation-read-before-launching). `PIVOT_VERIFY_CHANNEL` is the channel used in the recipes below.
- `$S/launch.sh` printed `ready`, and `$S/doctor.sh` shows no failures or warnings. Keep the printed path in `RUN` for recipes that inspect local files.
- Start each recipe with empty state unless it says otherwise. Start top-level requests in the configured verification channel, never in production.
- Record the configured models in private evidence. Use `wait-ticket.sh` for long work so a timeout includes the Ticket's stage.

## Driving conventions

- The person speaks only through `$S/say.sh`. Pivot is observed only through `wait-for.sh`, `messages.ts`, `transcript.sh` and `spans.sh`.
- A Ticket's thread id is the id of the person's message that asked for it (`$MID`).
- Inside a Pivot thread, post with `--plain`: every message there is addressed to Pivot. A mention is not needed there, and using one hides a broken thread detection.
- Wait by order (`--after <id>`) and on Pivot's state (`ticket-id.sh`, `wait-ticket.sh`). Pivot posts no fixed text when a Ticket opens; every post is written by a model, so read it yourself instead of matching words. A result longer than Discord's 1,900-character cut is several posts under one Receipt, so the transcript, not one post, is the proof.
- Give Executor work that leaves a file under its working directory. That file is the side-effect proof (`evidence/work/<ticketId>/` after `stop.sh`).

## Proof and skip reporting

- For each feature, keep the driver messages (`actions.jsonl`), transcript, spans, and side-effect proof in private evidence. Report only the feature result and sanitized failure details outside that evidence.
- Report every negative check you made: no `ticket <id> opened:` fallback line, no second thread, no new Ticket where none was expected.
- A wait that times out is a failure. Run `doctor.sh`, save the transcript and spans, then report. Do not retry until it passes and call that a pass.
- If a precondition cannot be met, report the feature as not verified and describe the failing check without IDs, paths, or provider addresses. Do not substitute `packages/e2e` for the live result.
