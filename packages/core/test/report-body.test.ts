// A new Report gives its body as ordered blocks: prose, pictures, changes and commands in the order it sends them. The
// fixed section order and the one-picture rule are the older `parts` form, which keeps lowering to exactly what it did.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isValidUax31Identifier } from "@pivot/a2ui";
import { SURFACE_CATALOGS } from "@pivot/extension-api";
import { checkReportBody, checkReportParts, lowerReportSurface } from "../src/report-surface.ts";
import { CoreError } from "../src/errors.ts";
import { checkSurface } from "../src/surface-schema.ts";

const flow = { type: "pele", source: "flowchart LR\nperson -->|asks| core" } as const;
const chart = { type: "chart", variant: "bar", categories: ["before", "after"], series: [{ name: "pass", values: [1, 2] }] } as const;

const body = [
  { kind: "markdown", text: "The first claim." },
  { kind: "picture", picture: flow },
  { kind: "markdown", text: "What the picture shows." },
  { kind: "picture", picture: chart },
  { kind: "changed", lines: ["+ added.ts"], files: ["added.ts"] },
  { kind: "commands", items: [{ command: "pnpm test", output: ["1 pass"] }] },
  { kind: "next", question: "Ship it?", options: [{ key: "a", label: "Ship", result: "merges" }, { key: "b", label: "Hold", result: "waits" }] },
] as const;

const lowered = (blocks: unknown, evidence: string | null = null) =>
  lowerReportSurface({ ticketId: "T1", seq: 1, text: "done", evidence, body: checkReportBody(blocks), parts: undefined, picture: undefined });

const componentsOf = (surface: ReturnType<typeof lowerReportSurface>) => {
  const update = surface.messages.find((message) => "updateComponents" in message);
  assert.ok(update !== undefined && "updateComponents" in update);
  return update.updateComponents.components;
};

const contentOf = (surface: ReturnType<typeof lowerReportSurface>) => {
  const data = surface.messages.find((message) => "updateDataModel" in message);
  assert.ok(data !== undefined && "updateDataModel" in data);
  const value = data.updateDataModel.value as Record<string, Record<string, unknown>>;
  return value.content ?? {};
};

test("an ordered body lowers its blocks in the order it sent them, with more than one picture", () => {
  assert.deepEqual(checkReportBody(body), body, "the blocks a model wrote are the blocks the surface carries");
  const surface = lowered(body);
  assert.deepEqual(
    componentsOf(surface).map((component) => component.component),
    ["Report", "Lead", "Prose", "Picture", "Prose", "Picture", "Changed", "Commands", "Next"],
  );
  assert.deepEqual(
    componentsOf(surface)[0]?.children,
    ["lead", "block_0", "block_1", "block_2", "block_3", "block_4", "block_5", "block_6"],
  );
  const content = contentOf(surface);
  assert.equal(content.lead, "done");
  const blocks = content.blocks as readonly Record<string, unknown>[];
  assert.deepEqual(blocks.map((block) => block.kind), ["markdown", "picture", "markdown", "picture", "changed", "commands", "next"]);
  assert.deepEqual(blocks[0]?.text, "The first claim.");
  assert.deepEqual(blocks[1]?.picture, flow);
  assert.deepEqual(blocks[3]?.picture, chart, "a second picture is a block like the first, not a slot");
});

test("every component id a body lowers to is a UAX #31 identifier, with the data paths left as they were", () => {
  const surface = lowered(body);
  const components = componentsOf(surface);
  for (const component of components) assert.ok(isValidUax31Identifier(component.id), `component id ${component.id}`);
  assert.deepEqual(components.map((component) => component.id), ["root", "lead", "block_0", "block_1", "block_2", "block_3", "block_4", "block_5", "block_6"]);
  assert.equal(components[2]?.component, "Prose");
  assert.deepEqual(components[2]?.text, { "@path": "/content/blocks/0/text" }, "a component's data path keeps the index it always had");
});

test("an ordered body's surface reads back through the one report catalog", () => {
  const surface = lowered([{ kind: "markdown", text: "Only prose." }]);
  assert.equal(checkSurface(surface, "report")?.messages.length, 3);
  const create = surface.messages[0];
  assert.equal(create !== undefined && "createSurface" in create ? create.createSurface.catalogId : undefined, SURFACE_CATALOGS.report);
});

