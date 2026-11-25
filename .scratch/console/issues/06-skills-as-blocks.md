# Console: skills as blocks on a card

Status: needs-triage
Type: task

## Why

A skill (`SKILL.md`) shapes how the Executor works, but a person can see or change one only outside the console, and a card does not say which skills a Ticket's Executor read. The owner decided (Discord thread "pivot ui", decision D) that a skill should be a block of its own, edited in the same way as the file block.

## What is asked

- **A skill renders as a block on a card.** A `SKILL.md` shows the same way a file from the Ticket's work dir does in prototype v2's file block (`.scratch/console/prototype/v2/`): read, open, edit, save.
- **Two ways to change a skill, both in that block:**
  - A person edits it directly and saves.
  - An Executor proposes a change, shown as a diff in the block, and a person approves or rejects it. Nothing is written before approval.
- **A card shows which skills its Ticket read, with a version hash for each.** The hash is of the `SKILL.md` content the Executor read, so a later edit reads as a different version on the cards that used the old one.

## Not in scope

- No implementation in this issue, and no change to prototype v2.
- Where skills are stored, who may edit a shared skill, and how an approved change reaches other running Tickets are open; triage decides them.

## Open questions

1. Does an edit apply to Tickets already running, or only to Tickets that start after it?
2. Is the version hash recorded by the Executor when it loads the skill, or computed by the console from the file it shows?
3. Does an approved agent proposal need the same undo window as a review close?
