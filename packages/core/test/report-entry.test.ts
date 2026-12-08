import assert from "node:assert/strict";
import { test } from "node:test";
import { reportOf } from "../src/report-entry.ts";
import { lowerReportSurface, surfaceJson } from "../src/report-surface.ts";

const picture = { type: "tree", lines: ["+ added.ts"] } as const;

const stored = surfaceJson(
  lowerReportSurface({ ticketId: "T1", seq: 1, state: "ready", text: "done", evidence: "ran it", parts: { how: "rebuilt it" }, picture: undefined, at: 1 }),
);

const data = (fields: Record<string, unknown>) => ({ ticketId: "T1", state: "ready", text: "done", evidence: "ran it", seq: 1, at: 1, ...fields });

test("a valid stored surface is served as stored", () => {
  const report = reportOf(data({ surface: stored })).report;
  assert.deepEqual(report?.surface?.messages, stored.messages);
  assert.equal(report?.surfaceUnreadable, undefined);
});

test("an invalid stored surface is marked unreadable and never regenerated", () => {
  const report = reportOf(data({ surface: { messages: [] }, picture })).report;
  assert.equal(report?.surface, undefined, "the broken surface is not replaced by a regenerated one");
  assert.equal(report?.surfaceUnreadable, true, "the page is told to draw the fallback note");
  assert.deepEqual(report?.picture, picture, "the legacy picture still draws in the plain layout");
  assert.equal(report?.text, "done");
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
