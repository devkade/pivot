import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ALL, classify, consoleWanted, filesToRun, loadRules, select, suiteFiles, testGraph } from "./e2e-affected.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rules = loadRules(root);
const graph = testGraph(root);
const testsOf = (path: string) => classify(path, rules, graph, root).tests;

test("every suite a rule names is a directory with at least one test file", () => {
  for (const rule of rules) {
    if (rule.suites === ALL) continue;
    for (const suite of rule.suites) {
      assert.ok(existsSync(join(root, "packages/e2e/test", suite)), `no suite ${suite}`);
      assert.ok(suiteFiles(suite, root).length > 0, `suite ${suite} has no test file`);
    }
  }
});

test("every suite on disk is named by some rule, so nothing runs only by accident", () => {
  const suites = readdirSync(join(root, "packages/e2e/test"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const named = new Set(rules.flatMap((rule) => (rule.suites === ALL ? [] : rule.suites)));
  const unnamed = suites.filter((suite) => !named.has(suite));
  assert.deepEqual(unnamed, [], `suites no rule names: ${unnamed.join(", ")}`);
});

test("a path no rule names runs every suite", () => {
  assert.equal(testsOf("packages/core/src/ticket-task.ts"), ALL);
  assert.equal(testsOf("package-lock.json"), ALL);
  assert.equal(testsOf("packages/core/prompts/main.md"), ALL, "a prompt is not caught by the root *.md rule");
});

test("docs, unit tests, repo scripts and root docs reach no e2e suite", () => {
  for (const path of ["docs/roadmap.md", "AGENTS.md", "packages/core/test/stop.test.ts", "extensions/messenger/test/x.test.ts", "scripts/issues.ts", ".scratch/a/01.md", "extensions/watchdog/test/notice-wording.test.ts", "packages/e2e/eval/routing/run.ts"]) {
    assert.deepEqual(testsOf(path), [], path);
  }
});

test("a feature file runs only its suites", () => {
  assert.deepEqual(testsOf("extensions/watchdog/src/extension.ts"), suiteFiles("watchdog", root).sort());
  const compaction = testsOf("packages/core/src/compaction.ts");
  assert.notEqual(compaction, ALL);
  assert.ok((compaction as string[]).some((t) => t.includes("/compaction/")));
  assert.ok(!(compaction as string[]).some((t) => t.includes("/watchdog/")));
});

test("a test helper selects the tests that import it, and a spawned child counts as imported", () => {
  const harness = testsOf("packages/e2e/test/recovery/harness.ts") as string[];
  assert.ok(harness.some((t) => t.includes("/stop/")) && harness.some((t) => t.includes("/follow/")));
  const codemodeChild = testsOf("packages/e2e/test/codemode/child.ts") as string[];
  assert.deepEqual(codemodeChild, ["packages/e2e/test/codemode/codemode.kill.test.ts"]);
  assert.deepEqual(testsOf("packages/e2e/test/s3.e2e.test.ts"), ["packages/e2e/test/s3.e2e.test.ts"]);
});

test("a per-change run leaves the console browser suite out unless asked, for a page change and for all suites alike", () => {
  const consoleFiles = suiteFiles("console", root).sort();
  assert.ok(consoleFiles.length > 0);
  const page = select([classify("packages/console/src/main.tsx", rules, graph, root)]);
  assert.deepEqual(filesToRun(page, false, root), { files: [], skipped: consoleFiles.length });
  assert.deepEqual(filesToRun(page, true, root), { files: consoleFiles, skipped: 0 });

  const everything = filesToRun(ALL, false, root);
  assert.equal(everything.skipped, consoleFiles.length);
  assert.ok(everything.files.length > 0 && everything.files.every((f) => !f.includes("/console/")));
  assert.ok(everything.files.includes("packages/e2e/test/s3.e2e.test.ts"), "a top-level e2e file still runs");
  assert.deepEqual(filesToRun(ALL, true, root).files, [...everything.files, ...consoleFiles].sort());

  assert.equal(consoleWanted([], {}), false);
  assert.equal(consoleWanted(["--base", "origin/dev", "--with-console"], {}), true);
  assert.equal(consoleWanted([], { PIVOT_E2E_CONSOLE: "1" }), true);
  assert.equal(consoleWanted([], {}, ["packages/e2e/test/console/page.ts"]), true, "a change to the suite itself runs it");
  assert.equal(consoleWanted([], {}, ["packages/console/src/main.tsx"]), false);
});

test("one path that reaches everything makes the whole selection all", () => {
  const verdicts = ["docs/a.md", "packages/core/src/runtime.ts"].map((p) => classify(p, rules, graph, root));
  assert.equal(select(verdicts), ALL);
  assert.deepEqual([...(select([classify("docs/a.md", rules, graph, root)]) as Set<string>)], []);
});