test("the lead stays first, prose follows in the author's order, and evidence folds last", () => {
  const surface = lowered([{ kind: "markdown", text: "Only prose." }], "ran it");
  assert.deepEqual(componentsOf(surface).map((component) => component.component), ["Report", "Lead", "Prose", "Evidence"]);
  assert.deepEqual(componentsOf(surface)[0]?.children, ["lead", "block_0", "evidence"]);
});

test("a Report with no body lowers to exactly the parts it always did", () => {
  const picture = { type: "sequence", actors: ["person", "executor"], messages: [{ from: "person", to: "executor", label: "fix it" }] } as const;
  const parts = checkReportParts({ how: "Rebuilt the wrapper.", commands: [{ command: "pnpm test", output: ["1 pass"] }] }, picture);
  const surface = lowerReportSurface({ ticketId: "T1", seq: 4, text: "The build passes.", evidence: "1 pass", parts, picture });
  assert.deepEqual(surface.messages[0], { version: "1.0", createSurface: { surfaceId: "report:T1:4", catalogId: SURFACE_CATALOGS.report } });
  assert.deepEqual(componentsOf(surface), [
    { id: "root", component: "Report", children: ["lead", "how", "picture", "commands", "evidence"] },
    { id: "lead", component: "Lead", text: { "@path": "/content/lead" } },
    { id: "how", component: "How", text: { "@path": "/content/how" } },
    { id: "picture", component: "Picture", picture: { "@path": "/content/picture" } },
    { id: "commands", component: "Commands", items: { "@path": "/content/commands" } },
    { id: "evidence", component: "Evidence", text: { "@path": "/content/evidence" } },
  ]);
  assert.deepEqual(contentOf(surface), {
    lead: "The build passes.",
    how: "Rebuilt the wrapper.",
    picture,
    commands: [{ command: "pnpm test", output: ["1 pass"] }],
    evidence: "1 pass",
  });
});

const invalid = (error: unknown): boolean => error instanceof CoreError && error.code === "invalid_input";

test("an empty body, a block over its text limit, or a changed block with nothing in it is refused", () => {
  assert.throws(() => checkReportBody([]), invalid);
  assert.throws(() => checkReportBody([{ kind: "markdown", text: "" }]), invalid);
  assert.throws(() => checkReportBody([{ kind: "markdown", text: "x".repeat(4_001) }]), invalid);
  assert.throws(() => checkReportBody([{ kind: "changed", lines: [], files: [] }]), invalid);
  assert.throws(() => checkReportBody([{ kind: "commands", items: [] }]), invalid);
  assert.throws(() => checkReportBody(Array.from({ length: 25 }, () => ({ kind: "markdown", text: "x" }))), invalid);
  assert.throws(() => checkReportBody([{ kind: "summary", text: "x" }]), invalid, "the block kinds are closed");
});

test("a next block keeps 2–5 unique choices, at most one recommendation, and no preview picture", () => {
  const next = (options: readonly unknown[]) => checkReportBody([{ kind: "next", question: "q", options }]);
  assert.throws(() => next([{ key: "a", label: "A", result: "a" }]), invalid);
  assert.throws(() => next([{ key: "a", label: "A", result: "a" }, { key: "a", label: "B", result: "b" }]), invalid);
  assert.throws(() => next([{ key: "a", label: "A", result: "a", recommended: true }, { key: "b", label: "B", result: "b", recommended: true }]), invalid);
  assert.throws(() => next([{ key: "a", label: "A", result: "a", preview: flow }, { key: "b", label: "B", result: "b" }]), invalid, "a new Report's next choices carry no preview");
  assert.doesNotThrow(() => next([{ key: "a", label: "A", result: "a", recommended: true }, { key: "b", label: "B", result: "b" }]));
});

test("a body is capped at 64 KiB, like the parts it replaces", () => {
  assert.throws(() => checkReportBody(Array.from({ length: 23 }, () => ({ kind: "markdown", text: "y".repeat(4_000) }))), invalid);
});

test("a body's pictures are checked like any other picture", () => {
  assert.throws(() => checkReportBody([{ kind: "picture", picture: { type: "structure", nodes: [{ id: "a", label: "A" }], edges: [{ from: "a", to: "b" }] } }]), invalid);
  assert.throws(() => checkReportBody([{ kind: "picture", picture: { type: "structure", columns: [["api"]] } }]), /pele/);
  assert.throws(() => checkReportBody([{ kind: "picture", picture: { type: "table", columns: ["a"], rows: [["1"]] } }]), /Markdown/);
});
