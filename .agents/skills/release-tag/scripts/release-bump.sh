#!/usr/bin/env bash
# Raise the version everywhere it is written, in one step, and prove it still resolves.
#
#   scripts/release-bump.sh 0.3.0            # root + every workspace + every @pivot/* pin + pnpm-lock.yaml
#   scripts/release-bump.sh 0.3.0 --dry-run  # print what it would change, write nothing
#   scripts/release-bump.sh 0.3.0 --root-only # the root package.json alone
#
# A Pivot release is one tag for the whole tree, so every package it holds carries that version. Two things make a
# hand-written bump fail later: a workspace raised without the `@pivot/*` pins that name it (pnpm then stops linking the
# workspace, asks the registry, and 404s), and a pnpm-lock.yaml left behind (every later `pnpm install --frozen-lockfile`
# refuses). This does all three from one list, in a scratch copy first, so a mistake fails here, one command away from
# the fix, instead of on the prod checkout where it rolls the release back.
#
# The lock is generated and never edited by hand: pnpm rewrites it from the manifests in the scratch copy, and
# `pnpm install --lockfile-only --frozen-lockfile` then proves the two agree. It writes package.json files and
# pnpm-lock.yaml and nothing else, and it changes no external dependency: the fields that move are a version and a pin
# that names a workspace in this tree.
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

// The lock has to be there: a release raises it with the manifests, and a checkout that has none cannot be bumped.
const lockPath = "pnpm-lock.yaml";
// Beside the root manifest, and copied into the scratch tree so pnpm reads the same workspace list and settings.
const settingsFiles = ["pnpm-workspace.yaml", ".npmrc"].filter((name) => existsSync(name));
if (!rootOnly && !settingsFiles.includes("pnpm-workspace.yaml")) {
  console.error("FAIL  pnpm-workspace.yaml is missing: pnpm cannot find this tree's workspaces without it");
  console.error("      nothing was written");
  process.exit(1);
}
if (!rootOnly && !existsSync(lockPath)) {
  console.error(`FAIL  ${lockPath} is missing: a release raises the lock with the manifests`);
  console.error("      run `pnpm install`, commit the lock, and run this again; nothing was written");
  process.exit(1);
}

// The pins worth rewriting: a dependency that names a workspace in this tree. An external package's range is a person's
// decision about that package, not part of a release. `*` is what `pnpm run new` scaffolds and what a wildcard means: it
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

console.log();
// The lock mirrors the root version and the pins inside every importer, and pnpm writes it from the manifests: it is
// regenerated in a scratch copy, proven against those manifests, and only then written here with them.
let regeneratedLock;
if (!rootOnly && !dryRun) {
  const proof = verify();
  if (proof === undefined) process.exit(1);
  regeneratedLock = proof;
}
if (rootOnly) console.log(`same      ${lockPath}  untouched: --root-only raises no pin`);
else if (dryRun) console.log(`would     ${lockPath}  regenerate from the bumped manifests`);
else {
  const before = readFileSync(lockPath, "utf8");
  if (before === regeneratedLock) console.log(`same      ${lockPath}`);
  else {
    console.log(`bump      ${lockPath}  the versions and pins it records`);
    changedFiles += 1;
    planned.push({ path: lockPath, lock: regeneratedLock });
  }
}

if (!dryRun) {
  for (const entry of planned) writeFileSync(entry.path, entry.lock ?? `${JSON.stringify(entry.json, null, 2)}\n`);
}
console.log(`${dryRun ? "would change" : "changed"} ${changedFiles} file(s), ${changedFields} version/pin field(s) to ${version}`);
if (rootOnly) console.log("root only: dependency pins, workspace manifests and pnpm-lock.yaml are untouched");
if (rootOnly) console.log("NOTE  the workspaces stay at their old version: run without --root-only to raise the whole tree");

function verify() {
  console.log("proving it resolves: pnpm install --lockfile-only --frozen-lockfile");
  const scratch = mkdtempSync(join(tmpdir(), "pivot-release-bump-"));
  try {
    for (const { path, json } of packages) {
      const dest = join(scratch, path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, JSON.stringify(json));
    }
    for (const name of [...settingsFiles, lockPath]) {
      if (existsSync(name)) writeFileSync(join(scratch, name), readFileSync(name));
    }
    // `--prefer-offline` keeps a warm store off the network: nothing new is resolved, only the versions and pins that
    // moved, and those name workspaces in this tree.
    const regenerate = spawnSync("pnpm", ["install", "--lockfile-only", "--prefer-offline"], { cwd: scratch, encoding: "utf8" });
    if (regenerate.status !== 0) return failed("pnpm install --lockfile-only failed", regenerate);
    const prove = spawnSync("pnpm", ["install", "--lockfile-only", "--frozen-lockfile"], { cwd: scratch, encoding: "utf8" });
    if (prove.status !== 0) return failed("the regenerated pnpm-lock.yaml does not match the bumped manifests", prove);
    console.log("ok    pnpm resolves every workspace from the regenerated lock");
    return readFileSync(join(scratch, lockPath), "utf8");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function failed(what, result) {
  console.error(`FAIL  ${what}:`);
  const detail = result.error?.message ?? `${result.stdout ?? ""}${result.stderr ?? ""}`;
  for (const line of detail.split("\n").filter((line) => line.trim() !== "").slice(0, 12)) console.error(`      ${line}`);
  return undefined;
}
NODE

if [[ "$dry_run" == 1 ]]; then
  echo "dry run: nothing written; run again without --dry-run to apply"
  exit 0
fi

echo "next: pnpm run check:changed, then the CHANGELOG entry, the commit and the tag (see SKILL.md)"
