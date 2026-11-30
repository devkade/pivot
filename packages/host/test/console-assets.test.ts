// The page is served from an allowlist (server/assets.ts), so a module added to one of its layers and left off the list
// would 404 in the browser and nowhere else. Every file the page ships is on the list.

import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assetOf } from "../src/server/assets.ts";

test("every file under static/ is served, at its path below static/", async () => {
  const dir = fileURLToPath(new URL("../src/server/static/", import.meta.url));
  const files = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"));
  assert.ok(files.includes("parts/composer.js") && files.includes("shells/phone.js"), `the walk sees the layers: ${files.join(", ")}`);
  const unlisted = files.filter((name) => assetOf(name) === undefined);
  assert.deepEqual(unlisted, [], "add these to STATIC_FILES in server/assets.ts");
});
