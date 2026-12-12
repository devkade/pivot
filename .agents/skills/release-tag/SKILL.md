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

The checks `scripts/check-release.ts` and `scripts/check-changelog.ts` run on Node 24 with no install.

## The version is raised with the release

The point is that a checkout says which release it is without asking git.

Use `scripts/release-bump.sh <version>`. Use `--root-only` only if the person asks for it: it does not prepare a release tag.


## Release commit and CHANGELOG heading

Use the commit subject `Release v<version>`. `scripts/check-changelog.ts` owns the CHANGELOG heading form. Pivot keeps the em dash because a released section is exactly what the gate holds fixed.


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

1. **Read.** `scripts/release-preview.sh`. Run it on `main` after step 1 above; a checkout behind the last tag must not be released.

2. **Propose.** Give the number and the reason from the table above, plus what the entry will say. Wait for the yes.
   If the person asks for a different number, that number wins; note why.

3. **Prepare and commit.** Run `scripts/release-bump.sh <version>`. Draft the `## Unreleased` lines from `git log <last-tag>..` as part of preparing the release commit; commit messages carry what changed and why. Then run
   `node scripts/release-changelog.mjs prepare <previous-tag> <new-tag> <YYYY-MM-DD> --base origin/main` from the repository root.
   Review the versions and CHANGELOG together, run `pnpm run check:changed --base origin/dev`, and commit as `Release v<version>`.
   `node scripts/release-notes.ts --version <version> --body` previews the prepared notes before tagging.

4. **Verify and publish.** Follow [Release and deploy](../../../docs/environments.md#release-and-deploy) on the exact candidate. Do not tag, publish or activate a release without the owner's approval.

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
- **The version audit reads the tag**, not the dev checkout: `pnpm run check:release` confirms the manifests and pins
  in the release tree, while `pivot version` identifies an artifact installation by tag and commit.
