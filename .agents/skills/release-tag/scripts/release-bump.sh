#!/usr/bin/env bash
# Raise the version everywhere it is written, in one step, and prove the lock still matches.
#
#   scripts/release-bump.sh 0.3.0            # root + every workspace version, proven against pnpm-lock.yaml
#   scripts/release-bump.sh 0.3.0 --dry-run  # print what it would change, write nothing
#   scripts/release-bump.sh 0.3.0 --root-only # the root package.json alone
#
# A Pivot release is one tag for the whole tree, so every package it holds carries that version. The `@pivot/*`
# dependencies say `workspace:*` (`CODING_STANDARD.md`), which pnpm links to this tree's package at any version, so a
# version raised here can never leave a pin behind and there is no pin to rewrite. That leaves two places the number
# lands: the `version` of the root `package.json` and of every workspace, and nothing else. `pnpm-lock.yaml` records no
# version, so the lock is not rewritten either; it is proven instead, in a scratch copy of the bumped manifests, before
# anything here is written. A mistake fails here, one command away from the fix, instead of on the prod checkout where
# it rolls the release back.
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

// --root-only: the root `package.json` alone, the one package nothing in the tree depends on.
const targets = rootOnly ? packages.filter((entry) => entry.dir === "") : packages;

// The lock has to be there: a release proves it against the bumped manifests, and a checkout that has none cannot be
// bumped. `pnpm-workspace.yaml` is beside it, and copied into the scratch tree so pnpm reads the same workspace list
// and settings.
const lockPath = "pnpm-lock.yaml";
const settingsFiles = ["pnpm-workspace.yaml", ".npmrc"].filter((name) => existsSync(name));
if (!rootOnly && !settingsFiles.includes("pnpm-workspace.yaml")) {
  console.error("FAIL  pnpm-workspace.yaml is missing: pnpm cannot find this tree's workspaces without it");
  console.error("      nothing was written");
  process.exit(1);
}
if (!rootOnly && !existsSync(lockPath)) {
  console.error(`FAIL  ${lockPath} is missing: a release proves the lock against its own manifests`);
  console.error("      run `pnpm install`, commit the lock, and run this again; nothing was written");
  process.exit(1);
}

const planned = [];
for (const { path, json } of targets) {
  if (json.version === version) {
    console.log(`same      ${path}  ${json.version}`);
    continue;
  }
  console.log(`bump      ${path}  ${json.version} -> ${version}`);
  json.version = version;
  planned.push({ path, json });
}

console.log();
if (rootOnly) {
  console.log(`same      ${lockPath}  untouched: --root-only raises no workspace`);
} else {
  // The proof: the lock in this working tree, unchanged, against the bumped manifests. It records no workspace version,
  // so a bump that merely raises numbers passes here and writes nothing; a manifest or a lock that disagree fails.
  if (!prove()) process.exit(1);
  console.log(`same      ${lockPath}  it records no workspace version, so raising one leaves it as it is`);
}

if (!dryRun) {
  for (const entry of planned) writeFileSync(entry.path, `${JSON.stringify(entry.json, null, 2)}\n`);
}
console.log(`${dryRun ? "would change" : "changed"} ${planned.length} file(s) to ${version}`);
if (rootOnly) console.log("root only: workspace manifests and pnpm-lock.yaml are untouched");
if (rootOnly) console.log("NOTE  the workspaces stay at their old version: run without --root-only to raise the whole tree");

function prove() {
  console.log("proving the lock: pnpm install --lockfile-only --frozen-lockfile against the bumped manifests");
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
    // `--prefer-offline` keeps a warm store off the network: nothing new is resolved, only versions raised.
    const result = spawnSync("pnpm", ["install", "--lockfile-only", "--frozen-lockfile", "--prefer-offline"], { cwd: scratch, encoding: "utf8" });
    const detail = result.error?.message ?? `${result.stdout ?? ""}${result.stderr ?? ""}`;
    if (result.status !== 0) {
      failed("the working tree's pnpm-lock.yaml does not match the bumped manifests", detail);
      // Only an outdated lock has that fix; a missing pnpm or a network failure does not.
      if (detail.includes("ERR_PNPM_OUTDATED_LOCKFILE")) console.error("      run `pnpm install`, commit the lock, and run this again");
      else console.error("      nothing was written");
      return false;
    }
    console.log("ok    the working tree's lock matches the bumped manifests");
    return true;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function failed(what, detail) {
  console.error(`FAIL  ${what}:`);
  for (const line of detail.split("\n").filter((line) => line.trim() !== "").slice(0, 12)) console.error(`      ${line}`);
}
NODE

if [[ "$dry_run" == 1 ]]; then
  echo "dry run: nothing written; run again without --dry-run to apply"
  exit 0
fi

echo "next: pnpm run check:changed, then the CHANGELOG entry, the commit and the tag (see SKILL.md)"
