---
name: release-tag
description: "Prepare a Pivot release: choose and approve a version, raise the manifests, protect the changelog, and verify the tag before publishing installable artifacts."
---

# Release a tag

A release pairs a git tag with installable artifacts built from its tree. The versions in the tree match the tag.
The owner chooses and approves the version; [Release and deploy](../../../docs/environments.md#release-and-deploy)
owns the publishing and installation procedure.

Pull requests merge into `dev` by rebase; `main` takes releases only. No fix lands on `main` directly: it goes through
a pull request into `dev` and reaches `main` with the next release. A release runs in this order:

1. **Bring `dev` over.** After `git fetch origin --tags`, check that `dev` holds the last release
   (`git merge-base --is-ancestor <last-tag> origin/dev`; if not, do step 3 for that release first). On a `main` level
   with `origin/main`, merge `dev` with a merge commit (`git merge --no-ff origin/dev`). Releases are the
   only place merge commits replace rebase: here, and in step 3 when `dev` has moved.
2. **Release on `main`.** The procedure below runs on that `main`, and the release commit (`Release v<version>`: the
   bumped versions and the dated CHANGELOG section) is made there, then tagged. Push `main` (never forced) so its own
   CI runs.
3. **Give `dev` the release commit back.** It exists only on `main`; without it `dev` does not hold the last tag and the
   next release stops at step 1. Merge the tag into `dev` (`git merge v<version>`): a fast-forward when `dev` has not moved since step 1,
   otherwise a merge commit. Push `dev`; never rebase or force-push it for this.

Each step that moves `main` or `dev` needs the owner's go, like the tag.

| Script | Does | Writes |
|---|---|---|
| `scripts/release-preview.sh` | Last release tag, what came after it, the unreleased CHANGELOG section, the checkout's state (clean, ahead of or behind the tag), every version and every `@pivot/*` pin on disk, the root version against the tag, and the bump it suggests | nothing |
| `scripts/release-bump.sh <version> [--dry-run] [--root-only]` | Raises the versions in a scratch copy and proves the working tree's `pnpm-lock.yaml` against them with `pnpm install --lockfile-only --frozen-lockfile`, before writing anything | the root and workspace manifests, or just the root manifest with `--root-only` |
| `scripts/release-notes.ts --tag <tag> [--body] [--out FILE]` | One release's section of `CHANGELOG.md`, whole or body only, from the tag (what the release published) or from the tree (`--version`) | nothing, or `--out`'s file |
| `scripts/check-release.ts [--tag <tag>]` (`pnpm run check:release`) | A tag is a release: every `package.json` at the tag says its version, every `@pivot/*` pin links this tree (`workspace:*`) or names the tag's version, the CHANGELOG has that version's section in the one heading form, and the sections released before it are unchanged | nothing |
| `scripts/check-changelog.ts [--tag <tag>]` (`pnpm run check:changelog`) | The newest release tag's `CHANGELOG.md` against the working tree: every section that release published, character for character | nothing |
| `scripts/release-verify.sh <tag> --checkout <dir>` | Verify a legacy source checkout's tag and running service; for an artifact installation use `pivot status` and `pivot status --install` | nothing |

Run them from any directory; they find the repository themselves. The two TypeScript checks run on Node 24 with no
install (they read git and files), which is why the tag workflow below can run them before one.

## The version is raised with the release

The tag and the versions in the tree move together. A release commit raises all of them to the tag's number, and
`CHANGELOG.md` gets its heading from the same number. Nothing reads these versions at runtime — no `bin`, no publish (all
`private: true`), no CLI `--version` — so the point is not the program, it is that a checkout says which release it is
without asking git. `v0.1.0` shipped with the versions left at `0.0.0` and a tag message explaining it; from now on the
tag and the files agree.

**Raise them with `scripts/release-bump.sh <version>`, never by hand.** One number has to land, the `version` of the
root `package.json` and of all nine workspaces (`packages/*`, `extensions/*`), and a hand edit that misses one is a
release that fails late. Nothing else moves. Every `@pivot/*` dependency says `workspace:*`, which pnpm resolves to this
tree's package at whatever version it carries (`CODING_STANDARD.md`), so a pin cannot be left behind and the bump has no
pin to rewrite; `pnpm-lock.yaml` records no version either, so the bump writes no lock, it proves it. An exact pin
written by hand is the failure this used to guard — a workspace raised and `@pivot/core@0.3.1` asked of the registry — and
`pnpm run check:release` reports it by name before the tag goes out.

The bump writes the planned manifests into a temporary copy and runs `pnpm install --lockfile-only --frozen-lockfile`
there, which proves the working tree's lock matches the bumped manifests. If pnpm reports the lock is out of date, the
checkout is unchanged and the message names the fix: `pnpm install`, commit the lock, run the bump again.

`--root-only` changes only the root version in `package.json`; workspace manifests and `pnpm-lock.yaml` stay as they are,
and pnpm is not run at all. Use it only if the person asks for it: it does not prepare a release tag.

What the script will not do: touch an external dependency's range (`@earendil-works/*`, `agent-messenger`), rewrite a
`@pivot/*` pin (it needs nothing, and `check:release` owns that answer), or write a thing it has not first validated. It
refuses a checkout with no `pnpm-lock.yaml` (`run pnpm install`) before writing anything.

## Release commit and CHANGELOG heading

- **Use the commit subject `Release v<version>`.** The tag-based check reports a different subject as a note,
  not a failure. Follow the environment runbook when creating the tag and its assets.
- **The CHANGELOG heading is `## <version> — <YYYY-MM-DD>`**: three numbers, a space, an em dash (U+2014), a space, an
  ISO date. One shape, `## Unreleased` above it. pi's form is `## [1.7.0] - 2026-11-10`; Pivot keeps the em dash because
  `## 0.1.0 — 2026-11-17` is inside the `v0.2.0` tag, and a released section is exactly what the gate holds fixed.
  Rewriting the heading to the bracket form would mean editing a tag (forbidden) or leaving the gate blind to the one
  heading it was built for. So the form Pivot already shipped is the form it keeps, now written down and checked: a
  hyphen, a bracket, an en dash or a `v` prefix is refused by `scripts/check-changelog.ts` with the form quoted back.

**`0.1.0`'s heading is not retro-changed**, and neither is `v0.2.0`'s missing `0.2.0` heading added. Both are text a tag
already published: `v0.1.0` carries no `CHANGELOG.md` at all, so `0.1.0` was first published by `v0.2.0`, and that text
(`## 0.1.0 — 2026-11-17`, em dash) is the one form the gate can compare. Adding a section to `v0.2.0` now is impossible
without rewriting the tag; `main` recorded it afterwards instead, which "What v0.2.0 left behind" below explains.

## What the bump should be

Semver for a `0.x` project: `0.MINOR.PATCH`. Before 1.0 a minor may break, so the split is by what a person gets:

| The unreleased section is | Bump | Example |
|---|---|---|
| New behaviour a person or a Ticket can see | minor | `0.2.0` → `0.3.0` |
| Only fixes, wording, docs, tests and verification | patch | `0.2.0` → `0.2.1` |
| A change to the settings file's shape or the home layout (a migration exists) | minor, and name the migration in the entry | |

Read the `## Unreleased` section of `CHANGELOG.md` and the commits since the last tag, and **say the reason with the
number**: "v0.3.0 (minor): the unreleased section adds the folded run, the tabs panel and the person-language thread
title, which are new things a person uses." A number with no reason is not a proposal.

## The procedure

Steps 1 and 2 write nothing. Do not start step 3 until the person approves the number, and never tag, never push a tag
and never deploy without that yes: a tag that reached the remote outlives the mistake, and a deploy restarts the running
instance.

1. **Read.** `scripts/release-preview.sh`. It names the last release tag, how far `HEAD` is from it (run it on `main` after
   step 1 above; a checkout *behind* the last tag does not hold the last release and must not be released), the unreleased lines, and whether the tree is clean.

2. **Propose.** Give the number and the reason from the table above, plus what the entry will say. Wait for the yes.
   If the person asks for a different number, that number wins; note why.

3. **Prepare and commit.** Run `scripts/release-bump.sh <version>` (use `--dry-run` to preview), then run
   `node scripts/release-changelog.mjs prepare <previous-tag> <new-tag> <YYYY-MM-DD> --base origin/main` from the
   repository root.
   Review the versions and CHANGELOG together, run `pnpm run check:changed --base origin/dev`, and commit as `Release v<version>`.
   `node scripts/release-notes.ts --version <version> --body` previews the prepared notes before tagging.

4. **Verify and publish.** Follow [Release and deploy](../../../docs/environments.md#release-and-deploy) on the exact
   candidate. Before tagging, run the changelog and candidate checks listed there. After tagging, the runbook uses
   `check-release.ts`, `check-changelog.ts`, and `release-notes.ts` on the tagged tree before building the artifacts.
   Do not tag, publish or activate a release without the owner's approval.

5. **Verify activation.** Use `pivot status` and `pivot status --install` to verify the installed tag and service.
   Report the tag, its commit, and the verification evidence; name anything not checked.

## When it goes wrong

| Where it failed | What happens | What to do |
|---|---|---|
| The bump | pnpm reports the working tree's lock does not match the bumped manifests, before anything is written | Run `pnpm install`, commit the lock, and rerun the bump. Never work around a 404 here. |
| Candidate checks | Nothing is tagged | Fix the failure and recheck the candidate. |
| Tag checks | The tag is still local | Fix the candidate before publishing. Never replace a tag or assets that have reached the remote. |
| Activation | The launcher restores the previous release on a failed update | Check `pivot status` and follow [Release and deploy](../../../docs/environments.md#release-and-deploy). |

A tag that was deployed and then rolled back stays: do not delete and re-create it under the same name. Cut a new patch
version, so the tag on `origin` always names what was actually attempted.

## What v0.2.0 left behind

Two facts about `v0.2.0` are visible to the gates and cannot be fixed without rewriting the tag, so they are recorded
here once and the run that cut `v0.2.0` is left as it was:

- **Its tree says `0.0.0`.** Every `package.json` at `v0.2.0` reads `0.0.0`, which is why `check-release.ts --tag v0.2.0`
  fails on 28 lines of version and pin mismatches. `v0.1.0` is the same. Both predate `scripts/release-bump.sh`; every
  tag cut from this skill's steps 3 to 6 passes that check by construction.
- **Its CHANGELOG has no `## 0.2.0` heading.** The 0.2.0 notes were still under `## Unreleased` at that tag. So
  `check-release.ts --tag v0.2.0` fails with "no `## 0.2.0 — <date>` section", `check-changelog.ts` says the same as a
  note, and `release-notes.ts --tag v0.2.0` prints nothing; read the notes from the tree instead,
  `release-notes.ts --version 0.2.0`.

**How it was settled:** `main` recorded `## 0.2.0 — 2026-11-30` after the tag (#96, "Record the v0.2.0 release in the
changelog"). That section belongs to no tag, so no tag can hold it fixed — and the first merge after it proved the gap: a
rebase of the change that added these gates put its new `## Unreleased` lines under `## 0.2.0`, and the tag-only check
passed. `check-changelog.ts --base <ref>` closes it: every released section the base branch already has is compared
too, and `.github/workflows/changelog.yml` passes the pull request's base (or, on a push to `dev` or `main`, the commit the push
replaced). A section recorded after its tag is therefore fixed from the moment it lands on `dev` or `main`, the same as one a tag
published. Run `pnpm run check:changelog --base origin/dev` before pushing a branch that touches `CHANGELOG.md` (pull requests target `dev`).

One change to such a section still passes, in both `check-changelog.ts --base` and `release-changelog.mjs --base`:
moving out lines its tag never carried. #66 and #67 landed their lines under `## 0.2.0` after `v0.2.0`, which never
shipped them; v0.3.0 moved them to its own section. A removed line must be absent from the tag's `CHANGELOG.md` and
present in `## Unreleased` or the release being prepared (`uncarriedLinesMoved` in `scripts/changelog.ts`); any other
edit fails as before. Without `--base`, `release-changelog.mjs` compares with the tag's `## Unreleased` text and
refuses the wording `main` changed afterwards (#108 took run ids out).

## Gotchas

- **A bare repository may need an explicit work tree.** If `git status` says it must run in a work tree, use
  `git --work-tree=. status --porcelain` and `git --work-tree=. describe --tags` from that work tree.
  `scripts/release-preview.sh` does this for you.
- **A dev worktree can be behind the last tag.** That is `dev` not having taken the last release commit back: merge
  the tag into `dev` (step 3 of the release order) before the next release.
- **`git describe --tags` picks up working tags** (`roles-r-…`, `improve125-…`). Match the release shape:
  `git describe --tags --match 'v[0-9]*'` and `git tag -l 'v[0-9]*' --sort=-v:refname | head -1`. The gates read
  `refs/tags` and filter to `v<digits>.<digits>.<digits>`, so a working tag cannot be mistaken for a release.
- **The commit subject is the release label**: `Release v<version>`. For an artifact install, `pivot version` reports the
  installed tag and commit without loading config.
- **Deploying is a restart.** A Ticket that was running carries on in the new process (Recovery), but a person reading a
  thread sees the gap. Announce the deploy in the thread before starting it.
- **The tag and `package.json` say the same number, and `scripts/check-release.ts` proves it.** They used to disagree on
  purpose (`v0.1.0` carried `0.0.0` and a tag message saying so). Now a release raises the tree, so a tag whose files name
  another version is a mistake the check reports line by line — including a `@pivot/*` pin written by hand as an exact
  version instead of `workspace:*`, which is the 404 a deploy would stop on.
- **The version audit reads the tag**, not the dev checkout: `pnpm run check:release` confirms the manifests and pins
  in the release tree, while `pivot version` identifies an artifact installation by tag and commit.
- **A released CHANGELOG section is immutable, and `pnpm run check:changelog` holds it.** A change that touches only
  markdown skips `check.yml` (`paths-ignore: **/*.md`), which is exactly the accident the gate exists for, so
  `.github/workflows/changelog.yml` runs it on any change to `CHANGELOG.md`. A merge that lands a line under a released
  heading is a red run, a red tag, or both: move the line to `## Unreleased` and put the released section back as the tag
  has it. `git show <tag>:CHANGELOG.md` is the reference.
- **`pnpm run new` scaffolds `version: "0.0.0"` and a `"workspace:*"` pin**, so a package added between releases sits
  behind the rest (`scripts/new.ts`). The bump raises its version at the next release, and the pin needs nothing — it
  links the workspace at any version — while `release-preview.sh` prints `versions: 1 package(s) not at the root's x.y.z`
  until it does.
