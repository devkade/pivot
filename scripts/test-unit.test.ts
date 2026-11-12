import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { unitAreas } from "./test-unit.ts";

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
