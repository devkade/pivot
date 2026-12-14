#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [tag, output, ...rest] = process.argv.slice(2);
if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag) || !output || rest.length) {
  console.error("usage: node scripts/build-release.mjs <vX.Y.Z> <new-output-directory>");
  process.exit(2);
}

const ref = `refs/tags/${tag}`;
const oid = execFileSync("git", ["rev-parse", "--verify", ref], { encoding: "utf8" }).trim();
const commit = execFileSync("git", ["rev-parse", "--verify", `${oid}^{commit}`], { encoding: "utf8" }).trim();
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const dir = resolve(output);
mkdirSync(dir, { mode: 0o700 });
const archive = join(dir, "pivot-runtime.tar.gz");

// The console page is built from the tagged tree, in a scratch copy of it with its own install, so the release carries
// what that tag builds to and not what a working tree happens to hold. The install keeps the page's build tools, which
// are devDependencies: pnpm installs them unless `--prod` is passed and ignores npm's omit settings in the environment,
// so no flag has to hold against a shell that exports NODE_ENV=production. The page files go into the archive beside
// the tree's own entries (`git archive --add-file`), which keeps the commit id the archive records. A tag from before
// the page had a build has no console package and adds nothing. The scratch copy is removed whether or not any step of
// extracting it, installing in it, building the page or writing the archive failed.
const FIXED_PAGE_FILES = ["index.html", "app.js", "app.css", "diagram.js", "push.js", "manifest.webmanifest"];
function hasPage() {
  try {
    execFileSync("git", ["cat-file", "-e", `${commit}:packages/console/package.json`], { cwd: root, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function buildPage(scratch) {
  const tree = join(scratch, "tree.tar");
  execFileSync("git", ["archive", "--format=tar", `--output=${tree}`, commit], { cwd: root, stdio: "inherit" });
  execFileSync("tar", ["-xf", tree, "-C", scratch], { stdio: "inherit" });
  execFileSync("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts"], { cwd: scratch, stdio: "inherit" });
  execFileSync("pnpm", ["--filter", "@pivot/console", "run", "build"], { cwd: scratch, stdio: "inherit" });
  return join(scratch, "packages", "console", "dist");
}

const scratch = hasPage() ? mkdtempSync(join(tmpdir(), "pivot-release-page-")) : undefined;
try {
  const dist = scratch === undefined ? undefined : buildPage(scratch);
  // Keep all workspace manifests, the workspace list and the lock for the release's own install, but not tests, history,
  // or contributor tooling.
  // Older tags inline their renderer; rebuilding those tags must not require the new lazy chunk.
  const files = dist === undefined ? [] : FIXED_PAGE_FILES.filter((name) => !["diagram.js", "push.js", "manifest.webmanifest"].includes(name) || existsSync(join(dist, name)));
  if (dist) {
    const extra = readdirSync(dist, { recursive: true }).filter(name => /\.[cm]?js$/.test(name) && !files.includes(name));
    if (extra.length) throw new Error(`Console scripts outside the release allowlist: ${extra.join(", ")}`);
  }
  const added = dist === undefined ? [] : ["--prefix=packages/console/dist/", ...files.map((name) => `--add-file=${join(dist, name)}`), "--prefix="];
  execFileSync("git", ["archive", "--format=tar.gz", `--output=${archive}`, ...added, commit, "--",
    "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "packages", "extensions", "scripts/deploy.sh",
    ":(exclude,glob)**/test/**"], { cwd: root, stdio: "inherit" });
} finally {
  if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
}
const sha256 = createHash("sha256").update(readFileSync(archive)).digest("hex");
writeFileSync(join(dir, "pivot-release.json"), `${JSON.stringify({ format: 1, tag, oid, commit, sha256, recoveryProtocol: 1 }, null, 2)}\n`, { flag: "wx" });
console.log(`${tag} (${commit}): ${dir}`);
