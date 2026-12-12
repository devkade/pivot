---
name: release-tag
description: "Prepare a Pivot release: choose and approve a version, raise the manifests, protect the changelog, and verify the tag before publishing installable artifacts."
---

# Release a tag

A release pairs a git tag with installable artifacts built from its tree. The versions in the tree match the tag.
The owner chooses and approves the version. This skill owns publishing and first installation.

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

The checks `scripts/checks/check-release.ts` and `scripts/checks/check-changelog.ts` run on Node 24 with no install.

## The version is raised with the release

The point is that a checkout says which release it is without asking git.

Use `.agents/skills/release-tag/scripts/release-bump.sh <version>`. Use `--root-only` only if the person asks for it: it does not prepare a release tag.


## Release commit and CHANGELOG heading

Use the commit subject `Release v<version>`. `scripts/checks/check-changelog.ts` owns the CHANGELOG heading form. Pivot keeps the em dash because a released section is exactly what the gate holds fixed.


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

1. **Read.** `.agents/skills/release-tag/scripts/release-preview.sh`. Run it on `main` after step 1 above; a checkout behind the last tag must not be released. An empty `Unreleased` is expected between releases: read the commits since the tag to draft the notes.

2. **Propose.** Give the number and the reason from the table above, plus what the entry will say. Wait for the yes.
   If the person asks for a different number, that number wins; note why.

3. **Prepare and commit.** Run `.agents/skills/release-tag/scripts/release-bump.sh <version>`. Draft the `## Unreleased` lines from `git log <last-tag>..` as part of preparing the release commit; commit messages carry what changed and why. Then run
   `node scripts/release-changelog.mjs prepare <previous-tag> <new-tag> <YYYY-MM-DD> --base origin/main` from the repository root.
   Review the versions and CHANGELOG together, run `pnpm run check:changed --base origin/dev`, and commit as `Release v<version>`.
   `node scripts/release-notes.ts --version <version> --body` previews the prepared notes before tagging.

4. **Verify and publish.** Follow [Verify and publish](#verify-and-publish) on the exact candidate. Do not tag, publish or activate a release without the owner's approval.

5. **Verify activation.** Use `pivot status` and `pivot status --install` to verify the installed tag and service.
   Report the tag, its commit, and the verification evidence; name anything not checked.

## Verify and publish

Ordinary PRs use local regression checks and GitHub CI. Record live `verify-pivot` as not run (release only); do not send Discord test messages or invoke a model for PR verification.

On the release commit on `main`, run these candidate checks from the repository root:

```bash
node scripts/release-changelog.mjs check <previous-tag> <new-tag> --base origin/main
pnpm run check:changelog --base origin/main
PIVOT_KILL_SET=all pnpm run check
```

For host, core, messenger or Executor changes, also run the matching live `verify-pivot` journeys on that commit. Record the verified commit and evidence before tagging. Set `tag` to the approved `vX.Y.Z`, `verified_commit` to that full commit ID, `notes` to a notes output file, and `out` to a new directory outside the checkout. The builder reads the tagged tree and builds its console page in a scratch copy.

```bash
git tag -a "$tag" "$verified_commit" -m "$tag" &&
  node scripts/checks/check-release.ts --tag "$tag" &&
  node scripts/checks/check-changelog.ts --tag "$tag" &&
  node scripts/release-notes.ts --tag "$tag" --body --out "$notes" &&
  node scripts/build-release.mjs "$tag" "$out" &&
  git push origin "refs/tags/$tag" &&
  gh release create "$tag" --verify-tag --title "$tag" --notes-file "$notes" \
    "$out/pivot-runtime.tar.gz" "$out/pivot-release.json"
```

Both assets are required for installation. Check `.github/workflows/release.yml` succeeds for this tag before activating it. Never move a published tag or replace its assets; cut a new version instead.

### First launcher installation

Use the logged-in macOS user with Node.js 24 or newer, Pi 1.5.0 or newer for model login, pnpm 11 (the root manifest pins `pnpm@11.8.0`), Git and authenticated GitHub CLI access. For a private repository, run `gh auth login` and, if Git cannot read tags over HTTPS, `gh auth setup-git`. Leave `PIVOT_HOME` and `PIVOT_CONFIG` unset. Set `PIVOT_INSTALL_DIR` or `PIVOT_LAUNCH_AGENT_LABEL` only if needed, and retain those values for later CLI calls. The default installation directory is `$HOME/.local/share/pivot`.

Save the standalone launcher outside the installation. Set `PIVOT_CLI_COMMIT` to the verified full commit ID containing the launcher, not a moving branch.

```bash
mkdir -p "$HOME/.local/bin" &&
  gh api -H 'Accept: application/vnd.github.raw+json' \
    "repos/devkade/pivot/contents/scripts/pivot.mjs?ref=${PIVOT_CLI_COMMIT:?set a verified full commit ID}" > "$HOME/.local/bin/pivot.new" &&
  chmod +x "$HOME/.local/bin/pivot.new" &&
  mv "$HOME/.local/bin/pivot.new" "$HOME/.local/bin/pivot" &&
  export PATH="$HOME/.local/bin:$PATH"
```

Log in to the model provider with Pi and put `config.json` under the default instance's `bot/` directory. The owner then runs these commands from a terminal; installation changes are refused in a Pivot agent shell:

```bash
pivot install vX.Y.Z
pivot status
pivot status --install
```

Use the approved published tag in place of `vX.Y.Z`. `pivot install --prepare` stages without activating; a retry reuses the prepared release. Use a dedicated installation directory: the installer refuses a Git checkout or an existing service. Instance state stays outside the installation. Later activation uses `pivot update` (or `pivot update vX.Y.Z`); a failed activation restores the previous release, and `pivot rollback` selects the retained previous release. There is no `--no-restart`: activation stops the service before backing up state, migrating settings and switching `current`.

## When it goes wrong

| Where it failed | What happens | What to do |
|---|---|---|
| The bump | pnpm reports the working tree's lock does not match the bumped manifests, before anything is written | Run `pnpm install`, commit the lock, and rerun the bump. Never work around a 404 here. |
| Candidate checks | Nothing is tagged | Fix the failure and recheck the candidate. |
| Tag checks | The tag is still local | Fix the candidate before publishing. Never replace a tag or assets that have reached the remote. |
| Activation | The launcher restores the previous release on a failed update | Check `pivot status` and `pivot status --install`; use `pivot rollback` to activate the retained previous release. |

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
