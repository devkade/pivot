#!/usr/bin/env node
// What a release tag has to be, checked on the tag itself: the gate the tag-triggered workflow
// (`.github/workflows/release.yml`) runs before the suite, and the one `scripts/deploy.sh`'s checkout is about to run.
//
// The tag is `vX.Y.Z` and is in the checkout, then three things are asserted in this order, because each is cheap and
// each makes the next one meaningful:
//
//   1. every `package.json` at that tag — the root and each workspace — says `X.Y.Z`, and every `@pivot/*` pin links
//      this tree (`workspace:*`) rather than a registry version. This is the promise `scripts/release-bump.sh` makes,
//      checked from the other side: a tag cut from a tree that was never raised is a release that says two numbers, and
//      a pin that names a version is a deploy that stops on a registry 404 once the workspaces stop matching it;
//   2. CHANGELOG.md at the tag carries `## X.Y.Z — <date>` in the one heading form, with a body under it. `v0.2.0` is
//      the tag that did not (its notes stayed under `## Unreleased`), and this is the check that would have said so;
//   3. the sections the *previous* release published are unchanged in this tag: the release commit adds its own
//      section and leaves the older ones exactly as they were.
//
//   node scripts/check-release.ts                 # the tag checked out here (HEAD's tag, or --tag)
//   node scripts/check-release.ts --tag v0.3.0
//   node scripts/check-release.ts --tag v0.3.0 --json   # the same result, for a script
//
// Exit codes: 0 the tag is a release, 1 it is not, 2 the tag is not in this checkout (fetch it).
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RELEASE_HEADING_FORM, compareVersions, headingProblems, notAReleaseTag, releasedProblems, releasedSections } from "../changelog.ts";
import { changelogAt, fileAt, manifestsAt, releaseTags, tryGit, versionAt, versionOfTag } from "../release-git.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

interface ReleaseCheck {
  readonly tag?: string;
  readonly problems: readonly string[];
  readonly notes: readonly string[];
  /** The tag is not in this checkout at all; no check can run. */
  readonly missingTag: boolean;
}

const DEP_SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

/** Every check a release tag has to pass, as a function so the tests can run it against a fixture repository. */
export function checkRelease(root: string = repoRoot, tag?: string): ReleaseCheck {
  // Without --tag, the tag under test is the one this checkout is on; a detached deploy checkout has exactly one.
  const chosen = tag ?? pointingTag(root) ?? releaseTags(root)[0];
  if (chosen === undefined) return { problems: [], notes: [], missingTag: true };
  const version = versionOfTag(chosen);
  if (version === undefined) {
    return { tag: chosen, problems: [notAReleaseTag(chosen)], notes: [], missingTag: false };
  }
  // The gate reads the tag's own tree; a tag this checkout does not carry can answer nothing.
  if (fileAt(root, chosen, "package.json") === undefined) return { tag: chosen, problems: [], notes: [], missingTag: true };
  const problems: string[] = [];
  const notes: string[] = [];
  versionProblems(root, chosen, version, problems, notes);
  subjectNote(root, chosen, notes);
  changelogProblems(root, chosen, version, problems, notes);
  return { tag: chosen, problems, notes, missingTag: false };
}

/** 1. The versions. A release raises all of them together (`scripts/release-bump.sh`), so all of them say the tag. */
function versionProblems(root: string, tag: string, version: string, problems: string[], notes: string[]): void {
  const manifests = manifestsAt(root, tag);
  const rootVersion = versionAt(root, tag);
  const exactPinLinks = exactPinLinksWorkspace(root, tag);
  const before = problems.length;
  if (rootVersion !== version) problems.push(`package.json at ${tag} says ${rootVersion ?? "no version"}, the tag says ${version}`);
  const workspaceNames = new Set(manifests.map((manifest) => manifest.name).filter((name): name is string => name !== undefined));
  for (const manifest of manifests) {
    const isRoot = manifest.path === "package.json";
    if (!isRoot && manifest.version !== undefined && manifest.version !== version) {
      problems.push(`${manifest.path} at ${tag} says ${manifest.version}, the tag says ${version}`);
    }
    // The root carries internal pins too (`@pivot/extension-api` and `@pivot/host` in its devDependencies), so it is
    // read like every workspace: a pin left behind anywhere is the same 404.
    for (const section of DEP_SECTIONS) {
      for (const [name, pin] of Object.entries(manifest[section] ?? {})) {
        // An external package's range is a person's decision about that package, not part of a release; a `@pivot/*`
        // name this tree does not hold is a typo that stops the install, so it is reported rather than skipped.
        if (!name.startsWith("@pivot/")) continue;
        if (!workspaceNames.has(name)) {
          problems.push(`${manifest.path} at ${tag} depends on ${name}, which is not a package in this tree`);
          continue;
        }
        if (isLinkedPin(pin, version) || (exactPinLinks && pin === version)) continue;
        if (pin === version) {
          problems.push(`${manifest.path} at ${tag} pins ${name}@${pin}; this pnpm workspace links internal packages with workspace:*`);
          continue;
        }
        problems.push(`${manifest.path} at ${tag} pins ${name}@${pin}; the tag's version is ${version}`);
      }
    }
  }
  if (problems.length === before) notes.push(`versions: the root and ${manifests.length - 1} workspace(s) say ${version}`);
}

