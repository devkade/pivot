#!/usr/bin/env node
// One release's section of CHANGELOG.md, printed or written to a file: the text a release is announced with.
//
// pi extracts its release notes the same way (`scripts/release-notes.mjs extract`) because a hand-written announcement
// drifts from the file a person reads: the section is what the release says it changed, and it is already written and
// reviewed in the release commit. Here the notes go to the Discord thread (`release-tag` skill, step 6) and, when a
// person wants them, to a file.
//
//   node scripts/release-notes.ts --version 0.3.0            # the section in CHANGELOG.md as the tree has it
//   node scripts/release-notes.ts --tag v0.3.0               # the same, read from the tag (the release of record)
//   node scripts/release-notes.ts --tag v0.3.0 --out notes.md
//   node scripts/release-notes.ts --version 0.3.0 --body      # the lines under the heading, without it
//
// Reading from a tag is the honest choice for notes about a release that already happened: a local edit between the tag
// and now cannot change what it says. Reading the working tree is for step 3 of the release, before the tag exists.
//
// Exit codes: 0 the section was found, 1 it was not (the message lists the versions the file does hold), 2 the tag is
// not in this checkout.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { releasedSections } from "./changelog.ts";
import { changelogAt, releaseTags, versionOfTag } from "./release-git.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface Notes {
  readonly version?: string;
  readonly source?: string;
  readonly text?: string;
  readonly failure?: string;
  readonly missingTag?: boolean;
}

/** The notes for one version, from the tag that released it or from the working tree. */
export function releaseNotes(root: string, options: { readonly version?: string; readonly tag?: string; readonly body?: boolean } = {}): Notes {
  const read = readChangelog(root, options);
  if ("failure" in read) return read.failure;
  const { version, source, changelog } = read;
  const section = releasedSections(changelog).find((entry) => entry.version === version);
  if (section === undefined) {
    const known = releasedSections(changelog).map((entry) => entry.version).join(", ") || "none";
    return { version, source, missingTag: false, failure: `${source} has no "## ${version} — <date>" section; it has ${known}` };
  }
  const text = options.body === true ? section.body.split("\n").slice(1).join("\n").trim() : section.body.trim();
  return { version, source, text };
}

type Read = { readonly version: string; readonly source: string; readonly changelog: string } | { readonly failure: Notes };

/** The changelog to read and the version to find in it: the tag's own file, or the working tree's. */
function readChangelog(root: string, options: { readonly version?: string; readonly tag?: string }): Read {
  const tag = options.tag;
  if (tag !== undefined) {
    const version = options.version ?? versionOfTag(tag);
    if (version === undefined) return { failure: { source: tag, missingTag: true, failure: `"${tag}" is not a release tag: a release is v<x.y.z>` } };
    const changelog = changelogAt(root, tag);
    if (changelog === undefined) {
      return { failure: { version, source: tag, missingTag: true, failure: `${tag} carries no CHANGELOG.md in this checkout (git fetch --tags)` } };
    }
    return { version, source: tag, changelog };
  }
  const source = "CHANGELOG.md";
  const newest = releaseTags(root)[0];
  const version = options.version ?? (newest === undefined ? undefined : versionOfTag(newest));
  if (version === undefined) return { failure: { source, missingTag: true, failure: "no release tag and no --version: nothing names the release to print" } };
  try {
    return { version, source, changelog: readFileSync(resolve(root, "CHANGELOG.md"), "utf8") };
  } catch {
    return { failure: { version, source, missingTag: false, failure: `CHANGELOG.md cannot be read in ${root}` } };
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const at = (name: string): string | undefined => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const root = at("--root") !== undefined ? resolve(at("--root")!) : repoRoot;
  const notes = releaseNotes(root, {
    version: at("--version"),
    tag: at("--tag"),
    body: args.includes("--body"),
  });
  if (notes.text === undefined) {
    console.error(`FAIL ${notes.failure}`);
    process.exitCode = notes.missingTag === true ? 2 : 1;
  } else {
    const out = at("--out");
    if (out === undefined) {
      process.stdout.write(`${notes.text}\n`);
    } else {
      writeFileSync(resolve(out), `${notes.text}\n`);
      console.log(`wrote ${resolve(out)} (${notes.text.split("\n").length} lines, ${notes.version} from ${notes.source})`);
    }
  }
}
