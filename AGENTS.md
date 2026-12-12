# Pivot

- Branch from `origin/dev` in a worktree (`git worktree add <path> -b <branch> origin/dev`, then `pnpm install --frozen-lockfile`); pull requests go into `dev`. Enable hooks: `git config core.hooksPath .githooks`.
- While working: `pnpm run check:static` and `node --test <file>` for what you changed; every check prints what to do when it fails, so fix the cause, never the check. Green GitHub CI on the pull request head is the verification.
- Keep machine-specific details (paths, hosts, accounts, bot and channel IDs, run IDs) out of the repository, commits and pull requests (`pnpm run check:internal-config`; private words in `$PIVOT_PRIVATE_WORDS`, else `~/.config/pivot/private-words.txt`, never committed).
