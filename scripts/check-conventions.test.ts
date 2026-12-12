import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pinHits, ratchetHits, scan, strictHits } from "./check-conventions.ts";

const rules = (path: string, src: string) => strictHits(path, src).map((hit) => `${hit.rule}:${hit.line}`);

describe("the strict conventions", () => {
  it("refuses a literal inline import in production code, as a call or a type, and allows a runtime specifier", () => {
    const src = ['const m = await import("pkg");', 'let t: import("./x.ts").T;', "const load = (s: string) => import(s);", 'obj.import("x");'].join("\n");
    assert.deepEqual(rules("packages/core/src/a.ts", src), ["inline-import:1", "inline-import:2"]);
    assert.deepEqual(rules("packages/core/src/a.lazy.ts", src), [], "the one lazy loader file may import inline");
    assert.deepEqual(rules("packages/core/test/a.test.ts", src), [], "a test may exercise module loading");
  });

  it("allows computed import arguments but rejects complete literal arguments", () => {
    const src = ['import("./x/" + name)', 'import(`./x/${name}`)', 'import("pkg", { with: { type: "json" } })', 'import(`pkg`)'].join("\n");
    assert.deepEqual(rules("packages/core/src/a.ts", src), ["inline-import:3", "inline-import:4"]);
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

describe("the dependency pins", () => {
  it("refuses a range, a tag and a pinned internal package, and passes an exact version and workspace:*", () => {
    const manifest = JSON.stringify({ dependencies: { a: "1.2.3", b: "^1.2.3", "@pivot/core": "workspace:*", "@pivot/host": "0.4.1" }, devDependencies: { c: "latest", d: "7.0.0-rc.1" } });
    assert.equal(pinHits("packages/x/package.json", manifest).length, 3);
  });

  it("requires exact SemVer, with independent prerelease and build metadata", () => {
    for (const version of ["1.2.3-rc.1+build.7", "0.2.3+build.07"]) {
      assert.deepEqual(pinHits("package.json", JSON.stringify({ dependencies: { x: version } })), [], version);
    }
    for (const version of ["01.2.3", "1.02.3", "1.2.03", "1.2.3-01", "1.2.3-rc..1", "1.2.3+"]) {
      assert.equal(pinHits("package.json", JSON.stringify({ dependencies: { x: version } })).length, 1, version);
    }
  });
});
