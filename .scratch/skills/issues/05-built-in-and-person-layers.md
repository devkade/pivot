# Where built-in skills live, and how a person's copy overrides one

Status: needs-triage
Type: grilling

## Why

If Pivot ships skills (`04`), they need a home that is versioned and reviewed, while the operator keeps a way to change or add one without a release. The loader already resolves a name clash by "a later path wins", with the Executors' own directory last (`extensions/agent-skills/src/skills.ts`).

## Options (not decided)

- **A. Repo only.** Built-in skills live in the repo and change with releases; nothing overrides them.
- **B. Outside the repo only.** Skills live in a store the operator edits (Soulstream keeps its set in atom, a separate knowledge tree, seeded once on install and never overwritten by updates).
- **C. Both, in layers.** Built-in skills in the repo are the lowest layer; allow-listed shared skills (`~/.agents/skills` + `include`) next; the Executors' own directory (`<PIVOT_HOME>/agent/.agents/skills/`, later editable from the console) last, so a person's copy of the same name wins and a new name adds a skill.

## Open questions

1. With C, does an update that changes a built-in skill tell the operator when their own copy now shadows a newer built-in one?
2. Is a built-in skill a file in the repo that the host reads in place, or copied into `<PIVOT_HOME>` on install (Soulstream's seed-once model)?
3. How does a card or a report show which layer a skill came from?
