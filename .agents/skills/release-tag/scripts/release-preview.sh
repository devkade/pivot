#!/usr/bin/env bash
# Read-only: what a release would be. Prints the last release tag, the commits since it, the unreleased CHANGELOG
# section, whether this checkout can be released from, the package.json versions and the internal pins between the
# workspaces, and the bump the CHANGELOG argues for. Writes nothing; run it from anywhere.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$repo"

# This checkout is a bare repository with a worktree, where plain `git status` and `git describe` fail with
# "this operation must be run in a work tree". Every read goes through here.
bare="$(git rev-parse --is-bare-repository)"
gitq() { if [[ "$bare" == true ]]; then git --work-tree="$repo" "$@"; else git "$@"; fi; }

fails=0
fail() { echo "FAIL  $*"; fails=$((fails + 1)); }

echo "# Release preview"
echo

echo "## Checkout"
echo "path      $repo"
echo "bare      $bare"
echo "branch    $(gitq rev-parse --abbrev-ref HEAD)"
echo "HEAD      $(gitq rev-parse --short HEAD) $(gitq log -1 --format=%s)"
if described="$(gitq describe --tags --match 'v[0-9]*' --long 2>/dev/null)"; then
  echo "describe  $described"
else
  echo "describe  no release tag reaches HEAD"
fi
dirty="$(gitq status --porcelain)"
dirty_count="$(printf '%s' "$dirty" | grep -c . || true)"
echo "dirty     $dirty_count file(s)"
printf '%s\n' "$dirty" | head -10 | sed 's/^/          /'
echo

echo "## Last release"
tag="$(gitq tag -l 'v[0-9]*' --sort=-v:refname | head -1)"
if [[ -z "$tag" ]]; then
  echo "no release tag yet: the first release is v0.1.0"
  tag_commit=""
else
  tag_commit="$(gitq rev-parse --verify --quiet "refs/tags/$tag^{}" || true)"
  kind="$(git cat-file -t "$tag" 2>/dev/null || echo "?")"
  echo "tag       $tag  ($kind; $(gitq log -1 --format=%cs "$tag"))"
  echo "commit    ${tag_commit:0:12} $(gitq log -1 --format=%s "$tag_commit")"
  tag_subject="$(git tag -l --format='%(contents:subject)' "$tag")"
  echo "message   ${tag_subject:-<none: a lightweight tag carries no message>}"
  read -r behind ahead < <(gitq rev-list --left-right --count "$tag...HEAD")
  echo "distance  ${ahead} commit(s) after $tag, ${behind} before it"
  if [[ "$behind" != 0 && "$ahead" != 0 ]]; then
    fail "HEAD and $tag have diverged (${ahead} after, ${behind} before): bring $tag into this tree before releasing"
  elif [[ "$behind" != 0 ]]; then
    fail "HEAD is ${behind} commit(s) behind $tag: this tree does not hold the last release, bring $tag in first"
  fi
  echo "commits since $tag:"
  gitq log --oneline --no-decorate "$tag..HEAD" | head -30 | sed 's/^/          /'
  count="$(gitq rev-list --count "$tag..HEAD")"
  if [[ "$count" == 0 ]]; then fail "no commits since $tag: there is nothing to release"; fi
  if [[ "$count" -gt 30 ]]; then echo "          … and $((count - 30)) more"; fi
fi
echo

echo "## Unreleased"
unreleased="$(awk '/^## Unreleased/{f=1;next} f&&/^## /{exit} f' CHANGELOG.md)"
if [[ -z "${unreleased//[[:space:]]/}" ]]; then
  echo "notes     draft from the commits above when preparing the release"
else
  bullets="$(printf '%s\n' "$unreleased" | grep -c '^- ' || true)"
  headings="$(printf '%s\n' "$unreleased" | grep -E '^### ' | sed 's/^### //' | paste -sd, -)"
  echo "bullets   $bullets"
  echo "sections  ${headings:-none}"
  printf '%s\n' "$unreleased" | grep '^- ' | cut -c1-160 | sed 's/^/          /'
fi
echo

