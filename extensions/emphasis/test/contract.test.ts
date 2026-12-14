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

test("the guidance teaches every level, evidence, ownership and action lead-ins with declared markers only", async () => {
  const { view, agent } = create();
  const text = String(await agent!.durable.sections![0]!.render({} as never, {} as never));
  const names = new Set(view!.catalogs[0]!.terms.map(term => term.key.replaceAll("_", " ")));
  const taught = ["Brainstorm", "Investigate", "Preview", "Implement", "Qualify", "Failed", "Blocked", "Broken", "Unsafe", "Needs you", "Decision", "Unverified", "Partial", "Skipped", "In progress", "Pending", "At risk", "Done", "Passed", "Observed", "Fixed", "Live", "Recommended", "Keep", "Costs money", "Destructive", "Irreversible", "Owned", "Shared", "Foreign", "Inferred", "New", "Changed", "Optional"];
  for (const name of taught) assert.ok(names.has(name) && text.includes(name), name);
  for (const marker of text.matchAll(/\{\{([^}]+)\}\}/g)) assert.ok(names.has(marker[1]!), marker[1]);
  for (const lead of ["**Do:**", "**Next:**", "**Check:**", "**Left:**", "**Guard:**", "**Run:**", "**Unblock:**", "**Undo:**", "**See:**"]) assert.ok(text.includes(lead), lead);
});
