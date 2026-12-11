import assert from "node:assert/strict";
import { test } from "node:test";
import { SURFACE_CATALOGS } from "@pivot/extension-api";
import { CoreError } from "../src/errors.ts";
import { checkReportParts, lowerReportSurface, tryLowerReportSurface } from "../src/report-surface.ts";
import { checkSurface } from "../src/surface-schema.ts";

const picture = { type: "structure", nodes: [{ id: "build", label: "build" }, { id: "pass", label: "pass" }], edges: [{ from: "build", to: "pass" }] } as const;

const parts = {
  how: "Rebuilt the wrapper.",
  changed: { lines: ["+ added.ts", "- removed.ts"], files: ["added.ts"] },
  commands: [{ command: "pnpm run check", output: ["2065 pass"] }],
  next: {
    question: "Ship it?",
    options: [
      { key: "a", label: "Ship", result: "merges", recommended: true },
      { key: "b", label: "Hold", result: "waits" },
    ],
  },
  differences: "None.",
} as const;

const invalid = (error: unknown): boolean => error instanceof CoreError && error.code === "invalid_input";

test("parts may carry one picture; two pictures are refused", () => {
  assert.deepEqual(checkReportParts({ ...parts, picture }, undefined).picture, picture);
  assert.throws(() => checkReportParts({ ...parts, picture }, picture), invalid);
});

test("next options are 2–5, unique, and recommend at most one", () => {
  assert.throws(() => checkReportParts({ next: { question: "q", options: [{ key: "a", label: "A", result: "a" }] } }, undefined), invalid);
  assert.throws(
    () => checkReportParts({ next: { question: "q", options: [{ key: "a", label: "A", result: "a" }, { key: "a", label: "B", result: "b" }] } }, undefined),
    invalid,
  );
  assert.throws(
    () =>
      checkReportParts(
        { next: { question: "q", options: [{ key: "a", label: "A", result: "a", recommended: true }, { key: "b", label: "B", result: "b", recommended: true }] } },
        undefined,
      ),
    invalid,
  );
});

test("a command may have no output, and a file-only change is a change", () => {
  assert.doesNotThrow(() => checkReportParts({ commands: [{ command: "mkdir build", output: [] }] }, undefined));
  assert.doesNotThrow(() => checkReportParts({ changed: { lines: [], files: ["added.ts"] } }, undefined));
});

test("parts are capped at 64 KiB and a change needs lines or files", () => {
  const huge = { commands: Array.from({ length: 20 }, () => ({ command: "x", output: Array.from({ length: 200 }, () => "y".repeat(400)) })) };
  assert.throws(() => checkReportParts(huge, undefined), invalid);
  assert.throws(() => checkReportParts({ changed: { lines: [], files: [] } }, undefined), invalid);
});

test("an option's preview is checked as a picture", () => {
  const badPreview = { next: { question: "q", options: [{ key: "a", label: "A", result: "a", preview: { type: "sequence", actors: ["a"], messages: [{ from: "a", to: "b", label: "x" }] } }, { key: "b", label: "B", result: "b" }] } };
  assert.throws(() => checkReportParts(badPreview, undefined), invalid);
});

test("empty evidence adds no Evidence part", () => {
  const surface = lowerReportSurface({ ticketId: "T1", seq: 1, text: "done", evidence: "", parts: undefined, picture: undefined });
  const update = surface.messages.find((message) => "updateComponents" in message);
  assert.ok(update !== undefined && "updateComponents" in update);
  assert.equal(update.updateComponents.components.some((component) => component.component === "Evidence"), false);
});

test("a lowered surface is three v1.0 messages in the fixed order", () => {
  const surface = lowerReportSurface({ ticketId: "T1", seq: 4, text: "The build passes.", evidence: "2065 pass", parts: { ...parts, picture }, picture: undefined });
  assert.equal(surface.messages.length, 3);
  const create = surface.messages.find((message) => "createSurface" in message);
  const update = surface.messages.find((message) => "updateComponents" in message);
  const data = surface.messages.find((message) => "updateDataModel" in message);
  assert.ok(create !== undefined && "createSurface" in create);
  assert.ok(update !== undefined && "updateComponents" in update);
  assert.ok(data !== undefined && "updateDataModel" in data);
  assert.equal(create.version, "1.0");
  assert.equal(create.createSurface.catalogId, SURFACE_CATALOGS.report);
  assert.equal(create.createSurface.surfaceId, "report:T1:4");
  const components = update.updateComponents.components;
  assert.deepEqual(components[0], { id: "root", component: "Report", children: ["lead", "how", "changed", "picture", "commands", "evidence", "next", "differences"] });
  assert.equal(components.filter((component) => component.component === "Picture").length, 1);
  const value = data.updateDataModel.value;
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value) && "content" in value);
  const content = value.content;
  assert.ok(content !== null && typeof content === "object" && !Array.isArray(content));
  assert.ok("lead" in content && "how" in content && "evidence" in content && "differences" in content);
  assert.equal(content.lead, "The build passes.");
  assert.equal(content.how, "Rebuilt the wrapper.");
  assert.equal(content.evidence, "2065 pass");
  assert.equal(content.differences, "None.");
});

