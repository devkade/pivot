#!/usr/bin/env node
// Fails when a section of CHANGELOG.md that a release already published has changed since that release.
//
// The gate pi has (`scripts/check-released-changelogs.mjs`) and this repository did not: a release's notes are read by a
// person long after the release, and a later commit that lands a line under the release's heading — a merge that
// resolved a conflict on that side, an edit meant for `## Unreleased` that landed one heading too low — silently
// rewrites what that release said. `v0.2.0` is the case here: the tag's CHANGELOG.md never got a `## 0.2.0` heading at
// all, so its notes stayed under `## Unreleased` (see the report on ticket 6a6a94d48d8dd9c2 and `docs/ci.md`).
//
// The comparison is the tag's own file against the working tree, character for character, over the sections the tag
// published. A section recorded after its tag — `## 0.2.0` was, in #96, because the `v0.2.0` tree had none — is in no
// tag, so `--base <ref>` holds it too: every released section the base branch already carries is compared the same
// way. CI passes the pull request's base, or on a push the commit the push replaced. It is a read: no write, no checkout, no network. Run it from the repository root or pass --root.
//
//   node scripts/check-changelog.ts                 # the newest release tag against CHANGELOG.md
//   node scripts/check-changelog.ts --tag v0.2.0    # one tag, for a check of a specific release
//   node scripts/check-changelog.ts --base origin/main   # also every released section the base branch already has
//
// Exit codes: 0 every published section is unchanged, 1 the check failed (including an unknown --tag),
// 2 no release tag was found for the default comparison.
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { contentLines, headingProblems, parseSections, releasedProblems, releasedSections, sectionFor, uncarriedLinesMoved } from "./changelog.ts";
import { changelogAt, fileAt, releaseTags, tryGit, versionOfTag } from "./release-git.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface CheckResult {
  readonly tag?: string;
  readonly problems: readonly string[];
  /** Things that are true and worth saying, that are not failures. */
  readonly notes: readonly string[];
  /** The checkout cannot answer at all (no release tag), as opposed to answering with a failure. */
  readonly missingTag: boolean;
}

/** The gate, as a function: the tests call it with a directory and a tag; the CLI calls it on this repository. */
export function checkChangelog(root: string = repoRoot, tag?: string, base?: string): CheckResult {
  const chosen = tag ?? releaseTags(root)[0];
  if (chosen === undefined) {
    return {
      problems: [],
      notes: [],
      missingTag: true,
    };
  }
  if (versionOfTag(chosen) === undefined) {
    return { tag: chosen, problems: [`"${chosen}" is not a release tag: a release is v<x.y.z>`], notes: [], missingTag: false };
  }
  const ref = tryGit(root, ["show-ref", "--verify", "--hash", `refs/tags/${chosen}`]);
  if (ref === undefined) {
    return { tag: chosen, problems: [`release tag ${chosen} is not in this checkout: check its name or run git fetch --tags`], notes: [], missingTag: false };
  }
  const tagged = changelogAt(root, ref);
  if (tagged === undefined) {
    // `v0.1.0` predates CHANGELOG.md: it published no notes, so there is nothing of its own to keep fixed.
    return { tag: chosen, problems: [], notes: [`${chosen} carries no CHANGELOG.md: nothing published to compare`], missingTag: false };
  }
  let current: string;
  try {
    current = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  } catch {
    return { tag: chosen, problems: [`CHANGELOG.md cannot be read in ${root}`], notes: [], missingTag: false };
  }
  const notes: string[] = [];
  const published = releasedSections(tagged);
  if (published.length === 0) {
    notes.push(`${chosen} has no released section (its notes stayed under ## Unreleased), so there is no published text to compare`);
  }
  const tagHasOwnSection = releasedSections(tagged).some((section) => section.version === versionOfTag(chosen));
  if (!tagHasOwnSection) {
    notes.push(`${chosen} has no "## ${versionOfTag(chosen)}" heading; the release section for that version is missing from the tag`);
  }
  const problems = [...releasedProblems(chosen, tagged, current), ...headingProblems(current)];
  if (base !== undefined) problems.push(...baseProblems(root, base, tagged, current, notes));
  return { tag: chosen, problems, notes, missingTag: false };
}

// A push that creates a branch has no previous commit; GitHub reports it as forty zeros.
const NO_COMMIT = /^0+$/;

/** The released sections `base` already carries that the tag does not, held against the working tree. */
export function baseProblems(root: string, base: string, tagged: string, current: string, notes: string[]): readonly string[] {
  if (NO_COMMIT.test(base)) {
    notes.push("no base commit (a new branch): only the tag's sections are compared");
    return [];
  }
  if (tryGit(root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]) === undefined) {
    return [`the base ${base} is not in this checkout: fetch it, or the sections recorded after the tag go unchecked`];
  }
  const baseText = fileAt(root, base, "CHANGELOG.md");
  if (baseText === undefined) return [];
  const published = new Set(releasedSections(tagged).map((section) => section.version!));
  const extra = releasedSections(baseText).filter((section) => !published.has(section.version!));
  if (extra.length > 0) notes.push(`held by ${base} as well, recorded after their tag: ${extra.map((section) => section.version).join(", ")}`);
  // A section recorded after its tag may still give up lines the tag never carried, moved to a newer section
  // (`uncarriedLinesMoved`); the base holds everything else in it.
  const carried = new Set(contentLines(tagged));
  const baseVersions = new Set(releasedSections(baseText).map((section) => section.version!));
  const landed = new Set(
    parseSections(current)
      .filter((section) => section.version === undefined || !baseVersions.has(section.version))
      .flatMap((section) => contentLines(section.text)),
  );
  const held = new Set(published);
  for (const section of extra) {
    const now = sectionFor(current, section.version!);
    if (now === undefined || now.text === section.text) continue;
    const moved = uncarriedLinesMoved(section.text, now.text, carried, landed);
    if (moved === undefined) continue;
    held.add(section.version!);
    notes.push(`${section.version} gives up ${moved.length} line(s) its tag never carried, now under a newer section: ${moved.join(" / ")}`);
  }
  return releasedProblems(base, baseText, current, held);
}

/** The one line a CI log reads first; the detail follows it. */
export function summary(result: CheckResult): string {
  if (result.missingTag) {
    return "no release tag in this checkout: fetch one (git fetch --tags), or pass --tag <tag>";
  }
  if (result.problems.length > 0) {
    return `CHANGELOG.md check failed: ${result.problems.length} problem(s)`;
  }
  return `CHANGELOG.md matches ${result.tag}: every released section is unchanged`;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const tagAt = args.indexOf("--tag");
  const rootAt = args.indexOf("--root");
  const baseAt = args.indexOf("--base");
  const root = rootAt >= 0 ? resolve(args[rootAt + 1] ?? repoRoot) : repoRoot;
  const result = checkChangelog(root, tagAt >= 0 ? args[tagAt + 1] : undefined, baseAt >= 0 ? args[baseAt + 1] : undefined);
  for (const note of result.notes) console.log(`NOTE ${note}`);
  for (const problem of result.problems) console.error(`FAIL ${problem}`);
  if (result.missingTag) console.error(`FAIL ${summary(result)}`);
  console.log(summary(result));
  process.exitCode = result.missingTag ? 2 : result.problems.length > 0 ? 1 : 0;
}
