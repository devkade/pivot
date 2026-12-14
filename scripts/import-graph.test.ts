import assert from "node:assert/strict";
import { test } from "node:test";
import { ALL, explain, graphSelection, unitFilesFor, workspaces } from "./affected.ts";
import { importers, packageExports, reachableFrom, resolveSpecifier, sourceFiles } from "./import-graph.ts";
import { unitAreas } from "./test-unit.ts";

const root = new URL("..", import.meta.url).pathname;
const all = workspaces(root);
const exports = packageExports(root, all);
const files = sourceFiles(root);
const reverse = importers(files, root, exports);
const selected = (path: string): readonly string[] => graphSelection([path], all, unitAreas(root)).files;

test("the reply policy depends only on the public API and Core never reaches its implementation", () => {
  const entry = "extensions/reply-policy/src/index.ts";
  assert.deepEqual([...reverse].filter(([, parents]) => parents.has(entry)).map(([path]) => path), ["packages/extension-api/src/index.ts"]);
  assert.deepEqual([...reachableFrom(entry, reverse)].filter((path) => path.startsWith("packages/core/")), []);
});

test("a specifier names a file with or without its extension, through a directory's index, or a package's exports", () => {
  assert.equal(resolveSpecifier("packages/core/test/a.test.ts", "../src/slug.ts", root, exports), "packages/core/src/slug.ts");
  assert.equal(resolveSpecifier("packages/core/test/a.test.ts", "../src/slug", root, exports), "packages/core/src/slug.ts");
  assert.equal(resolveSpecifier("packages/core/src/index.ts", "./api.ts", root, exports), "packages/core/src/api.ts");
  assert.equal(resolveSpecifier("packages/core/test/a.test.ts", "@pivot/extension-api", root, exports), "packages/extension-api/src/index.ts");
  assert.equal(resolveSpecifier("packages/core/test/a.test.ts", "@pivot/extension-api/testing", root, exports), "packages/extension-api/src/testing/index.ts");
  assert.equal(resolveSpecifier("packages/core/test/a.test.ts", "node:fs", root, exports), undefined, "a builtin");
  assert.equal(resolveSpecifier("packages/core/test/a.test.ts", "../../nowhere.ts", root, exports), undefined, "a file outside the tree");
});

test("the graph follows a chain of imports and a child process named by new URL", () => {
  // packages/core/test/kit.ts imports the core's own entry, and every core test imports the kit: the chain is what
  // makes one changed helper reach the tests that use it.
  const reached = reachableFrom("packages/core/test/kit.ts", reverse);
  assert.ok(reached.size > files.filter((f) => f.startsWith("packages/core/test/")).length / 2, "the core's kit reaches most of core's tests");
  const child = reachableFrom("packages/e2e/test/codemode/child.ts", reverse);
  assert.ok(child.has("packages/e2e/test/codemode/codemode.kill.test.ts"), "the test that spawns it is an importer");
});

test("a changed test file runs itself and the tests that import it, not its package", () => {
  // A file that exists in this tree: the earlier example here was `check-lock.ts`, which the machine slot' worth of
  // commits deleted, and a test naming a deleted file fails for a reason that has nothing to do with selection.
  assert.deepEqual(selected("scripts/checked-tree.test.ts"), ["scripts/checked-tree.test.ts"]);
  const own = selected("scripts/checked-tree.ts");
  // Two tests reach it by path: its own, and the push hook's, whose fixture copies the script into the repository it
  // pushes from. Still far from the whole scripts area, which is the property this holds.
  assert.deepEqual(own, ["scripts/checked-tree.test.ts", "scripts/pre-push.test.ts"], "a script's own tests, not the whole scripts area");
  assert.ok(unitFilesFor(["scripts/checked-tree.ts"], all, unitAreas(root)).length > own.length, "the package rule runs the whole area");
});

test("a changed source file runs the tests that reach it, and never nothing", () => {
  for (const path of ["packages/core/src/compaction.ts", "packages/host/src/proxy.ts", "extensions/messenger/src/sender.ts", "packages/extension-api/src/definition.ts"]) {
    const files = selected(path);
    assert.ok(files.length > 0, `${path} reached no test`);
    assert.ok(files.length < unitAreas(root).flatMap((a) => a.files).length, `${path} ran every test`);
  }
  // The core's public options object is imported by its kit, so it honestly reaches most of core: the graph does not
  // pretend a widely used file is narrow.
  assert.ok(selected("packages/core/src/options.ts").length > 50);
});

test("a package's prompt file runs that package's tests, which pin its wording", () => {
  const reached = selected("packages/core/prompts/cards.md");
  assert.ok(reached.includes("packages/core/test/prompt-files.test.ts"), `a prompt change must run the pin: ${reached.length} files`);
  assert.notEqual(explain(["packages/core/prompts/cards.md"], all)[0]!.packages, ALL, "a prompt file belongs to its package");
  assert.deepEqual(explain(["docs/roadmap.md"], all)[0]!.packages, new Set(), "docs stay invisible");
});

test("a path no package owns runs everything, a doc runs nothing, and an unimported file falls back to its package", () => {
  assert.equal(selected("package.json").length, unitAreas(root).flatMap((a) => a.files).length, "the root manifest reaches every test");
  assert.deepEqual(selected("docs/roadmap.md"), []);
  // A prompt read at runtime is outside the graph; its package's tests run instead of nothing.
  assert.deepEqual(selected("packages/core/prompts/cards.md"), unitFilesFor(["packages/core/prompts/cards.md"], all, unitAreas(root)));
});

test("the crash and Recovery layer runs only when the period can have changed", () => {
  const quiet = selected("packages/core/src/slug.ts");
  assert.ok(!quiet.some((file) => file.startsWith("packages/core/test/recovery/")));
  const everything = selected("package.json");
  assert.ok(everything.some((file) => file.startsWith("packages/core/test/recovery/")), "a root manifest change can reach the period");
});
