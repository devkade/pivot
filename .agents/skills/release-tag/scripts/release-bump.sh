#!/usr/bin/env bash
# Raise the version everywhere it is written, in one step, and prove it still resolves.
#
#   scripts/release-bump.sh 0.3.0            # root + every workspace + every @pivot/* pin + package-lock.json
#   scripts/release-bump.sh 0.3.0 --dry-run  # print what it would change, write nothing
#   scripts/release-bump.sh 0.3.0 --root-only # the root package.json alone
#
# A Pivot release is one tag for the whole tree, so every package it holds carries that version. Two things make a
# hand-written bump fail later: a workspace raised without the `@pivot/*` pins that name it (npm then stops reading the
# workspace, asks the registry, and 404s), and a package-lock.json left behind. This does all three from one list, then
# runs `npm ci --dry-run` — the same resolution scripts/deploy.sh's `npm ci` performs — so a mistake fails here, one
# command away from the fix, instead of on the prod checkout where it rolls the release back.
#
# It writes package.json files and package-lock.json and nothing else, and it changes no external dependency: the only
# fields that move are a version and a pin that names a workspace in this tree. npm checks a scratch copy before any
# manifest in the working tree is written.
set -euo pipefail

usage() { echo "usage: scripts/release-bump.sh <version> [--dry-run] [--root-only]" >&2; exit 2; }

version=""
dry_run=0
root_only=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=1 ;;
    --root-only) root_only=1 ;;
    -h|--help) usage ;;
    -*) echo "unknown option: $arg" >&2; usage ;;
    *) [[ -z "$version" ]] || usage; version="$arg" ;;
  esac
done
[[ -n "$version" ]] || usage

# The version is what the tag says without its `v`: the skill names the tag `v<version>`.
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "refusing: '$version' is not x.y.z (no 'v', no pre-release suffix)" >&2
  exit 2
fi

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$repo"