// The tag's commit subject is the label a person reads in `git log --oneline` (`Release v0.3.0`), and the rule the
// history did not always follow: v0.1.0 and v0.2.0 were cut from ordinary commits. It is a note, not a failure —
// a tag cannot be changed once pushed, so a rule that failed here would only be a rule nobody can satisfy.
function subjectNote(root: string, tag: string, notes: string[]): void {
  const subject = tryGit(root, ["log", "-1", "--format=%s", `${tag}^{}`]);
  if (subject !== undefined && subject !== `Release ${tag}`) notes.push(`the tag's commit subject is "${subject}"; the rule is "Release ${tag}"`);
}

/** 2 and 3. The CHANGELOG's own section in the one heading form, and the previous release's sections unchanged. */
function changelogProblems(root: string, tag: string, version: string, problems: string[], notes: string[]): void {
  const changelog = changelogAt(root, tag);
  if (changelog === undefined) {
    problems.push(`${tag} carries no CHANGELOG.md: a release records what it changed for a person`);
    return;
  }
  problems.push(...headingProblems(changelog));
  const section = releasedSections(changelog).find((entry) => entry.version === version);
  if (section === undefined) {
    problems.push(`CHANGELOG.md at ${tag} has no "## ${version} — <date>" section; a release is ${RELEASE_HEADING_FORM}`);
  } else if (section.body.split("\n").slice(1).join("").trim() === "") {
    problems.push(`the ${version} section at ${tag} is empty: it says nothing about the release`);
  }
  const previousTag = previousRelease(root, tag);
  const previousChangelog = previousTag === undefined ? undefined : changelogAt(root, previousTag);
  if (previousTag === undefined) notes.push("the first release tag: there is no earlier release to hold unchanged");
  else if (previousChangelog === undefined) notes.push(`${previousTag} carries no CHANGELOG.md: there is no earlier published text to hold`);
  else problems.push(...releasedProblems(previousTag, previousChangelog, changelog));
}

/**
 * True when pnpm resolves this pin to a package in this tree and never to the registry: a `workspace:` spec that names
 * no version, which links the workspace at whatever version it carries, or one that names this tag's own. A bare `*`
 * or a bare version is a registry range: pnpm asks npm for `@pivot/core@*` and stops, because every workspace package
 * here is private and unpublished (measured on pnpm 11.8.0 with no `linkWorkspacePackages`).
 */
export function isLinkedPin(pin: string, version: string): boolean {
  const spec = pin.startsWith("workspace:") ? pin.slice("workspace:".length) : undefined;
  return spec === "*" || spec === "^" || spec === "~" || spec === version;
}

/**
 * Whether a bare exact pin resolved to this tree at `tag`. The npm-era tags carried no workspace file, and the tags cut
 * while `linkWorkspacePackages: true` was set (v0.3.0 and v0.3.1) let a bare version link. The pnpm workspace contract
 * this tree now uses has the file without that setting, where `@pivot/core@0.3.2` is a registry range, never a link.
 */
function exactPinLinksWorkspace(root: string, tag: string): boolean {
  const workspace = fileAt(root, tag, "pnpm-workspace.yaml");
  if (workspace === undefined) return true;
  return /^\s*linkWorkspacePackages:\s*true\s*$/m.test(workspace);
}

/** The release tag immediately older than `tag`, or undefined when this is the first release. */
export function previousRelease(root: string, tag: string): string | undefined {
  const version = versionOfTag(tag);
  if (version === undefined) return undefined;
  const older = releaseTags(root)
    .filter((candidate) => versionOfTag(candidate) !== undefined && candidate !== tag)
    .filter((candidate) => compareVersions(versionOfTag(candidate)!, version) < 0);
  // `releaseTags` is newest first, so the head of this list is the immediate predecessor.
  return older[0];
}

/** The release tag this checkout is on, when it is on one: a deploy's detached checkout, or HEAD at a release commit. */
function pointingTag(root: string): string | undefined {
  const at = (tryGit(root, ["tag", "--points-at", "HEAD"]) ?? "").split("\n").filter((tag) => versionOfTag(tag) !== undefined);
  // More than one release tag on one commit is a mistake no check can fix; `releaseTags` order picks the newest.
  return releaseTags(root).find((tag) => at.includes(tag));
}

export function summary(result: ReleaseCheck): string {
  if (result.missingTag) return "the tag is not in this checkout: fetch it (git fetch --tags) or pass --tag <tag>";
  if (result.problems.length > 0) return `${result.tag} is not a release: ${result.problems.length} problem(s)`;
  return `${result.tag} is a release: the versions, the CHANGELOG heading and the sections before it all agree`;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const tagAt = args.indexOf("--tag");
  const rootAt = args.indexOf("--root");
  const json = args.includes("--json");
  const result = checkRelease(rootAt >= 0 ? resolve(args[rootAt + 1] ?? repoRoot) : repoRoot, tagAt >= 0 ? args[tagAt + 1] : undefined);
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const note of result.notes) console.log(`NOTE ${note}`);
    for (const problem of result.problems) console.error(`FAIL ${problem}`);
    if (result.missingTag) console.error(`FAIL ${summary(result)}`);
    console.log(summary(result));
  }
  process.exitCode = result.missingTag ? 2 : result.problems.length > 0 ? 1 : 0;
}
