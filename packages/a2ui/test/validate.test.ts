// The gate every stored surface passes: the catalog's strict schemas, the component graph, Pivot's caps, the rule that
// every `@path` binding resolves, and the normalization of component ids written before UAX #31.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SURFACE_CATALOGS, SURFACE_LIMITS } from "@pivot/extension-api/surface";
import { checkSurface, inspectSurface } from "../src/index.ts";

const report = (components: readonly Record<string, unknown>[], content: Record<string, unknown> = { lead: "Done." }) => ({
  messages: [
    { version: "1.0", createSurface: { surfaceId: "report:T1:1", catalogId: SURFACE_CATALOGS.report } },
    { version: "1.0", updateComponents: { surfaceId: "report:T1:1", components } },
    { version: "1.0", updateDataModel: { surfaceId: "report:T1:1", path: "/", value: { content } } },
  ],
});

const body = (ids: readonly string[]) => [
  { id: "root", component: "Report", children: ["lead", ...ids] },
  { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
  ...ids.map((id, at) => ({ id, component: "Prose", text: { "@path": `/content/blocks/${at}/text` } })),
];

const content = (blocks: number) => ({
  lead: "Done.",
  blocks: Array.from({ length: blocks }, (_, at) => ({ kind: "markdown", text: `block ${at}` })),
});

const componentsOf = (value: { readonly messages: readonly unknown[] }) =>
  (value.messages[1] as { updateComponents: { components: readonly Record<string, unknown>[] } }).updateComponents.components;

test("a surface whose ids already comply is served as it is", () => {
  const stored = report(body(["block_0", "block_1"]), content(2));
  const checked = inspectSurface(stored, "report");
  assert.ok("surface" in checked);
  assert.deepEqual(checked.surface.messages, stored.messages);
  assert.deepEqual(checkSurface(stored, "report"), stored);
});

test("a surface stored before UAX #31 is read with its component ids normalized and its data paths untouched", () => {
  const stored = report(body(["block-0", "block-1"]), content(2));
  const checked = inspectSurface(stored, "report");
  assert.ok("surface" in checked, "the legacy ids are not a refusal");
  assert.deepEqual(componentsOf(checked.surface).map((component) => component.id), ["root", "lead", "block_0", "block_1"]);
  assert.deepEqual(componentsOf(checked.surface)[0]?.children, ["lead", "block_0", "block_1"]);
  assert.deepEqual(componentsOf(checked.surface)[2]?.text, { "@path": "/content/blocks/0/text" });
  assert.deepEqual(checked.surface.messages[2], stored.messages[2], "the data model is served as stored");
});

test("an interview stored with a dotted question id keeps the question id in its prop and its paths", () => {
  const stored = {
    messages: [
      { version: "1.0", createSurface: { surfaceId: "interview:T1:4", catalogId: SURFACE_CATALOGS.interview } },
      {
        version: "1.0",
        updateComponents: {
          surfaceId: "interview:T1:4",
          components: [
            { id: "root", component: "Interview", children: ["q12.1", "submit"] },
            { id: "q12.1", component: "Question", questionId: "q12.1", kind: "text", text: { "@path": "/content/questions/q12.1/text" }, value: { "@path": "/draft/q12.1" }, state: { "@path": "/state/q12.1/state" }, blocking: false },
            { id: "submit", component: "Submit", label: "답변 보내기", enabled: { "@path": "/state/canSubmit" } },
          ],
        },
      },
      {
        version: "1.0",
        updateDataModel: {
          surfaceId: "interview:T1:4",
          path: "/",
          value: { content: { questions: { "q12.1": { text: "Ship it?" } } }, draft: { "q12.1": "" }, state: { "q12.1": { state: "open" }, canSubmit: false } },
        },
      },
    ],
  };
  const checked = inspectSurface(stored, "interview");
  assert.ok("surface" in checked);
  assert.deepEqual(componentsOf(checked.surface).map((component) => component.id), ["root", "q12_1", "submit"]);
  assert.equal(componentsOf(checked.surface)[1]?.questionId, "q12.1");
  assert.equal(checkSurface(stored, "report"), undefined, "an interview surface is not a report surface");
});

test("a component name outside the catalog, an undeclared prop or a wrong catalog is invalid", () => {
  const unknown = report([{ id: "root", component: "Report", children: ["lead"] }, { id: "lead", component: "Matrix", text: "x" }]);
  assert.deepEqual(inspectSurface(unknown, "report"), { reason: "invalid" });
  const extra = report([{ id: "root", component: "Report", children: ["lead"] }, { id: "lead", component: "Lead", text: "x", onPress: "run" }]);
  assert.deepEqual(inspectSurface(extra, "report"), { reason: "invalid" });
  const wrongCatalog = { messages: [{ ...report([]).messages[0], createSurface: { surfaceId: "report:T1:1", catalogId: SURFACE_CATALOGS.interview } }, ...report([]).messages.slice(1)] };
  assert.deepEqual(inspectSurface(wrongCatalog, "report"), { reason: "invalid" });
  const wrongRoot = report([{ id: "root", component: "Lead", text: "x" }]);
  assert.deepEqual(inspectSurface(wrongRoot, "report"), { reason: "invalid" });
});

test("a dangling binding, a dangling child, a cycle, an orphan or a deep chain is invalid", () => {
  const danglingBinding = report([{ id: "root", component: "Report", children: ["lead"] }, { id: "lead", component: "Lead", text: { "@path": "/content/missing" } }]);
  assert.deepEqual(inspectSurface(danglingBinding, "report"), { reason: "invalid" });
  const danglingChild = report([{ id: "root", component: "Report", children: ["lead"] }]);
  assert.deepEqual(inspectSurface(danglingChild, "report"), { reason: "invalid" });
  const cycle = report([{ id: "root", component: "Report", children: ["lead"] }, { id: "lead", component: "Report", text: "x", children: ["root"] }]);
  assert.deepEqual(inspectSurface(cycle, "report"), { reason: "invalid" });
  const orphan = report([{ id: "root", component: "Report", children: ["lead"] }, { id: "lead", component: "Lead", text: "x" }, { id: "lost", component: "Lead", text: "y" }]);
  assert.deepEqual(inspectSurface(orphan, "report"), { reason: "invalid" });
  const deep = report([{ id: "root", component: "Report", children: ["d0"] }, ...Array.from({ length: 9 }, (_, at) => ({ id: `d${at}`, component: "Report", text: "x", children: [`d${at + 1}`] })), { id: "d9", component: "Lead", text: "x" }]);
  assert.deepEqual(inspectSurface(deep, "report"), { reason: "invalid" }, "a chain deeper than the depth limit");
});

test("the message shape and the caps keep their own refusals", () => {
  const stored = report(body(["block_0"]), content(1));
  assert.equal(checkSurface(stored, "report")?.messages.length, 3);
  assert.deepEqual(inspectSurface({ messages: stored.messages.slice(0, 2) }, "report"), { reason: "invalid" });
  assert.deepEqual(inspectSurface({ ...stored, extra: true }, "report"), { reason: "invalid" });
  assert.deepEqual(inspectSurface({ messages: [{ ...stored.messages[0], version: "0.9" }, ...stored.messages.slice(1)] }, "report"), { reason: "invalid" });
  assert.deepEqual(inspectSurface({ messages: [stored.messages[0], stored.messages[1], { ...stored.messages[2], updateDataModel: { surfaceId: "report:T1:1", path: "/content", value: {} } }] }, "report"), { reason: "invalid" });

  const many = report([{ id: "root", component: "Report", children: Array.from({ length: SURFACE_LIMITS.components }, (_, at) => `c${at}`) }, ...Array.from({ length: SURFACE_LIMITS.components }, (_, at) => ({ id: `c${at}`, component: "Lead", text: "x" }))]);
  assert.deepEqual(inspectSurface(many, "report"), { reason: "limits" });
  const wide = Object.fromEntries(Array.from({ length: SURFACE_LIMITS.dataNodes }, (_, at) => [`n${at}`, at]));
  assert.deepEqual(inspectSurface(report(body(["block_0"]), { lead: "x", wide }), "report"), { reason: "limits" });
  assert.deepEqual(inspectSurface(report(body(["block_0"]), { lead: "x".repeat(SURFACE_LIMITS.bytes) }), "report"), { reason: "limits" });
});

test("the surface id has its own shape and a surface of one catalog is never read as the other", () => {
  const badId = report(body(["block_0"]), content(1));
  assert.deepEqual(inspectSurface({ messages: [{ ...badId.messages[0], createSurface: { surfaceId: "report T1", catalogId: SURFACE_CATALOGS.report } }, ...badId.messages.slice(1)] }, "report"), { reason: "invalid" });
  assert.equal(checkSurface(badId, "report")?.messages.length, 3);
  assert.equal(checkSurface(badId, "interview"), undefined);
});
