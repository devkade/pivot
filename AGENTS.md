# Pivot

## Where to look

- A term (Ticket, Router, Executor, Report): `GLOSSARY.md`. Console names and selectors: `docs/architecture/console-ui-names.md`.
- Why code is the way it is: `git log` on the files (commit messages carry the reasons; decision records live at the `adr-archive` tag).
- Structure, figures and operations: `docs/architecture/overview.md`; Main's rich content: `docs/architecture/main-rich-content.md`.
- prod/dev/lab, deploy and remote access: `docs/environments.md`. Config keys: the `description` of each key in `rootSchema` (`packages/host/src/config.ts`).
- GitHub settings CI depends on: `docs/ci.md`.
- Open work: GitHub Issues on `devkade/pivot` via `pnpm run issues` (`--frontier` for what can start now); conventions in `docs/agents/issue-tracker.md`, `docs/agents/triage-labels.md`, `docs/agents/domain.md`.
- Taste rules no check holds: `CODING_STANDARD.md`. Review rules and risky paths: `REVIEW.md`.
- A running Pivot: `pnpm --filter @pivot/host run status | check-config | usage | prompts` (all read-only).
- Skills in `.agents/skills/`: `release-tag` (a release, and the `CHANGELOG.md` section it writes from `git log`), `verify-codebase` (size and tangles), `mistake-to-rule` (a caught mistake becomes a check), `verify-ticket-periods` (Ticket period lifecycle files), `verify-pivot` and `verify-environments` (release only).

## Work

- Branch from `origin/dev` in a worktree (`git worktree add <path> -b <branch> origin/dev`, then `pnpm install --frozen-lockfile`); pull requests go into `dev`. Enable hooks: `git config core.hooksPath .githooks`.
- While working: `pnpm run check:static` and `node --test <file>` for what you changed; every check prints what to do when it fails, so fix the cause, never the check. Green GitHub CI on the pull request head is the verification; `pnpm run check:changed --base origin/dev` only when CI cannot answer. A change to `packages/console/src` asks for `--with-console` locally.
- Keep machine-specific details (paths, hosts, accounts, bot and channel IDs, run IDs) out of the repository, commits and pull requests (`pnpm run check:internal-config`; private words in `$PIVOT_PRIVATE_WORDS`, else `~/.config/pivot/private-words.txt`, never committed).

## Rules no check enforces

- Wording a model reads (`packages/core/prompts/`, the Watchdog's) is only appended to, never replaced; the pull request says what was measured.
- A new option that is off leaves text and behaviour byte for byte unchanged, with a test that says so.
- A setting that configures a Durable conversation needs a test that reopens with a changed value: Durable applies an agent only when it creates the conversation.
- A new tunable is a count or a size. A duration only for a schedule or a threshold a person thinks of in wall-clock terms, with its unit in the name, read through the injected clock; never a timeout or retry inside a Ticket period.
- A behaviour claimed in a doc or commit names the test or run behind it, or says it is untested.
- Main's and an Executor's tools share one implementation; a role difference is written where it happens, with its reason, and named in the pull request.
