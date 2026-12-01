import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { subagentSettings } from "../../extensions/agent-subagent/src/index.ts";

const arm = (name: string): { extensions: { subagent: { settings: object } } } =>
  JSON.parse(readFileSync(new URL(`../harbor/pivot-config.${name}.json`, import.meta.url), "utf8"));

test("R-b1 is R with the bundle 1 reviewer option on and nothing else changed", () => {
  const r = arm("r");
  const b1 = arm("r-b1");
  assert.deepEqual(b1.extensions.subagent.settings, { reviewBundle1: true });
  const { settings: _r, ...restR } = r.extensions.subagent;
  const { settings: _b1, ...restB1 } = b1.extensions.subagent;
  assert.deepEqual({ ...b1, extensions: { ...b1.extensions, subagent: restB1 } }, { ...r, extensions: { ...r.extensions, subagent: restR } });
  assert.equal(compile(subagentSettings).check(b1.extensions.subagent.settings), true);
  assert.deepEqual(r.extensions.subagent.settings, {}, "R keeps the option off");
});
