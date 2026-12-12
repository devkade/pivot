# Pivot

Reach for the doc that answers the question:

- Term or concept (Ticket, Router, Executor): `GLOSSARY.md`. A deployment's `bot/AGENTS.md` and `agent/AGENTS.md` are the person's (a Prompt layer), never where Pivot's own behaviour goes: `docs/environments.md#prompts-per-environment`.
- What changed for a person, release by release: `CHANGELOG.md`. Add entries under Unreleased; Git merges the file with the union driver (`.gitattributes`), so two entries never conflict, but a line both sides edited comes out twice. See [Release and deploy](docs/environments.md#release-and-deploy) to promote them. `pnpm run check:changelog` protects released sections.
- Why a decision was made: `git log` on the files involved (commit messages carry the reasons). The decision records this repo kept until 2026-11-10 are at the `adr-archive` tag.
- Structure and which dependency does what (durable, chord, telemetry): `docs/architecture/overview.md`.
- Scope and slices: `docs/roadmap.md`. Open work and what blocks it: GitHub Issues, read through `pnpm run issues` (and `pnpm run issues --frontier` for what can start now).
- Earlier reasoning and research evidence (Korean), no longer in the tree: [`.re0/` at the `re0-archive` tag](https://github.com/devkade/pivot/tree/re0-archive/.re0).
- How big and how tangled the code is, which verification branches exist, what each touches and costs, and what a change did to them: the `verify-codebase` skill (`node .agents/skills/verify-codebase/scripts/metrics.ts`).
- Which version the next release is, and how a tag becomes the running prod: the `release-tag` skill (`.agents/skills/release-tag/SKILL.md`).
- Model providers and logins are Pi's own (`~/.pi/agent/auth.json`, `models.json`).
- Runtime files of a deployment (`~/.pivot/bot/config.json`, `AGENTS.md`, state under `~/.pivot/bot/state/`; Executor work dirs under `~/.pivot/agent/tickets/`) and what a running Pivot is doing: `pnpm --filter @pivot/host run status` (read-only: open and recent Tickets, pending Receipts, last Trigger per Thread) and `pnpm --filter @pivot/host run check-config` (offline check of config, auth, models and each extension; exit 78 on failure) and `pnpm --filter @pivot/host run usage [--days N]` (read-only: per-Ticket turns, tools, time and cost, spend by role and day, model speed, cold-cache cost, answer latency, tool errors, person-wait time; `--days 0` for everything kept) and `pnpm --filter @pivot/host run prompts` (prints the prompt layers Main and the Executor would start with).

Write all docs in English. Each commit runs `pnpm run check:static` (the pre-commit hook): typecheck, lint and the whole-tree cheap checks, no tests, so a failing-test-first commit needs no `--no-verify`. Each push runs the same static checks (the pre-push hook), and nothing else: the unit tests and the e2e the pull request reaches run in GitHub CI on its head merged with its base as the run started (two unit shards, four e2e shards), and green CI there is the verification a pull request needs — a base that moves during or after the run means a rebase, a fresh push and a fresh green before merging. While you work, run `check:static` and the test files that cover what you changed (`node --test <file>`); a branch-wide selection (`pnpm run check:changed --base origin/dev`, or `check:dev` with the e2e it reaches, `--with-console` for the page) runs what CI runs and waits in the machine's one check slot, so keep it for when CI cannot run or you need that answer before the push. Two gaps CI leaves: a change touching only `docs/**`, `**/*.md` or `.github/ISSUE_TEMPLATE/**` runs neither `unit` nor `e2e` (the `docs` workflow runs the doc guards on it, `pnpm run check:docs`), and CI's `e2e` job starts the console browser suite only when the change edits the console e2e directory, so a change to the console's sources asks for `--with-console` locally. The full `pnpm run check` (every unit test and the merge set of SIGKILL tests, `packages/e2e/test/kill-set.ts`) runs once on `dev` after a batch of merges, not per pull request. Branch from the latest `origin/dev` (`git worktree add <path> -b <branch> origin/dev` then `pnpm install --frozen-lockfile` in it makes a worktree, about ten seconds) and open pull requests into `dev`, the default branch; `main` takes releases. Run every SIGKILL test before tagging a release (`PIVOT_KILL_SET=all pnpm run check`), not on installed artifacts. Enable the hooks with `git config core.hooksPath .githooks`.

The [pre-push hook](.githooks/pre-push) rejects machine-local author or committer emails in outgoing commits and shows how to fix them, then runs the same static checks as the commit hook on exactly the pushed tree, and no tests, so a push never waits in the machine's check slot. It refuses when the working tree is not exactly the pushed commit (edited or untracked files), since the checks read the working tree. See `scripts/pre-push.test.ts`.

Keep machine-specific operating details out of the repository, commit messages, PRs, and shared evidence. Use placeholders, configurable values, or documented product defaults. Keep actual paths, service labels, hosts, accounts, bot and channel IDs, run IDs, and machine-specific runbooks outside the repository. Use synthetic test fixtures. Run `pnpm run check:internal-config`; also review prose and attachments for details the check cannot recognize. It flags a path to one skill in a person's own agent folder, and the private names of your own setup (tools, projects, organisations) when you list them one per line in a file outside the repository: `$PIVOT_PRIVATE_WORDS`, else `~/.config/pivot/private-words.txt`. Never commit those words.

## Agent skills

### Issue tracker

Issues live in GitHub Issues on `devkade/pivot`, worked through `gh`; planning stays in `docs/roadmap.md`. `.scratch/` is a private, untracked scratch area, not the tracker. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary, as GitHub labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` at the repo root, and no decision records. See `docs/agents/domain.md`.

## Rules no check enforces

A decision that must keep holding becomes a check or a test (`check:deps`, `check:stale-paths`, `check:tests`, a pinned hash, a contract test), and its reason goes in the commit message. Only what no check can hold is a line below; keep the list short. A mistake caught in review, CI or use goes through the `mistake-to-rule` skill (`.agents/skills/`), which records it as a GitHub issue labelled `area:mistakes` and lands it as one of these.

- Wording a model reads (`prompts/*.md`, the Watchdog's in its extension) is pinned by hash: edit the file and its pin in one commit and say what you measured. The core text is only appended to, never replaced.
- A new option that is off leaves text and behaviour byte for byte unchanged, with a test that says so.
- A setting that configures a Durable conversation needs a test that reopens with a changed value: Durable applies an agent only when it creates the conversation.
- A new tunable is a count or a size, with its default in the schema description and a row in `docs/environments.md`. A duration is allowed only for a schedule or a threshold a person thinks of in wall-clock terms (a watch cadence, a stall threshold), with its unit in the name and read through the injected clock; never for a timeout or a retry inside a Ticket period.
- Name the test or run behind a behaviour you claim in a doc or a commit message, or say it is untested. For ordinary PRs, run the relevant local checks and verify GitHub CI; record live `verify-pivot` as not run (release only). Follow [Release and deploy](docs/environments.md#release-and-deploy) for live verification.
- A pull request body carries the template's `Behaviour` (Given / When / Then scenarios) and `Design` (a Mermaid diagram of the modules touched and how they relate, with a line on cohesion and coupling) right after `Why`; a task issue carries the same as its required `Behaviour` and `Design sketch` fields, so its design is settled before the code, and a bug report requires `Behaviour` and may omit `Design sketch`. The reviewer reads them first. A docs-only change may say "no behaviour change" and use a file tree.
- Read and validate at the boundary and give the core plain values. A comment says a non-obvious why. A fixture a second test needs goes to the kit.
- Main's and an Executor's tools share one implementation and one behaviour by default: one entry, one tool object, one set of numbers (`@pivot/coding-tools`'s shell runner is the same in both roles). A role difference is written where it happens, with the reason the role needs it, and named in the pull request that adds it; a difference kept for a compatibility reason no longer true is deleted.
