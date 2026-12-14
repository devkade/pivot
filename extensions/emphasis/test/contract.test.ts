import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeHostServices, runAgentContract } from "@pivot/extension-api/testing";
import { viewRenderer } from "@pivot/extension-api/render";
import { pivotExtension } from "../src/index.ts";

const create = () => pivotExtension.create({}, createFakeHostServices({ entryId: "emphasis" }));
runAgentContract(() => ({ extension: create().agent!, packageName: "@pivot/extension-emphasis" }), "emphasis guidance");

test("the tool-free entry declares all 57 names and seven levels for both roles", () => {
  const { view, agent } = create();
  assert.equal(agent?.scope, "both");
  assert.equal(agent?.durable.tools?.length ?? 0, 0);
  assert.equal(view?.version, "view/1");
  const terms = view!.catalogs[0]!.terms;
  assert.equal(terms.length, 57);
  const reader = viewRenderer(view!.catalogs, term => term.level);
  for (const term of terms) {
    const word = term.key.toLowerCase().replaceAll("_", " ");
    assert.deepEqual(reader.prose(`{{${word}}}`), ["", term.level, ""]);
  }
  assert.deepEqual(reader.prose("{{Done}}{{Failed}}{{Needs you}}{{Costs money}}{{Implement}}{{Owned}}{{Inferred}}").filter(Boolean),
    ["ok", "fail", "attention", "consequence", "work", "ownership", "context"]);
});
