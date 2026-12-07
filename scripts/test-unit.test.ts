import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hookFixture } from "./hook-fixture.ts";
import { runUnitTests, unitAreas } from "./test-unit.ts";

const root = new URL("..", import.meta.url).pathname;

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
  assert.equal(runUnitTests([fixture.probe], ["--test-reporter=dot", "--test-reporter-destination=/dev/null"], fixture.hook), 0);
  assert.equal(fixture.git("-C", fixture.shared, "config", "--bool", "core.bare"), "false", "the shared repository stays a work tree");
  assert.equal(fixture.git("-C", fixture.worktree, "rev-parse", "HEAD"), fixture.head, "the fixture's commit is not the worktree's");
  assert.equal(fixture.git("-C", fixture.seed, "log", "-1", "--format=%s"), "fixture", "the probe ran, and committed into its own repository");
  fixture.git("-C", fixture.shared, "status", "--short");
});

test("a package added later is found without editing a list", () => {
  const temp = mkdtempSync(join(tmpdir(), "pivot-unit-areas-"));
  try {
    writeFileSync(join(temp, "package.json"), JSON.stringify({ workspaces: ["packages/*"] }));
    mkdirSync(join(temp, "packages/new-thing/test"), { recursive: true });
    writeFileSync(join(temp, "packages/new-thing/test/new-thing.test.ts"), "");
    mkdirSync(join(temp, "packages/no-tests/src"), { recursive: true });
    const areas = unitAreas(temp);
    assert.deepEqual(areas, [{ dir: "packages/new-thing", files: ["packages/new-thing/test/new-thing.test.ts"] }]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