echo "## Versions"
node --input-type=commonjs <<'NODE'
const { readFileSync, readdirSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const files = ["package.json"];
for (const dir of ["packages", "extensions"]) {
  if (!existsSync(dir)) continue;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name, "package.json");
    if (existsSync(path)) files.push(path);
  }
}
const packages = files.map((path) => ({ path, json: JSON.parse(readFileSync(path, "utf8")) }));
const byName = new Map(packages.map((entry) => [entry.json.name, entry.json.version]));
for (const { path, json } of packages) {
  console.log(`version   ${String(json.version).padEnd(10)} ${path}  ${json.name}`);
}
console.log("pins:");
let mismatched = 0;
for (const { path, json } of packages) {
  for (const [name, pin] of Object.entries({ ...(json.dependencies ?? {}), ...(json.devDependencies ?? {}) })) {
    if (!name.startsWith("@pivot/")) continue;
    const actual = byName.get(name);
    // Only a `workspace:` spec that names no version is linked whatever version the workspace carries. A bare `*` or a
    // bare version is a registry range: without `linkWorkspacePackages`, pnpm asks npm for a private package and stops.
    const spec = pin.startsWith("workspace:") ? pin.slice("workspace:".length) : undefined;
    const ok = spec === "*" || spec === "^" || spec === "~" || spec === actual;
    if (!ok) mismatched += 1;
    console.log(`          ${ok ? "ok  " : "STALE"} ${path}  ${name}@${pin} (workspace is ${actual ?? "missing"})`);
  }
}
console.log(`internal pins: ${mismatched} stale`);
// One tag names one version for the whole tree, so a workspace left behind is drift: `pnpm run new` scaffolds `0.0.0`.
const rootVersion = packages.find((entry) => entry.path === "package.json").json.version;
const drifted = packages.filter((entry) => entry.path !== "package.json" && entry.json.version !== rootVersion);
console.log(
  drifted.length === 0
    ? `versions: the whole tree is at ${rootVersion}`
    : `versions: ${drifted.length} package(s) not at the root's ${rootVersion}: ${drifted.map((entry) => `${entry.json.name}@${entry.json.version}`).join(", ")}`,
);
NODE
echo

echo "## Root version against the last tag"
root_version="$(node -e 'try{console.log(JSON.parse(require("node:fs").readFileSync("package.json","utf8")).version ?? "")}catch{console.log("")}')"
echo "root      ${root_version:-<none>}"
if [[ -z "$tag" ]]; then
  echo "ok        no release tag yet: the first release sets both"
elif [[ "v$root_version" == "$tag" ]]; then
  echo "ok        the root version names the last release tag"
elif [[ "$root_version" == "0.0.0" ]]; then
  echo "NOTE      root package.json still says 0.0.0 while $tag is released: v0.1.0 shipped that way, and a release now"
  echo "          raises it with scripts/release-bump.sh"
else
  echo "NOTE      root package.json says $root_version, the last release tag is $tag: the release commit raises both"
fi
echo

echo "## Suggested bump"
if [[ -z "$tag" ]]; then
  echo "next      v0.1.0 (the first release)"
else
  base="${tag#v}"
  major="${base%%.*}"
  rest="${base#*.}"
  minor="${rest%%.*}"
  patch="${rest#*.}"
  if printf '%s\n' "$unreleased" | grep -qE '^### (Added|Changed|Removed)'; then
    echo "next      v${major}.$((minor + 1)).0  (minor)"
    echo "reason    the unreleased section has Added/Changed lines: new behaviour a person can see"
  elif [[ -n "${unreleased//[[:space:]]/}" ]]; then
    echo "next      v${major}.${minor}.$((patch + 1))  (patch)"
    echo "reason    the unreleased section holds only fixes, wording, docs or verification"
  else
    if [[ "$count" -gt 0 ]]; then
      echo "next      choose minor or patch from the commits above"
      echo "reason    draft the release notes before choosing the bump"
    else
      echo "next      nothing to release"
    fi
  fi
fi
echo

echo "## Readiness"
[[ "$dirty_count" == 0 ]] || echo "NOTE  this tree has uncommitted changes; a release tags a commit, not a working tree"
if [[ -n "$tag" ]]; then
  if gitq merge-base --is-ancestor "$tag" HEAD; then
    echo "ok    HEAD holds $tag"
  else
    fail "HEAD does not hold $tag"
  fi
  if gitq show-ref --verify --quiet "refs/remotes/origin/$tag"; then
    echo "ok    $tag is on origin"
  else
    echo "NOTE  origin/$tag is not fetched here; deploy.sh fetches tags itself and needs the tag pushed"
  fi
fi
if [[ -f scripts/deploy.sh ]]; then echo "ok    scripts/deploy.sh is here"; else fail "no scripts/deploy.sh: this is not a Pivot checkout"; fi
if [[ -d node_modules/.pnpm ]]; then echo "ok    node_modules is here (pnpm run check can run)"; else echo "NOTE  no node_modules here: run pnpm install --frozen-lockfile before the gate"; fi
echo
if [[ "$fails" -gt 0 ]]; then
  echo "RESULT  ${fails} problem(s) to settle before a release"
  exit 1
fi
echo "RESULT  ready to propose a release"
