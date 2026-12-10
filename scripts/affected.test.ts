import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ALL, explain, graphSelection, LAUNCHER_FILES, LAUNCHER_TEST, packageOf, PERIOD_FILES, reach, runUnitTests, unitFilesFor, workspaces } from "./affected.ts";
import { hookFixture } from "./hook-fixture.ts";
import { DEFAULT_TEST_CONCURRENCY, DEFAULT_TEST_TIMEOUT_MS, splitTestArgs, testRunnerArgs } from "./split-test-args.ts";

const root = new URL("..", import.meta.url).pathname;
const all = workspaces();

test("only flags after the first -- are passed to node --test", () => {
  assert.deepEqual(splitTestArgs(["--list"]), { args: ["--list"], passthrough: [] });
  assert.deepEqual(splitTestArgs(["--base", "origin/dev", "--", "--test-shard=1/2", "--", "--list"]), {
    args: ["--base", "origin/dev"],
    passthrough: ["--test-shard=1/2", "--", "--list"],
  });
});

test("node --test gets a default concurrency cap and test timeout that the environment or an explicit flag replaces", () => {
  const timeout = `--test-timeout=${DEFAULT_TEST_TIMEOUT_MS}`;
  assert.deepEqual(testRunnerArgs(["--test-shard=1/2"], {}), [`--test-concurrency=${DEFAULT_TEST_CONCURRENCY}`, timeout, "--test-force-exit", "--test-shard=1/2"]);
  assert.deepEqual(testRunnerArgs([], { PIVOT_TEST_CONCURRENCY: "2", PIVOT_TEST_TIMEOUT_MS: "1000" }), ["--test-concurrency=2", "--test-timeout=1000", "--test-force-exit"]);
  const own = ["--test-concurrency=8", "--test-timeout", "0", "--test-force-exit"];
  assert.deepEqual(testRunnerArgs(own, { PIVOT_TEST_CONCURRENCY: "2" }), own);
  assert.throws(() => testRunnerArgs([], { PIVOT_TEST_CONCURRENCY: "0" }), /not a positive whole number/);
  assert.throws(() => testRunnerArgs([], { PIVOT_TEST_TIMEOUT_MS: "soon" }), /not a positive whole number/);
  const scripts = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
  // test:e2e goes through a script that passes the same flags, so `pnpm run test:e2e -- --test-shard=1/2` reaches it too.
  assert.match(scripts["test:e2e"] ?? "", /machine-slot\.ts "node scripts\/test-e2e\.ts"/);
});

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
  for (const dir of ["packages/core", "packages/host", "extensions/messenger", "extensions/coding-tools"]) {
    assert.ok(api.has(dir), `${dir} depends on extension-api`);
  }
});
test("a messenger change reaches the messenger, the host that assembles it, and e2e", () => {
  const messenger = reach(["extensions/messenger/src/index.ts"], all);
  assert.ok(messenger !== ALL);
  assert.deepEqual([...(messenger as ReadonlySet<string>)].sort(), ["extensions/messenger", "packages/e2e", "packages/host"]);
});

test("a path no package owns selects everything; docs and records select nothing", () => {
  assert.equal(reach(["pnpm-lock.yaml"], all), ALL);
  const quiet = explain(["docs/roadmap.md", ".scratch/ci/spec.md", "AGENTS.md", "packages/core/test/stop.test.ts"], all);
  assert.deepEqual(quiet.slice(0, 3).map((entry) => (entry.packages === ALL ? -1 : entry.packages.size)), [0, 0, 0]);
  assert.deepEqual([...(quiet[3]!.packages as ReadonlySet<string>)].sort(), ["packages/core", "packages/e2e", "packages/host"], "a core test still runs on a host change");
});

test("the TLA+ models and the lint config select no unit test; the root manifest and lock still select all", () => {
  const quiet = explain(["verification/ticket-lifecycle/PivotTickets.tla", "verification/ticket-periods/sync-check.sh", "biome.jsonc"], all);
  assert.deepEqual(quiet.map((entry) => (entry.packages === ALL ? -1 : entry.packages.size)), [0, 0, 0]);
  assert.equal(explain(["package.json"], all)[0]!.packages, ALL);
  assert.equal(explain(["pnpm-lock.yaml"], all)[0]!.packages, ALL);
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
      if (dir === "packages/e2e") continue;
      assert.ok(areas.has(dir), `${path} reaches ${dir}, which has no unit area`);
    }
  }
});

test("a change with no changed path selects every unit test, as the package rule did", () => {
  // A push on the same commit, a detached checkout, or a clean-tree rerun: the base is the head, and running nothing
  // would report a pass for tests that never ran. The package rule read this as ALL; the graph must too.
  const every = unitFilesFor([]);
  assert.ok(every.length > 100, `the package rule selects every unit file for no change (${every.length})`);
  assert.deepEqual([...graphSelection([]).files].sort(), [...every].sort(), "the graph selection selects them all too");
  assert.equal(graphSelection([]).all.length, 1, "and says why, as a path no test can be narrowed from");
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

test("the launcher test runs only when a file it runs or copies changed, host files included", () => {
  const other = unitFilesFor(["scripts/check-tests.ts"]);
  assert.ok(other.includes("scripts/check-tests.test.ts"), "the scripts area still runs");
  assert.ok(!other.includes(LAUNCHER_TEST), "an unrelated script skips the launcher test");
  for (const path of ["scripts/pivot.mjs", "scripts/deploy.sh", "packages/host/src/launchd.ts", "packages/host/launchd/template.plist.in"]) {
    assert.ok(unitFilesFor([path]).includes(LAUNCHER_TEST), `${path} must run the launcher test`);
  }
});

// The launcher policy is not a graph edge: `pivot.test.ts` copies `launchd.ts` into its fixture rather than importing it,
// so the imports cannot reach that test. The default selection must still add it, as the package rule does (a review on
// this branch's second head).
test("the default file-level selection keeps the launcher test for a file its test copies, not imports", () => {
  for (const path of ["scripts/pivot.mjs", "scripts/deploy.sh", "packages/host/src/launchd.ts", "packages/host/launchd/template.plist.in"]) {
    assert.ok(graphSelection([path]).files.includes(LAUNCHER_TEST), `${path} must run the launcher test through the default selection`);
  }
  assert.ok(!graphSelection(["scripts/check-tests.ts"]).files.includes(LAUNCHER_TEST), "an unrelated script still skips it");
});

test("run from a commit hook in a linked worktree, the tests cannot reach the shared repository's config or HEAD", (t) => {
  const fixture = hookFixture();
  t.after(fixture.remove);
  // Node flushes reporter files with fsync, which Linux rejects for /dev/null.
  assert.equal(runUnitTests([fixture.probe], ["--test-reporter=dot", `--test-reporter-destination=${join(fixture.root, "report.txt")}`], fixture.hook), 0);
  assert.equal(fixture.git("-C", fixture.shared, "config", "--bool", "core.bare"), "false", "the shared repository stays a work tree");
  assert.equal(fixture.git("-C", fixture.worktree, "rev-parse", "HEAD"), fixture.head, "the fixture's commit is not the worktree's");
  assert.equal(fixture.git("-C", fixture.seed, "log", "-1", "--format=%s"), "fixture", "the probe ran, and committed into its own repository");
  fixture.git("-C", fixture.shared, "status", "--short");
});

test("every path in the period and launcher lists exists", () => {
  for (const path of [...PERIOD_FILES, ...LAUNCHER_FILES]) assert.ok(existsSync(join(root, path)), path);
});
