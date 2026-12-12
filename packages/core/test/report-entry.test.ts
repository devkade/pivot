import assert from "node:assert/strict";
import { test } from "node:test";
import { reportOf } from "../src/report-entry.ts";
import { lowerReportSurface, surfaceJson } from "../src/report-surface.ts";

const picture = { type: "tree", lines: ["+ added.ts"] } as const;

const stored = surfaceJson(
  lowerReportSurface({ ticketId: "T1", seq: 1, text: "done", evidence: "ran it", parts: { how: "rebuilt it" }, picture: undefined }),
);

const data = (fields: Record<string, unknown>) => ({ ticketId: "T1", state: "ready", text: "done", evidence: "ran it", seq: 1, at: 1, ...fields });

test("plain and implicit blocked questions, including legacy entries, expose an answerable text Interview", () => {
  for (const fields of [
    { state: "progress", text: "work continues", question: "Which range?", opened: "q1", blocking: false },
    { state: "blocked", text: "Which environment?", opened: "q1" },
  ]) {
    const report = reportOf(data(fields)).report;
    const messages = report?.interview?.messages ?? [];
    const update = messages.find((message) => "updateComponents" in message);
    assert.ok(update !== undefined && "updateComponents" in update);
    const question = update.updateComponents.components.find((component) => component.component === "Question");
    assert.equal(question?.questionId, "q1");
    assert.equal(question?.kind, "text", "no choices are fabricated from prose");
    assert.equal(question?.blocking, fields.state === "blocked");
    assert.ok(update.updateComponents.components.some((component) => component.component === "Submit"));
  }
  assert.equal(reportOf(data({ state: "progress", text: "ordinary heartbeat" })).report?.interview, undefined);
  assert.equal(reportOf(data({ state: "blocked", question: "Which?", opened: "q1", interview: { messages: [] } })).report?.interview, undefined, "an invalid stored Interview is not regenerated");
});

test("a valid stored surface is served as stored", () => {
  const report = reportOf(data({ surface: stored })).report;
  assert.deepEqual(report?.surface?.messages, stored.messages);
  assert.equal(report?.surfaceUnreadable, undefined);
});

test("an invalid stored surface is marked unreadable and never regenerated", () => {
  const report = reportOf(data({ surface: { messages: [] }, picture })).report;
  assert.equal(report?.surface, undefined, "the broken surface is not replaced by a regenerated one");
  assert.deepEqual(report?.surfaceUnreadable, { reason: "invalid" }, "the page is told why to draw the fallback note");
  assert.deepEqual(report?.picture, picture, "the legacy picture still draws in the plain layout");
  assert.equal(report?.text, "done");
});

test("a refused stored surface carries its id and why, and the payload never reaches the page", () => {
  const create = { version: "1.0", createSurface: { surfaceId: "report:T1:9", catalogId: "https://example.org/pivot/catalogs/report/v1" } };
  const invalid = reportOf(data({ surface: { messages: [create] } })).report;
  assert.equal(invalid?.surface, undefined);
  assert.deepEqual(invalid?.surfaceUnreadable, { surfaceId: "report:T1:9", reason: "invalid" }, "the trace can name the Report it fell back from");
  assert.deepEqual(Object.keys(invalid ?? {}).sort(), ["evidence", "receivedAt", "seq", "state", "surfaceUnreadable", "text", "ticketId"].sort(), "no part of the refused payload is served");

  const oversized = JSON.parse(JSON.stringify(stored)) as { messages: { updateDataModel?: { value?: unknown } }[] };
  const model = oversized.messages.find((message) => message.updateDataModel !== undefined);
  assert.ok(model?.updateDataModel !== undefined);
  model.updateDataModel.value = { content: { lead: "x".repeat(70_000) } };
  const limited = reportOf(data({ surface: oversized })).report;
  assert.equal(limited?.surface, undefined);
  assert.deepEqual(limited?.surfaceUnreadable, { surfaceId: "report:T1:1", reason: "limits" });
});

test("a legacy Report's unreadable picture lowers to a marker, for an unknown kind and a known one's old form", () => {
  const cases = [
    [{ type: "holo", lines: [] }, "holo"],
    [{ type: "tree" }, "tree"],
  ] as const;
  for (const [source, kind] of cases) {
    const report = reportOf({ ticketId: "T1", state: "ready", text: "done", evidence: "ran it", seq: 2, at: 1, picture: source }).report;
    assert.equal(report?.picture, undefined, `${kind}: an unreadable picture is not served as a drawable one`);
    assert.equal(report?.pictureUnreadable, kind);
    const messages = report?.surface?.messages ?? [];
    assert.equal(messages.length, 3);
    const update = messages.find((message) => "updateComponents" in message);
    assert.ok(update !== undefined && "updateComponents" in update);
    assert.equal(update.updateComponents.components.some((component) => component.component === "Picture"), true, `${kind}: the lowered surface still has a picture part`);
    const model = messages.find((message) => "updateDataModel" in message);
    assert.ok(model !== undefined && "updateDataModel" in model);
    assert.deepEqual((model.updateDataModel.value as { content: { picture: unknown } }).content.picture, { type: "unreadable", kind }, `${kind}: the marker cannot be mistaken for a drawable type`);
  }
});

test("a refused picture kind is bounded before it reaches the page", () => {
  const report = reportOf({ ticketId: "T1", state: "ready", text: "done", picture: { type: "x".repeat(100) } }).report;
  assert.equal(report?.pictureUnreadable, "x".repeat(32));
});

test("an absent surface is lowered from the legacy picture", () => {
  const report = reportOf(data({ picture })).report;
  assert.equal(report?.surface?.messages.length, 3);
  assert.equal(report?.surfaceUnreadable, undefined, "an absent surface is not a broken one");
});

test("an absent surface that cannot fit the limits is plain text, not a broken surface", () => {
  const evidence = "x".repeat(70_000);
  const report = reportOf(data({ evidence })).report;
  assert.equal(report?.surface, undefined);
  assert.equal(report?.surfaceUnreadable, undefined, "an optional surface over a cap is not an error");
  assert.equal(report?.text, "done");
  assert.equal(report?.evidence, evidence);
});

test("a record from before surfaces, with no ticket id, keeps its summary and evidence", () => {
  const report = reportOf({ state: "ready", text: "done", evidence: "ran it" }).report;
  assert.equal(report?.surface, undefined);
  assert.equal(report?.surfaceUnreadable, undefined);
  assert.equal(report?.evidence, "ran it");
});

test("a stored note is served as a note, and an unmarked progress Report never becomes one", () => {
  assert.equal(reportOf(data({ state: "progress", note: true })).report?.note, true, "the news form keeps the mark the core stored");
  for (const fields of [{ state: "progress" }, { state: "progress", note: false }, { state: "progress", heartbeat: true }, { state: "progress", note: "yes" }]) {
    const report = reportOf(data(fields)).report;
    assert.equal(report?.note, undefined, `${JSON.stringify(fields)}: only a stored true is a note`);
  }
  assert.equal(reportOf(data({ state: "progress", heartbeat: true })).report?.heartbeat, true, "a heartbeat is still its own mark");
});
