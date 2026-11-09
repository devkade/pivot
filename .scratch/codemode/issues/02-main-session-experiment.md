# Experiment: codemode in the Main Session

Status: needs-triage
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
