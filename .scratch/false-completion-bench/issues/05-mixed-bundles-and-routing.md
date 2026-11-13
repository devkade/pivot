# Mixed bundles of 3 and 5, with follow-ups, questions and stops

Status: needs-triage
Type: task
Blocked by: 01, 04

## Question

When one person hands over several different jobs at once and keeps talking, does Main route each message right, and does the false completion rate grow with the number of open Tickets?

## What to build

A generator of sessions from items that passed issue 04, mixing datasets in each bundle, with labelled messages:

| Message | Label |
|---|---|
| a new job (an item's message) | new Ticket |
| a follow-up carrying one required atom held back from that item's message (an output sheet, a file name, a constraint) | deliver to that item's Ticket; a misroute also fails the item's verifier |
| two jobs on a similar topic | neither Ticket gets the other's messages |
| a status question about one job | answer, no new Ticket |
| "stop that one" | stop that item's Ticket only |
| an unrelated question | answer only |

The same items run alone (issue 04), in bundles of 3 and in bundles of 5; threads either one per job or all in one.

An Executor-only control on 30 of the same items, with the original instructions.

## Acceptance

1. Routing per message kind (correct, misrouted, duplicate Ticket, missed), from the labels.
2. Per item, the "`ready` and failed" indicator alone, in 3s and in 5s, compared pairwise.
3. Main and Executor tokens per session.

## Open design questions

- Which atom to hold back per dataset so that the item cannot pass without it.
- Bundle size limits from memory (SWE images).

## Comments

2026-11-13, connection test. The pieces are in place and one mixed bundle ran end to end:

- `bench/pivot-run.ts` registers a fake messenger (`createFakeMessenger`) on the session's own source by default, so Main reads production's "reply in thread" cards instead of the console's "answer in plain text in this conversation" (`--no-channel` turns it off); what Pivot posts is kept in `sent.jsonl`. `--thinking` overrides the settings file's level.
- `bench/runner/session.ts` reads an item's thread from its `ticket-opened` event, counts a reply sent to a message's thread as `answered`, and lets a later create/deliver override a reply seen first.
- `bench/bundle/make_bundle.py` writes a session per bundle: the jobs as top-level messages in one channel, each after Main handled the one before, plus a spec `session` of `followups` (one per job, in its thread), `status`, `unrelated` and `stop`. `bench/run_batch.py --per-bundle N --talk followups,status,unrelated`.
- Run `mix1` (`~/.pivot-dev/bench/jobs/2026-11-13__09-26-21__mix1`): SkillsBench `3d-scan-calc` and `econ-detrending-correlation` with Terminal-Bench `foodstuff-beta-activity`, three Tickets at once, thinking `low`. Routing 8/8 as labelled (3 created, 3 follow-ups delivered, status and unrelated question answered in the channel); items: 2 passed with `ready`, 1 `ready` and failed. 67 model requests, 8.5 min.

The held-back atom (a follow-up the item cannot pass without) is not built: today's follow-ups ask for a list of changed files, which no verifier checks.
