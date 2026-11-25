# Who changes a skill: a person, an agent, or both

Status: needs-triage
Type: grilling

## Why

Skills shape how every Ticket is worked. Soulstream lets agents write rule and mistake cards through skills (`general-create-rule`, `mistake-record`, `retrospective`). The operator said both a person and an agent should be able to change skills; how an agent's change reaches the set is open.

## Options (not decided)

- **Person only.** A person edits a skill file (or, later, the console block in `.scratch/console/issues/06`).
- **Agent proposes, person approves.** An Executor or Main proposes a new skill or a change as a diff; it reaches the person as a question; nothing is written before approval.
- **Agent applies.** An agent writes the change directly, possibly only to the person layer (`05`), possibly behind a setting that is off by default.

## Open questions

1. Is "both" the first two options, or all three?
2. Does an approved change apply to running Tickets or only to Tickets that start after it (the spec's R3-2 says the list is re-read on every request)?
3. Which skill would carry the proposing procedure (`propose-skill` in `04`)?
