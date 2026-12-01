import assert from "node:assert/strict";
import { test } from "node:test";
import type { CriterionNode, GraphValue } from "@pivot/extension-api";
import { delegationsOf, missingForReady, refusal, REFUSAL_PREFIX, type Delegation } from "./index.ts";

const node = (id: string, serves: string[]): CriterionNode => ({ id, serves, scenario: "s", passCondition: "p", expectedEvidence: "e", dependsOn: [], writes: [] });
const graph = (...nodes: CriterionNode[]): GraphValue => ({ items: [{ id: "1", text: "a" }], nodes, changes: [] });
const two = graph(node("build", ["1"]), node("check", ["1"]));
const built: Delegation = { node: "build", subagent: "builder", isError: false, text: "Wrote out.xlsx." };

test("a covering plan of two nodes with one finished builder child may report ready", () => {
  assert.equal(refusal(missingForReady(two, false, [built], 2)), undefined);
});

test("no plan, a one-node plan and a plan without delegation are each refused with what is missing", () => {
  const none = refusal(missingForReady(undefined, false, [], 2));
  assert.ok(none?.startsWith(REFUSAL_PREFIX));
  assert.match(none!, /no graph plan/);
  assert.match(none!, /no node of the current plan was delegated/);
  assert.match(refusal(missingForReady(graph(node("all", ["1"])), false, [{ ...built, node: "all" }], 2))!, /1 node\(s\)/);
  assert.match(refusal(missingForReady(two, false, [], 2))!, /no node of the current plan was delegated/);
});

test("a delegation whose child gave no answer, failed, or ran a node no longer in the plan does not count", () => {
  for (const text of ["The turn limit stopped this child before it answered.", "builder finished without an answer."]) {
    assert.match(refusal(missingForReady(two, false, [{ ...built, text }], 2))!, /no delegated node's child finished/);
  }
  assert.ok(refusal(missingForReady(two, false, [{ ...built, isError: true }], 2)));
  assert.ok(refusal(missingForReady(two, false, [{ ...built, node: "old" }], 2)));
  assert.ok(refusal(missingForReady(two, false, [{ ...built, node: undefined }], 2)));
});

test("a hand-written plan that leaves an item uncovered is refused", () => {
  const uncovered: GraphValue = { ...two, items: [...two.items, { id: "2", text: "b" }] };
  assert.match(refusal(missingForReady(uncovered, false, [built], 2))!, /item "2" is served by no node/);
});

test("delegations are read from the delegate calls and their results in the transcript", () => {
  const entries = [
    { kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "toolCall", id: "c1", name: "delegate", arguments: { subagent: "builder", node: "build", task: "t" } }, { type: "toolCall", id: "c2", name: "bash", arguments: {} }] }] },
    { kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: "c2", toolName: "bash", isError: false, content: [{ type: "text", text: "ok" }] }] },
    { kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: "c1", toolName: "delegate", isError: false, content: [{ type: "text", text: "Done." }] }] },
  ];
  assert.deepEqual(delegationsOf(entries as never), [{ node: "build", subagent: "builder", isError: false, text: "Done." }]);
});
