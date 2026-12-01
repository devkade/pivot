import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { FILE_LINES_LIMIT, FUNCTION_LINES_LIMIT, functionSpans, measure } from "./check-size.ts";

const spansOf = (src: string): [string, number][] => functionSpans(src).map((fn) => [fn.name, fn.endLine - fn.startLine + 1]);

describe("functionSpans: each block-bodied function, first line to closing brace", () => {
  it("measures declarations, arrows bound to a name, and methods of classes and object literals", () => {
    const src = [
      "export async function load(path: string): Promise<string> {",
      "  return path;",
      "}",
      "const parse = async (text: string): Promise<number> => {",
      "  return 1;",
      "};",
      "class Store {",
      "  constructor() {",
      "  }",
      "  async get<T>(key: string): Promise<T | undefined> {",
      "    return undefined;",
      "  }",
      "}",
      "const api = {",
      "  open(): { ok: boolean } {",
      "    return { ok: true };",
      "  },",
      "};",
    ].join("\n");
    assert.deepEqual(spansOf(src), [["load", 3], ["parse", 3], ["constructor", 2], ["get", 3], ["open", 3]]);
  });

  it("names a nested function by its outer one, a callback by its call, and numbers repeats", () => {
    const src = [
      "function outer() {",
      "  const inner = () => {",
      "  };",
      "  items.map((x) => {",
      "  });",
      "  items.map((x) => {",
      "  });",
      "}",
    ].join("\n");
    assert.deepEqual(spansOf(src), [["outer", 8], ["outer.inner", 2], ["outer.map()", 2], ["outer.map()#2", 2]]);
  });

  it("skips control blocks, call statements, overloads and expression-bodied arrows", () => {
    const src = ["if (ready) {", "}", "run(a);", "function f(a: string): void;", "const g = (x: number) => x + 1;", "for (const x of xs) {", "}"].join("\n");
    assert.deepEqual(spansOf(src), []);
  });

  it("ignores braces inside strings, templates, regexes and comments", () => {
    const src = ["function f() {", '  const a = "}";', "  const b = `${'}'}`;", "  const c = /}/;", "  // }", "}"].join("\n");
    assert.deepEqual(spansOf(src), [["f", 6]]);
  });
});

describe("measure: the files and functions past the limits", () => {
  const temp = mkdtemp(join(tmpdir(), "pivot-check-size-"));
  after(async () => rm(await temp, { recursive: true, force: true }));

  it("keys a long file by path and a long function by path and name, and leaves tests out", async () => {
    const root = await temp;
    const long = `function big() {\n${"  step();\n".repeat(FUNCTION_LINES_LIMIT)}}\n`;
    const files: Record<string, string> = {
      "packages/core/src/big.ts": long,
      "packages/core/src/huge.ts": "x;\n".repeat(FILE_LINES_LIMIT + 1),
      "packages/core/src/small.ts": "function small() {\n}\n",
      "packages/core/test/big.test.ts": long,
      "scripts/tool.ts": long,
      "scripts/tool.test.ts": long,
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    assert.deepEqual(measure(root), {
      files: { "packages/core/src/huge.ts": FILE_LINES_LIMIT + 1 },
      functions: { "packages/core/src/big.ts:big": FUNCTION_LINES_LIMIT + 2, "scripts/tool.ts:big": FUNCTION_LINES_LIMIT + 2 },
    });
  });
});