VERSION="$version" DRY_RUN="$dry_run" ROOT_ONLY="$root_only" node --input-type=commonjs <<'NODE'
const { spawnSync } = require("node:child_process");
const { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");

const version = process.env.VERSION;
const dryRun = process.env.DRY_RUN === "1";
const rootOnly = process.env.ROOT_ONLY === "1";
const DEP_SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

const workspaceDirs = [];
for (const dir of ["packages", "extensions"]) {
  if (!existsSync(dir)) continue;
  for (const name of readdirSync(dir).sort()) {
    if (existsSync(join(dir, name, "package.json"))) workspaceDirs.push(`${dir}/${name}`);
  }
}
const files = ["package.json", ...workspaceDirs.map((dir) => `${dir}/package.json`)];
const packages = files.map((path) => ({
  path,
  dir: path === "package.json" ? "" : path.replace(/\/package\.json$/, ""),
  json: JSON.parse(readFileSync(path, "utf8")),
}));
const workspaceNames = new Set(packages.map((entry) => entry.json.name));

// --root-only: the root `package.json` alone, the one package nothing in the tree depends on, so no pin can go stale.
const targets = rootOnly ? packages.filter((entry) => entry.dir === "") : packages;

const lockPath = "package-lock.json";
const lock = !rootOnly ? JSON.parse(readFileSync(lockPath, "utf8")) : undefined;

// The lock has to know every workspace it is asked to raise, or `npm ci` stops with EUSAGE before reading a version.
if (lock !== undefined) {
  const missing = ["", ...workspaceDirs].filter((dir) => lock.packages[dir] === undefined).map((dir) => dir || "the root package");
  if (missing.length > 0) {
    console.error(`FAIL  package-lock.json has no entry for ${missing.join(", ")}`);
    console.error("      run `npm install --package-lock-only`, commit the lock, and run this again; nothing was written");
    process.exit(1);
  }
}

// The pins worth rewriting: a dependency that names a workspace in this tree. An external package's range is a person's
// decision about that package, not part of a release. `*` is what `npm run new` scaffolds and what a wildcard means: it
// resolves to the workspace at any version, so it can never go stale and is left as it is.
const pinSites = (json) =>
  DEP_SECTIONS.flatMap((section) =>
    Object.keys(json[section] ?? {})
      .filter((name) => workspaceNames.has(name) && json[section][name] !== "*")
      .map((name) => [section, name]),
  );

let changedFiles = 0;
let changedFields = 0;
const planned = [];

for (const { path, json } of targets) {
  const wasVersion = json.version;
  const pins = [];
  for (const [section, name] of rootOnly ? [] : pinSites(json)) {
    if (json[section][name] === version) continue;
    pins.push([section, name, json[section][name]]);
  }
  if (wasVersion === version && pins.length === 0) {
    console.log(`same      ${path}  ${json.version}`);
    continue;
  }
  changedFiles += 1;
  changedFields += (wasVersion === version ? 0 : 1) + pins.length;
  console.log(`bump      ${path}  ${wasVersion} -> ${version}`);
  for (const [section, name, was] of pins) console.log(`          ${section}.${name}  ${was} -> ${version}`);
  json.version = version;
  for (const [section, name] of pins) json[section][name] = version;
  planned.push({ path, json });
}

// package-lock.json mirrors all three: the root version, one entry per workspace, and the pins inside those entries. It
// is rebuilt from the package.json files above, so the two cannot disagree after this step.
if (lock !== undefined) {
  let lockChanges = 0;
  if (lock.version !== version) { lock.version = version; lockChanges += 1; }
  for (const { dir, json } of packages) {
    const entry = lock.packages[dir];
    if (entry === undefined) continue;
    if (entry.version !== version) { entry.version = version; lockChanges += 1; }
    for (const section of DEP_SECTIONS) {
      for (const [name, range] of Object.entries(json[section] ?? {})) {
        if (entry[section]?.[name] === range) continue;
        (entry[section] ??= {})[name] = range;
        lockChanges += 1;
      }
    }
  }
  if (lockChanges === 0) {
    console.log(`same      ${lockPath}`);
  } else {
    console.log(`bump      ${lockPath}  ${lockChanges} version/pin line(s)`);
    changedFiles += 1;
    planned.push({ path: lockPath, json: lock });
  }
}

console.log();
if (!dryRun) {
  // npm must check the planned manifests, not the old files or a half-written checkout.
  if (!verify()) process.exit(1);
  for (const { path, json } of planned) writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`);
}
console.log(`${dryRun ? "would change" : "changed"} ${changedFiles} file(s), ${changedFields} version/pin field(s) to ${version}`);
if (rootOnly) console.log("root only: dependency pins, workspace manifests and package-lock.json are untouched");
if (rootOnly) console.log("NOTE  the workspaces stay at their old version: run without --root-only to raise the whole tree");

function verify() {
  console.log("proving it resolves: npm ci --dry-run");
  const scratch = mkdtempSync(join(tmpdir(), "pivot-release-bump-"));
  try {
    for (const { path, json } of packages) {
      const dest = join(scratch, path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, JSON.stringify(json));
    }
    if (lock !== undefined) writeFileSync(join(scratch, lockPath), JSON.stringify(lock));
    else if (existsSync(lockPath)) writeFileSync(join(scratch, lockPath), readFileSync(lockPath));
    if (existsSync(".npmrc")) writeFileSync(join(scratch, ".npmrc"), readFileSync(".npmrc"));

    const result = spawnSync("npm", ["ci", "--dry-run", "--ignore-scripts"], { cwd: scratch, encoding: "utf8" });
    if (result.status !== 0) {
      console.error("FAIL  npm ci --dry-run failed:");
      const detail = result.error?.message ?? `${result.stdout ?? ""}${result.stderr ?? ""}`;
      for (const line of detail.split("\n").filter((line) => line && !line.startsWith("npm warn")).slice(0, 12)) {
        console.error(`      ${line}`);
      }
      return false;
    }
    console.log("ok    npm ci --dry-run resolves every workspace");
    return true;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
NODE

if [[ "$dry_run" == 1 ]]; then
  echo "dry run: nothing written; run again without --dry-run to apply"
  exit 0
fi

echo "next: npm run check:changed, then the CHANGELOG entry, the commit and the tag (see SKILL.md)"
