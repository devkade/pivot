import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeHostServices, runAgentContract } from "@pivot/extension-api/testing";
import { pivotExtension, skillsScope, type SkillsSettings } from "../src/index.ts";

const apis = (settings: SkillsSettings = {}) => pivotExtension.create(settings, createFakeHostServices({ entryId: "skills" }));

// One entry, one bundle or both: the contract's "one bundle, or both" case is what makes either legitimate.
runAgentContract(() => ({ extension: apis().agent!, packageName: "@pivot/agent-skills" }), "skills agent contract");
runAgentContract(() => ({ extension: apis({ scope: "both" }).agent!, packageName: "@pivot/agent-skills" }), "skills agent contract, both roles");

test("the skills entry serves the Executor alone unless its settings name another scope", () => {
  assert.equal(apis().agent?.scope, "executor", "no scope: Main gets no skills list");
  assert.equal(apis({ scope: "both" }).agent?.scope, "both");
  assert.equal(apis({ scope: "main" }).agent?.scope, "main");
  assert.equal(skillsScope(undefined), "executor", "the prompts command reads the same default");
  assert.equal(skillsScope({ scope: "both" }), "both");
});
