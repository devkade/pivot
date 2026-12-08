import assert from "node:assert/strict";
import { test } from "node:test";
import { SURFACE_CATALOGS } from "@pivot/extension-api";
import { lowerReportSurface } from "../src/report-surface.ts";
import { checkSurface, inspectSurface } from "../src/surface-schema.ts";

// The tampering tests edit a stored surface as an unknown JSON value would arrive; the types stay loose on purpose.
interface StoredMessage {
  version: string;
  createSurface?: Record<string, unknown>;
  updateComponents?: { surfaceId: string; components: Record<string, unknown>[] };
  updateDataModel?: Record<string, unknown>;
  [key: string]: unknown;
}
interface StoredSurface {
  messages: StoredMessage[];
}

const base = lowerReportSurface({
  ticketId: "T1",
  seq: 1,
  state: "ready",
  text: "The build passes.",
  evidence: "2065 pass",
  parts: { how: "Rebuilt the wrapper." },
  picture: { type: "table", columns: ["step", "result"], rows: [["build", "pass"]] },
  at: 1_790_000_000_000,
});

const copy = (): StoredSurface => JSON.parse(JSON.stringify(base)) as StoredSurface;
const check = (surface: StoredSurface | unknown) => checkSurface(surface, "report");

const updateOf = (surface: StoredSurface) => {
  const update = surface.messages.find((message) => message.updateComponents !== undefined)?.updateComponents;
  assert.ok(update !== undefined);
  return update;
};

test("the core's lowered surface satisfies the report catalog", () => {
  assert.deepEqual(check(base), base);
  assert.equal(checkSurface(base, "interview"), undefined, "a report surface is not an interview surface");
});

test("an unknown component, prop, or catalog drops the surface", () => {
  const unknown = copy();
  const first = updateOf(unknown).components[1];
  assert.ok(first !== undefined);
  updateOf(unknown).components[1] = { ...first, component: "Mystery" };
  assert.equal(check(unknown), undefined);

  const extra = copy();
  const extraFirst = updateOf(extra).components[1];
  assert.ok(extraFirst !== undefined);
  updateOf(extra).components[1] = { ...extraFirst, onPress: "run" };
  assert.equal(check(extra), undefined);

  const wrong = copy();
  const create = wrong.messages[0];
  assert.ok(create?.createSurface !== undefined);
  wrong.messages[0] = { ...create, createSurface: { ...create.createSurface, catalogId: SURFACE_CATALOGS.interview } };
  assert.equal(check(wrong), undefined);
});

test("a dangling binding, a wrong message order or an extra message key drops the surface", () => {
  const dangling = copy();
  const update = updateOf(dangling);
  const lead = update.components.find((component) => component.component === "Lead");
  assert.ok(lead !== undefined);
  update.components[update.components.indexOf(lead)] = { ...lead, text: { "@path": "/content/missing" } };
  assert.equal(check(dangling), undefined);

  const reordered = copy();
  const [create, updated, data] = reordered.messages;
  assert.ok(create !== undefined && updated !== undefined && data !== undefined);
  reordered.messages[0] = updated;
  reordered.messages[1] = create;
  assert.equal(check(reordered), undefined);

  const extraKey = copy();
  const withKey = extraKey.messages[0];
  assert.ok(withKey !== undefined);
  extraKey.messages[0] = { ...withKey, sendDataModel: true };
  assert.equal(check(extraKey), undefined);
});

test("the component, depth, data-node and byte limits drop the surface", () => {
  const many = copy();
  const update = updateOf(many);
  const root = update.components[0];
  assert.ok(root !== undefined);
  update.components[0] = { ...root, children: Array.from({ length: 128 }, (_, index) => `c${index}`) };
  for (let index = 0; index < 128; index++) update.components.push({ id: `c${index}`, component: "Lead", text: "x" });
  assert.equal(check(many), undefined, "129 components is over the limit");

  const deep = copy();
  const deepUpdate = updateOf(deep);
  const deepRoot = deepUpdate.components[0];
  assert.ok(deepRoot !== undefined);
  deepUpdate.components[0] = { ...deepRoot, children: ["d0"] };
  for (let index = 0; index < 9; index++) deepUpdate.components.push({ id: `d${index}`, component: "Lead", text: "x", children: [`d${index + 1}`] });
  deepUpdate.components.push({ id: "d9", component: "Lead", text: "x" });
  assert.equal(check(deep), undefined, "a chain longer than the depth limit");

  const nodes = copy();
  const data = nodes.messages[2];
  assert.ok(data?.updateDataModel !== undefined);
  const wide = Object.fromEntries(Array.from({ length: 2_001 }, (_, index) => [`n${index}`, index]));
  nodes.messages[2] = { ...data, updateDataModel: { ...data.updateDataModel, value: { content: { lead: "x", wide }, records: {} } } };
  assert.equal(check(nodes), undefined, "more than 2,000 data nodes");

  const large = copy();
  const largeData = large.messages[2];
  assert.ok(largeData?.updateDataModel !== undefined);
  large.messages[2] = { ...largeData, updateDataModel: { ...largeData.updateDataModel, value: { content: { lead: "x".repeat(70_000) }, records: {} } } };
  assert.equal(check(large), undefined, "over 64 KiB");
});

test("the write boundary can tell an over-limit surface from a malformed one", () => {
  const unknown = copy();
  const first = updateOf(unknown).components[1];
  assert.ok(first !== undefined);
  updateOf(unknown).components[1] = { ...first, component: "Mystery" };
  assert.deepEqual(inspectSurface(unknown, "report"), { reason: "invalid" });

  const large = copy();
  const data = large.messages[2];
  assert.ok(data?.updateDataModel !== undefined);
  large.messages[2] = { ...data, updateDataModel: { ...data.updateDataModel, value: { content: { lead: "x".repeat(70_000) }, records: {} } } };
  assert.deepEqual(inspectSurface(large, "report"), { reason: "limits" });
});
