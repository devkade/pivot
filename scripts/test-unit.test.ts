import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hookFixture } from "./hook-fixture.ts";
import { runUnitTests, unitAreas, workspaceDirs, workspacePatterns } from "./test-unit.ts";

const root = new URL("..", import.meta.url).pathname;

// pnpm reads the workspace list from `pnpm-workspace.yaml` and warns on every command while the same globs sit in the
// root package.json, so the file is the one place they live and everything that needs them reads it here.
test("the workspace directories come from pnpm-workspace.yaml, the file pnpm itself reads", () => {
  const text = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
  assert.deepEqual(workspacePatterns(text), ["packages/*", "extensions/*"]);
  const dirs = workspaceDirs(root);
  for (const dir of ["packages/core", "packages/host", "extensions/messenger"]) assert.ok(dirs.includes(dir), `${dir} is missing from ${dirs.join(", ")}`);
  assert.ok(!dirs.some((dir) => dir.startsWith("packages") && !existsSync(join(root, dir))), "a glob names directories that exist");
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { workspaces?: unknown };
  assert.equal(manifest.workspaces, undefined, "the same globs in package.json would make pnpm warn on every command");
});

test("a workspace list this reader cannot parse is refused, never read as no workspaces at all", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-workspaces-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(workspaceDirs(dir), [], "a checkout with no pnpm-workspace.yaml has no workspaces");
  writeFileSync(join(dir, "pnpm-workspace.yaml"), "catalog:\n  react: ^19.0.0\n");
  assert.throws(() => workspaceDirs(dir), /lists no packages/);
  // The list ends at the next key, so the settings under it are not read as globs.
  assert.deepEqual(workspacePatterns("packages:\n  - apps/*\nallowBuilds:\n  koffi: false\n"), ["apps/*"]);
  assert.deepEqual(workspacePatterns("packages:\n  - 'apps/*'  # quoted, with a comment\n"), ["apps/*"]);
});

test("every workspace with a test directory is a unit area, and the repository's own scripts are one", () => {
  const areas = unitAreas(root);
  const dirs = areas.map((area) => area.dir);
  for (const dir of ["packages/core", "packages/host", "packages/extension-api", "extensions/messenger", "extensions/watchdog", "extensions/coding-tools", "extensions/agent-skills", "scripts"]) {
    assert.ok(dirs.includes(dir), `${dir} is missing from ${dirs.join(", ")}`);
  }
  assert.ok(!dirs.includes("packages/e2e"), "e2e suites are the selector's, not the unit layer's");
  for (const area of areas) assert.ok(area.files.length > 0, `${area.dir} has no test file`);
});

// The push hook runs this runner for a new branch (`.githooks/pre-push`), and from a linked worktree git hands it
// GIT_DIR. The whole unit layer used to inherit it, so one fixture's `git init` rewrote the shared repository's config.
test("run from a push hook in a linked worktree, the whole unit layer cannot reach the shared repository", (t) => {
  const fixture = hookFixture();
  t.after(fixture.remove);
  // Node flushes reporter files with fsync, which Linux rejects for /dev/null.
  assert.equal(runUnitTests([fixture.probe], ["--test-reporter=dot", `--test-reporter-destination=${join(fixture.root, "report.txt")}`], fixture.hook), 0);
  assert.equal(fixture.git("-C", fixture.shared, "config", "--bool", "core.bare"), "false", "the shared repository stays a work tree");
  assert.equal(fixture.git("-C", fixture.worktree, "rev-parse", "HEAD"), fixture.head, "the fixture's commit is not the worktree's");
  assert.equal(fixture.git("-C", fixture.seed, "log", "-1", "--format=%s"), "fixture", "the probe ran, and committed into its own repository");
  fixture.git("-C", fixture.shared, "status", "--short");
});

test("a package added later is found without editing a list", () => {
  const temp = mkdtempSync(join(tmpdir(), "pivot-unit-areas-"));
  try {
    writeFileSync(join(temp, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
    mkdirSync(join(temp, "packages/new-thing/test"), { recursive: true });
    writeFileSync(join(temp, "packages/new-thing/test/new-thing.test.ts"), "");
    mkdirSync(join(temp, "packages/no-tests/src"), { recursive: true });
    const areas = unitAreas(temp);
    assert.deepEqual(areas, [{ dir: "packages/new-thing", files: ["packages/new-thing/test/new-thing.test.ts"] }]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
