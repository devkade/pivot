# Pivot

- Branch from `origin/dev` in a worktree (`git worktree add <path> -b <branch> origin/dev`, then `pnpm install --frozen-lockfile`); pull requests go into `dev`. Enable hooks: `git config core.hooksPath .githooks`.
- While working: `pnpm run check:static` and `node --test <file>` for what you changed; every check prints what to do when it fails, so fix the cause, never the check. Green GitHub CI on the pull request head is the verification.
- Keep machine-specific details (paths, hosts, accounts, bot and channel IDs, run IDs) out of the repository, commits and pull requests (`pnpm run check:internal-config`; private words in `$PIVOT_PRIVATE_WORDS`, else `~/.config/pivot/private-words.txt`, never committed).

## Open when needed

`GLOSSARY.md` — product and code terms.
`docs/environments.md#prompts-per-environment` — why a deployment's `bot/AGENTS.md` and `agent/AGENTS.md` never carry Pivot's own behaviour.
`REVIEW.md` — reviewing a change.
`CHANGELOG.md` — release history.
`docs/ci.md` — checks and test commands.
`docs/environments.md` — local and deployed environments.
`docs/architecture/overview.md` — module boundaries and data flow.
`docs/architecture/console-ui-names.md` — console regions and selectors.
`docs/architecture/extension-points.md` — designing an API or an extension point, and reviewing one.
`docs/agents/issue-tracker.md` — filing and closing issues.
`docs/agents/triage-labels.md` — choosing issue labels.
`.agents/skills/mistake-to-rule/SKILL.md` — turning a caught mistake into a guard.
`.agents/skills/release-tag/SKILL.md` — preparing a release tag.
`.agents/skills/verify-codebase/SKILL.md` — measuring codebase health.
`.agents/skills/verify-environments/SKILL.md` — checking environment isolation.
`.agents/skills/verify-pivot/SKILL.md` — verifying a release with Discord and models.
`.agents/skills/verify-ticket-periods/SKILL.md` — changing ticket lifecycle behavior.
