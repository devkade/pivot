import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ScaffoldError, scaffold } from "./new.ts";

function fresh(): string {
  return mkdtempSync(join(tmpdir(), "pivot-scaffold-"));
}

test("an extension is scaffolded with a unit test and the contract of every attach point it provides", () => {
  const root = fresh();
  try {
    const written = scaffold("extension", ["demo", "--provides", "trigger,channel"], { root });
    assert.deepEqual(written, [
      "extensions/demo/package.json",
      "extensions/demo/src/index.ts",
      "extensions/demo/test/demo.test.ts",
      "extensions/demo/test/contract.test.ts",
    ]);
    const pkg = JSON.parse(readFileSync(join(root, "extensions/demo/package.json"), "utf8")) as { name: string; scripts: { test: string } };
    assert.equal(pkg.name, "@pivot/extension-demo");
    assert.equal(pkg.scripts.test, "node --test 'test/**/*.test.ts'");
    const contract = readFileSync(join(root, "extensions/demo/test/contract.test.ts"), "utf8");
    assert.match(contract, /runTriggerContract\(/);
    assert.match(contract, /runChannelContract\(/);
    assert.doesNotMatch(contract, /runWebhookContract\(/, "only the points it provides");
    const source = readFileSync(join(root, "extensions/demo/src/index.ts"), "utf8");
    assert.match(source, /import \{ obj \} from "@earendil-works\/pi-schema"/);
    assert.match(source, /trigger: messenger/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a tool is scaffolded as its constructor and its tests, and a package name promises the tool name", () => {
  const root = fresh();
  try {
    scaffold("tool", ["demo"], { root });
    const pkg = JSON.parse(readFileSync(join(root, "extensions/tool-demo/package.json"), "utf8")) as { name: string };
    assert.equal(pkg.name, "@pivot/tool-demo");
    const source = readFileSync(join(root, "extensions/tool-demo/src/index.ts"), "utf8");
    assert.match(source, /defineTool\(\{/);
    assert.match(source, /name: "demo"/);
    assert.match(readFileSync(join(root, "extensions/tool-demo/test/contract.test.ts"), "utf8"), /runAgentContract\(/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an e2e suite is scaffolded with its test and the selector rule it needs", () => {
  const root = fresh();
  try {
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(join(root, "scripts/e2e-affected.json"), JSON.stringify({ rules: [] }));
    scaffold("e2e", ["demo"], { root });
    assert.match(readFileSync(join(root, "packages/e2e/test/demo/demo.e2e.test.ts"), "utf8"), /withPivot/);
    const affected = JSON.parse(readFileSync(join(root, "scripts/e2e-affected.json"), "utf8")) as { rules: { paths: string[]; suites: string[] }[] };
    assert.deepEqual(affected.rules, [{ paths: ["packages/e2e/test/demo/**"], suites: ["demo"], reason: "a change to the demo suite runs that suite" }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the scaffold refuses what it cannot write: an existing package, a bad name, no points, a bad point", () => {
  const root = fresh();
  try {
    scaffold("extension", ["demo", "--provides", "trigger"], { root });
    assert.throws(() => scaffold("extension", ["demo", "--provides", "trigger"], { root }), ScaffoldError);
    for (const [kind, name, provides] of [
      ["extension", "Demo", "trigger"],
      ["extension", "de mo", "trigger"],
      ["tool", "demo/../x", undefined],
      ["extension", "other", undefined],
      ["extension", "other", "trigger,horoscope"],
      ["e2e", "de mo", undefined],
    ] as const) {
      assert.throws(() => scaffold(kind, provides === undefined ? [name] : [name, "--provides", provides], { root }), ScaffoldError, `${kind} ${name}`);
    }
    assert.throws(() => scaffold("widget", ["x"], { root }), /is not a kind/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
