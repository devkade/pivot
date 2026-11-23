import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createFakeHostServices, runAgentContract } from "@pivot/extension-api/testing";
import { pivotExtension } from "../src/index.ts";

const apis = () => pivotExtension.create({}, createFakeHostServices({ entryId: "dag" }));

// One entry, executor scope: a graph is how an Executor plans its own work, so it lives where the work is.
runAgentContract(() => ({ extension: apis().agent!, packageName: "@pivot/agent-dag" }), "agent-dag contract");

test("the package entry exports the pivotExtension the host loader looks for", async () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { exports: { "."?: string } };
  const loaded = (await import(new URL(manifest.exports["."]!, new URL("../package.json", import.meta.url)).href)) as { pivotExtension?: unknown };
  assert.equal(loaded.pivotExtension, pivotExtension);
});
