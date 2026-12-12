# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root.
- **`docs/architecture/overview.md`** for the current design.
- **`git log` on the files you are about to change** for why they are the way they are. Commit messages carry the reasons.

## No decision records

This repo keeps no ADRs. `scripts/check-stale-paths.ts` (rule S4) rejects them.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag conflicts with an enforced decision

If your change makes a check or a pinned test fail, the decision behind it is being reopened. Say so in the change and in the commit message, rather than editing the check to pass.
