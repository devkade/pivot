import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { cloneArgs, cloneNodeModules, installCurrent, nodeModulesDirs, parseArgs, sameLock } from "./worktree.ts";

// A checkout with a root and one workspace install: `@pivot/a` linked relatively, as npm links workspaces.
function checkout(t: TestContext, lock = "{}"): string {
  const root = mkdtempSync(join(tmpdir(), "pivot-worktree-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: ["packages/*", "extensions/*"] }));
  writeFileSync(join(root, "package-lock.json"), lock);
  mkdirSync(join(root, "packages/a/node_modules/dep"), { recursive: true });
  writeFileSync(join(root, "packages/a/node_modules/dep/index.js"), "a's own\n");
  mkdirSync(join(root, "packages/b"), { recursive: true });
  mkdirSync(join(root, "node_modules/@pivot"), { recursive: true });
  writeFileSync(join(root, "packages/a/index.js"), "workspace a\n");
  symlinkSync("../../packages/a", join(root, "node_modules/@pivot/a"));
  return root;
}

test("the install's node_modules directories are the root one and each workspace's own", (t) => {
  assert.deepEqual(nodeModulesDirs(checkout(t)), ["node_modules", "packages/a/node_modules"]);
});

test("only byte-equal locks count as the same install", (t) => {
  const a = checkout(t, '{"v":1}');
  assert.equal(sameLock(a, checkout(t, '{"v":1}')), true);
  assert.equal(sameLock(a, checkout(t, '{"v":2}')), false);
  const none = mkdtempSync(join(tmpdir(), "pivot-worktree-"));
  t.after(() => rmSync(none, { recursive: true, force: true }));
  assert.equal(sameLock(a, none), false);
});

test("a clone resolves workspace links to the new tree, and skips a workspace the new tree lacks", (t) => {
  const from = checkout(t);
  const to = mkdtempSync(join(tmpdir(), "pivot-worktree-"));
  t.after(() => rmSync(to, { recursive: true, force: true }));
  writeFileSync(join(to, "package.json"), readFileSync(join(from, "package.json")));
  mkdirSync(join(to, "packages/a"), { recursive: true });
  writeFileSync(join(to, "packages/a/index.js"), "the new tree's a\n");

  assert.deepEqual(cloneNodeModules(from, to), ["node_modules", "packages/a/node_modules"]);
  assert.equal(readFileSync(join(to, "node_modules/@pivot/a/index.js"), "utf8"), "the new tree's a\n");
  assert.equal(realpathSync(join(to, "node_modules/@pivot/a")), realpathSync(join(to, "packages/a")));
  assert.equal(readFileSync(join(to, "packages/a/node_modules/dep/index.js"), "utf8"), "a's own\n");

  rmSync(join(to, "packages/a/node_modules"), { recursive: true });
  rmSync(join(to, "packages/a"), { recursive: true });
  assert.deepEqual(cloneNodeModules(from, to), [], "no package dir for a, and the root one is already there");
});

test("the path and branch come first or around --base, which defaults to origin/dev", () => {
  assert.deepEqual(parseArgs(["../wt", "fix/x"]), { path: "../wt", branch: "fix/x", base: "origin/dev" });
  assert.deepEqual(parseArgs(["--base", "origin/main", "../wt", "fix/x"]), { path: "../wt", branch: "fix/x", base: "origin/main" });
  assert.deepEqual(parseArgs(["../wt", "fix/x", "--base", "v0.3.1"]), { path: "../wt", branch: "fix/x", base: "v0.3.1" });
  assert.equal(parseArgs(["../wt"]), undefined);
  assert.equal(parseArgs(["../wt", "fix/x", "--base"]), undefined);
  assert.equal(parseArgs(["../wt", "fix/x", "extra"]), undefined);
  assert.equal(parseArgs(["../wt", "fix/x", "--force"]), undefined);
});

test("only an install npm finished after the lock's last change is cloned", (t) => {
  const root = checkout(t);
  assert.equal(installCurrent(root), false, "no node_modules/.package-lock.json: a partial or failed install");
  writeFileSync(join(root, "node_modules/.package-lock.json"), "{}");
  assert.equal(installCurrent(root), true);
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(root, "package-lock.json"), later, later);
  assert.equal(installCurrent(root), false, "the lock changed after the install");
});

test("a lock changed in the same second the install finished is not current either", (t) => {
  const root = checkout(t);
  writeFileSync(join(root, "node_modules/.package-lock.json"), "{}");
  // The install finishes at .100 and the lock changes at .900 of the same second, as a lock edited right after an
  // install does. Rounded to seconds the two are equal and the older install passed as current.
  const second = Math.floor(Date.now() / 1000) * 1000;
  const installed = new Date(second + 100);
  const changed = new Date(second + 900);
  utimesSync(join(root, "node_modules/.package-lock.json"), installed, installed);
  utimesSync(join(root, "package-lock.json"), changed, changed);
  if (statSync(join(root, "package-lock.json")).mtimeMs === statSync(join(root, "node_modules/.package-lock.json")).mtimeMs) {
    t.skip("a file system with whole-second mtimes cannot express the two edits apart");
    return;
  }
  assert.equal(installCurrent(root), false, "the lock changed after the install, inside one second");
  // The other order inside one second is a finished install.
  utimesSync(join(root, "node_modules/.package-lock.json"), changed, changed);
  utimesSync(join(root, "package-lock.json"), installed, installed);
  assert.equal(installCurrent(root), true, "the install finished after the lock, inside one second");
});

test("macOS clones with clonefile, elsewhere with a reflink where the file system has one", () => {
  assert.deepEqual(cloneArgs("darwin", "/a", "/b"), ["-cR", "/a", "/b"]);
  assert.deepEqual(cloneArgs("linux", "/a", "/b"), ["-R", "--reflink=auto", "/a", "/b"]);
});
