import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALL, explain, LAUNCHER_FILES, LAUNCHER_TEST, packageOf, PERIOD_FILES, reach, runUnitTests, unitFilesFor, workspaces } from "./affected.ts";
import { isolatedGitEnv } from "./release-fixture.ts";
import { splitTestArgs } from "./split-test-args.ts";

const root = new URL("..", import.meta.url).pathname;
const all = workspaces();

test("only flags after the first -- are passed to node --test", () => {
  assert.deepEqual(splitTestArgs(["--list"]), { args: ["--list"], passthrough: [] });
  assert.deepEqual(splitTestArgs(["--base", "origin/dev", "--", "--test-shard=1/2", "--", "--list"]), {
    args: ["--base", "origin/dev"],
    passthrough: ["--test-shard=1/2", "--", "--list"],
  });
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
      if (dir === "packages/e2e") continue;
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

test("the launcher test runs only when a file it runs or copies changed, host files included", () => {
  const other = unitFilesFor(["scripts/check-tests.ts"]);
  assert.ok(other.includes("scripts/check-tests.test.ts"), "the scripts area still runs");
  assert.ok(!other.includes(LAUNCHER_TEST), "an unrelated script skips the launcher test");
  for (const path of ["scripts/pivot.mjs", "scripts/deploy.sh", "packages/host/src/launchd.ts", "packages/host/launchd/template.plist.in"]) {
    assert.ok(unitFilesFor([path]).includes(LAUNCHER_TEST), `${path} must run the launcher test`);
  }
});

test("run from a commit hook in a linked worktree, the tests cannot reach the shared repository's config or HEAD", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pivot-affected-hook-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = isolatedGitEnv({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
  const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { env, encoding: "utf8" }).trim();
  const shared = join(root, "shared");
  git("init", "-q", "-b", "dev", shared);
  git("-C", shared, "commit", "-q", "--allow-empty", "-m", "one");
  const worktree = join(root, "worktree");
  git("-C", shared, "worktree", "add", "-q", "-b", "topic", worktree);
  const gitDir = git("-C", worktree, "rev-parse", "--absolute-git-dir");
  const head = git("-C", worktree, "rev-parse", "HEAD");
  // A test whose fixture makes its own repository and inherits the environment, as the hook hands it down.
  const probe = join(root, "probe.test.mjs");
  writeFileSync(
    probe,
    `import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
test("fixture", () => {
  const seed = ${JSON.stringify(join(root, "seed"))};
  mkdirSync(seed);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: seed, stdio: "ignore" });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "fixture");
});
`,
  );
  // What git exports to a pre-commit hook run in the worktree.
  // NODE_TEST_CONTEXT would make the inner run report to this one instead of running its file.
  const { NODE_TEST_CONTEXT: _, ...outside } = env;
  const hook = { ...outside, GIT_DIR: gitDir, GIT_INDEX_FILE: join(gitDir, "index"), GIT_PREFIX: "" };
  assert.equal(runUnitTests([probe], ["--test-reporter=dot", "--test-reporter-destination=/dev/null"], hook), 0);
  assert.equal(git("-C", shared, "config", "--bool", "core.bare"), "false", "the shared repository stays a work tree");
  assert.equal(git("-C", worktree, "rev-parse", "HEAD"), head, "the fixture's commit is not the worktree's");
  assert.equal(git("-C", join(root, "seed"), "log", "-1", "--format=%s"), "fixture", "the probe ran, and committed into its own repository");
  git("-C", shared, "status", "--short");
});

test("every path in the period and launcher lists exists", () => {
  for (const path of [...PERIOD_FILES, ...LAUNCHER_FILES]) assert.ok(existsSync(join(root, path)), path);
});
