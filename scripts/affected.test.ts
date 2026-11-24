import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ALL, explain, packageOf, PERIOD_FILES, reach, unitFilesFor, workspaces } from "./affected.ts";

const root = new URL("..", import.meta.url).pathname;
const all = workspaces();

test("a path belongs to the workspace whose directory it sits in, longest prefix first", () => {
  assert.equal(packageOf("packages/core/src/slug.ts", all), "packages/core");
  assert.equal(packageOf("packages/extension-api/src/index.ts", all), "packages/extension-api");
  assert.equal(packageOf("extensions/coding-tools/src/index.ts", all), "extensions/coding-tools");
  assert.equal(packageOf("docs/roadmap.md", all), undefined);
});

test("a change reaches its package and every package that depends on it", () => {
  // coding-tools -> host (assembles it) -> e2e (boots the host).
  const tools = reach(["extensions/coding-tools/src/index.ts"], all) as ReadonlySet<string>;
  assert.deepEqual([...tools].sort(), ["extensions/coding-tools", "packages/e2e", "packages/host"]);
  const api = reach(["packages/extension-api/src/index.ts"], all) as ReadonlySet<string>;
  for (const dir of ["packages/core", "packages/host", "extensions/messenger", "extensions/coding-tools", "packages/agent-kit"]) {
    assert.ok(api.has(dir), `${dir} depends on extension-api`);
  }
});
test("a messenger change reaches the messenger, the host that assembles it, and e2e", () => {
  const messenger = reach(["extensions/messenger/src/index.ts"], all);
  assert.ok(messenger !== ALL);
  assert.deepEqual([...(messenger as ReadonlySet<string>)].sort(), ["extensions/messenger", "packages/e2e", "packages/host"]);
});

test("a path no package owns selects everything; docs and records select nothing", () => {
  assert.equal(reach(["package-lock.json"], all), ALL);
  const quiet = explain(["docs/roadmap.md", ".scratch/ci/spec.md", "AGENTS.md", "packages/core/test/stop.test.ts"], all);
  assert.deepEqual(quiet.slice(0, 3).map((entry) => (entry.packages === ALL ? -1 : entry.packages.size)), [0, 0, 0]);
  assert.deepEqual([...(quiet[3]!.packages as ReadonlySet<string>)].sort(), ["packages/core", "packages/e2e", "packages/host"], "a core test still runs on a host change");
});

test("the overview runs the core's tests, which pin its core API list", () => {
  const [overview] = explain(["docs/architecture/overview.md"], all);
  assert.deepEqual([...(overview!.packages as ReadonlySet<string>)], ["packages/core"]);
});

test("every package a change can break has a test area, or the selector would silently run nothing for it", () => {
  const areas = new Set(["packages/core", "packages/host", "packages/extension-api", "extensions/messenger", "extensions/watchdog", "extensions/coding-tools", "scripts"]);
  for (const path of ["packages/core/src/slug.ts", "packages/host/src/main.ts", "extensions/messenger/src/index.ts", "scripts/issues.ts"]) {
    const reached = reach([path], all);
    assert.ok(reached !== ALL);
    for (const dir of reached as ReadonlySet<string>) {
      if (dir === "packages/e2e" || dir === "packages/agent-kit") continue;
      assert.ok(areas.has(dir), `${path} reaches ${dir}, which has no unit area`);
    }
  }
});

test("the crash and Recovery layer runs only when the Ticket period can have changed", () => {
  const leaf = unitFilesFor(["packages/core/src/slug.ts"]);
  assert.ok(leaf.some((file) => file.startsWith("packages/core/test/")), "core's own tests still run");
  assert.ok(!leaf.some((file) => file.startsWith("packages/core/test/recovery/")), "a leaf change skips the crash layer");
  for (const path of ["packages/core/src/report.ts", "packages/core/src/ticket-task.ts", "packages/extension-api/src/thread.ts", "packages/core/test/recovery/recovery-points.test.ts"]) {
    const withCrash = unitFilesFor([path]);
    assert.ok(withCrash.some((file) => file.startsWith("packages/core/test/recovery/")), `${path} must run the crash layer`);
  }
});

test("every file the period list names exists", () => {
  for (const path of PERIOD_FILES) assert.ok(existsSync(join(root, path)), path);
});
