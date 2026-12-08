# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root.
- **`docs/architecture/overview.md`** for the current design.
- **`git log` on the files you are about to change** for why they are the way they are. Commit messages carry the reasons.

## No decision records

This repo keeps no ADRs. A decision that must keep holding is enforced instead: a boundary rule in `pnpm run check:deps`, a gate in `pnpm run check:stale-paths`, a pinned hash, or a test that fails when the decision is undone. What no check can hold is a short line under "Rules no check enforces" in `AGENTS.md`. The reason goes in the commit message.

When a skill (such as `/domain-modeling`) offers to write an ADR, write the check or the test instead and put the reasoning in the commit. `check:stale-paths` (rule S4) fails on a file in the old records directory and on a numbered ADR citation, so a record cannot come back unnoticed. The records kept until 2026-11-10 are at the `adr-archive` tag.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag conflicts with an enforced decision

If your change makes a check or a pinned test fail, the decision behind it is being reopened. Say so in the change and in the commit message, rather than editing the check to pass.
