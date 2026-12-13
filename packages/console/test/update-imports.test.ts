// Follow type imports and re-exports too. Only the tab adapter may reach the store or dispatch requests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { test } from "node:test";
import { parseSync } from "vite";

test("the update view depends only on React, browser DTOs and formatting helpers", () => {
  const src = resolve(import.meta.dirname, "../src");
  const allowed = new Set(["state/types.ts", "state/attachments.ts", "state/time.ts", "lib/cx.ts"]);
  const files = new Set(["parts/update/view.tsx"]);
  for (const file of files) {
    const path = resolve(src, file);
    const { module, errors } = parseSync(path, readFileSync(path, "utf8"));
    assert.deepEqual(errors, []);
    assert.equal(module.dynamicImports.length, 0, file);
    const imports = [
      ...module.staticImports.map((entry) => entry.moduleRequest),
      ...module.staticExports.flatMap((item) => item.entries.map((entry) => entry.moduleRequest)),
    ];
    for (const request of imports) {
      if (!request || request.value === "react") continue;
      const name = relative(src, resolve(dirname(path), request.value));
      assert.ok(request.value.startsWith(".") && (name.startsWith("parts/update/") || allowed.has(name)), `${file} imports ${request.value}`);
      files.add(name);
    }
  }
});
