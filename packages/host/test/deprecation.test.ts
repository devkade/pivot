import assert from "node:assert/strict";
import { test } from "node:test";
import { obj } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition } from "@pivot/extension-api";
import type { LoadedEntry } from "../src/config.ts";
import { deprecationLines } from "../src/deprecation.ts";

const create = () => ({});
const entry = (entryId: string, deprecated?: string, enabled?: boolean): LoadedEntry => ({
  entryId,
  packageName: `pkg-${entryId}`,
  definition: definePivotExtensionDefinition({ settingsSchema: obj({}), create, ...(deprecated === undefined ? {} : { deprecated }) }),
  settings: {},
  ...(enabled === undefined ? {} : { enabled }),
});

test("deprecationLines: one line per enabled deprecated entry, in settings order, naming the entry and its package", () => {
  assert.deepEqual(deprecationLines([entry("a", "use b."), entry("b"), entry("c", "use the console.", true), entry("d", "gone soon.", false)]), [
    "extensions.a: pkg-a is deprecated: use b.",
    "extensions.c: pkg-c is deprecated: use the console.",
  ]);
  assert.deepEqual(deprecationLines([entry("b")]), [], "nothing deprecated, nothing said");
});
