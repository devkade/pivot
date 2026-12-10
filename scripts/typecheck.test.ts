import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CACHE, PROJECTS, argsFor } from "./typecheck.ts";

test("each project is checked without output, writing its build info under the ignored cache", () => {
  assert.deepEqual(PROJECTS, ["tsconfig.json", "packages/console/tsconfig.json"]);
  const [flag, project, incremental, info] = argsFor("packages/console/tsconfig.json", false);
  assert.deepEqual([flag, project, incremental], ["-p", "packages/console/tsconfig.json", "--incremental"]);
  assert.equal(info, "--tsBuildInfoFile");
  const root = fileURLToPath(new URL("..", import.meta.url));
  assert.equal(CACHE, join(root, "node_modules", ".cache", "pivot-tsc"));
  const buildInfo = join(CACHE, "packages-console-tsconfig-json.tsbuildinfo");
  assert.equal(argsFor("packages/console/tsconfig.json", false).at(-1), buildInfo);
  assert.doesNotThrow(() => execFileSync("git", ["-c", "core.excludesFile=/dev/null", "check-ignore", "-q", buildInfo], { cwd: root }), "git must ignore the build info even before the cache exists");
});

test("--fresh keeps the compiler's arguments but writes no build info, so the next run re-checks everything", () => {
  assert.deepEqual(argsFor("tsconfig.json", true), ["-p", "tsconfig.json"]);
  assert.notDeepEqual(argsFor("tsconfig.json", false), argsFor("tsconfig.json", true));
});

test("two projects never share a build info file", () => {
  const [a, b] = PROJECTS.map((project) => argsFor(project, false).at(-1));
  assert.notEqual(a, b);
});
