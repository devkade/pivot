import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ratchetHits, scan, strictHits } from "./check-conventions.ts";

const rules = (path: string, src: string) => strictHits(path, src).map((hit) => `${hit.rule}:${hit.line}`);

describe("the strict conventions", () => {
  it("refuses a literal inline import in production code, as a call or a type, and allows a runtime specifier", () => {
    const src = ['const m = await import("pkg");', 'let t: import("./x.ts").T;', "const load = (s: string) => import(s);", 'obj.import("x");'].join("\n");
    assert.deepEqual(rules("packages/core/src/a.ts", src), ["inline-import:1", "inline-import:2"]);
    assert.deepEqual(rules("packages/core/src/a.lazy.ts", src), [], "the one lazy loader file may import inline");
    assert.deepEqual(rules("packages/core/test/a.test.ts", src), [], "a test may exercise module loading");
  });

  it("refuses a checker directive and an emoji in code, and lets a test feed an emoji as input", () => {
    assert.deepEqual(rules("scripts/a.ts", "// @ts-expect-error\nconst x = 1; // \u{1F680}"), ["ts-directive:1", "emoji:2"]);
    assert.deepEqual(rules("packages/core/test/slug.test.ts", 'slug("\u{1F680}")'), []);
  });

  it("asks a numbered test to name its issue, and a test to live in test/", () => {
    assert.deepEqual(rules("packages/core/test/346-restart.test.ts", "// restart\n"), ["regression-name:1"]);
    assert.deepEqual(rules("packages/core/test/346-restart.test.ts", "// #346: restart\n"), []);
    assert.deepEqual(rules("packages/core/src/a.test.ts", "// #1\n"), ["test-location:1"]);
    assert.deepEqual(rules(".agents/skills/s/scripts/a.test.ts", "// a\n"), []);
  });
});

describe("the ratcheted conventions", () => {
  it("counts a missing purpose comment once, after a shebang, and each undocumented export", () => {
    assert.deepEqual(ratchetHits("#!/usr/bin/env node\n// what this is\n/** Doc. */\nexport const a = 1;\nexport function b() {}\n"), { "purpose-comment": 0, "export-doc": 1 });
    assert.deepEqual(ratchetHits("import x from 'y';\nexport type T = 1;\n"), { "purpose-comment": 1, "export-doc": 1 });
  });

  it("counts production sources and scripts only, keyed by file", () => {
    const { counts } = scan({ "packages/core/src/a.ts": "export const a = 1;\n", "packages/core/test/a.test.ts": "export const a = 1;\n" });
    assert.deepEqual(counts, { "purpose-comment": { "packages/core/src/a.ts": 1 }, "export-doc": { "packages/core/src/a.ts": 1 } });
  });
});