test("a stored surface reads back only when it is the one Report surface", () => {
  const surface = lowerReportSurface({ ticketId: "T1", seq: 4, text: "done", evidence: null, parts: undefined, picture });
  assert.equal(checkSurface(surface, "report")?.messages.length, 3);
  assert.equal(checkSurface({ messages: [] }, "report"), undefined);
  assert.equal(checkSurface({ messages: surface.messages.map((message) => ({ ...message, version: "v0.9" })) }, "report"), undefined);
});

test("every current or stored picture kind lowers to the same one Picture part", () => {
  const pictures = [
    { type: "tree", lines: ["src/"] },
    { type: "diff", lines: ["+ one"] },
    { type: "code", lines: ["const x = 1;"] },
    { type: "sequence", actors: ["person", "executor"], messages: [{ from: "person", to: "executor", label: "fix it" }] },
    { type: "structure", nodes: [{ id: "api", label: "api" }, { id: "core", label: "core" }], edges: [{ from: "api", to: "core" }] },
    // Read-only history: a structure written before it was a graph still lowers to the one Picture part.
    { type: "structure", columns: [["api"], ["core", "console"]] },
    { type: "table", columns: ["step", "result"], rows: [["build", "pass"]] },
    { type: "chart", variant: "bar", categories: ["before", "after"], series: [{ name: "pass", values: [178, 181] }] },
    { type: "chart", variant: "scatter", series: [{ name: "points", points: [{ x: 1, y: 2 }] }] },
    { type: "mermaid", source: "flowchart LR\n A --> B" },
    { type: "file", path: "out/report.html", kind: "html" },
  ] as const;
  for (const picture of pictures) {
    const surface = lowerReportSurface({ ticketId: "T1", seq: 1, text: "done", evidence: null, parts: undefined, picture });
    const update = surface.messages.find((message) => "updateComponents" in message);
    assert.ok(update !== undefined && "updateComponents" in update);
    assert.equal(update.updateComponents.components.filter((component) => component.component === "Picture").length, 1, picture.type);
    const data = surface.messages.find((message) => "updateDataModel" in message);
    assert.ok(data !== undefined && "updateDataModel" in data);
    const value = data.updateDataModel.value as Record<string, Record<string, unknown>>;
    assert.deepEqual(value.content?.picture, picture);
  }
});

test("a text-only Report is a lead and an evidence fold, with no empty part", () => {
  const surface = lowerReportSurface({ ticketId: "T1", seq: 1, text: "done", evidence: "ran it", parts: undefined, picture: undefined });
  const update = surface.messages.find((message) => "updateComponents" in message);
  assert.ok(update !== undefined && "updateComponents" in update);
  assert.deepEqual(update.updateComponents.components.map((component) => component.component), ["Report", "Lead", "Evidence"]);
});

test("the same Report lowers to byte-identical messages", () => {
  const input = { ticketId: "T1", seq: 4, text: "The build passes.", evidence: "2065 pass", parts, picture } as const;
  assert.equal(JSON.stringify(lowerReportSurface(input)), JSON.stringify(lowerReportSurface(input)));
});

test("a valid Report whose summary cannot fit the optional surface is accepted without one", () => {
  const base = { ticketId: "T1", seq: 1, evidence: null, parts: undefined, picture: undefined } as const;
  assert.equal(tryLowerReportSurface({ ...base, text: "x".repeat(70_000) }), undefined, "over the byte cap");
  assert.equal(tryLowerReportSurface({ ...base, text: "done", parts: { how: "x".repeat(70_000) } }), undefined, "over the byte cap through the parts too");
  assert.ok(tryLowerReportSurface({ ...base, text: "done" }) !== undefined, "a normal Report still lowers");
  assert.throws(() => lowerReportSurface({ ...base, text: "x".repeat(70_000) }), invalid);
});
