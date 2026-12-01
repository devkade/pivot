import assert from "node:assert/strict";
import { test } from "node:test";
import { expandReportSurface, REPORT_CATALOG_ID } from "@pivot/extension-api";
import { reportModel } from "../src/server/static/parts/report-surface.js";
import * as model from "../src/server/static/state/model.js";

test("the report model uses fixed bindings and falls back on version or catalog skew", () => {
  const value = {
    lead: "<b>A literal string</b>", how: "Checked the build", changed: { lines: [], files: [] },
    picture: { type: "code", lines: ["done"] }, commands: [], next: { question: "What next?", options: [] }, differences: "none",
  };
  const surface = expandReportSurface({ messages: [
    { version: "v0.9", createSurface: { surfaceId: "report", catalogId: REPORT_CATALOG_ID } },
    { version: "v0.9", updateComponents: { surfaceId: "report", components: [{ id: "root", component: "Report" }] } },
    { version: "v0.9", updateDataModel: { surfaceId: "report", path: "/", value } },
  ] });
  assert.deepEqual(reportModel(surface), value);
  assert.equal(reportModel(undefined), null);
  assert.equal(reportModel({ messages: surface.messages.slice(0, 2) }), null);
  const [create, components, model] = surface.messages;
  assert.equal(reportModel({ messages: [{ ...create, version: "v1.0" }, components, model] }), null);
  assert.equal(reportModel({ messages: [{ ...create, createSurface: { ...create.createSurface, catalogId: "unknown" } }, components, model] }), null);
  const [root, ...parts] = components.updateComponents.components;
  root.children.reverse();
  assert.equal(reportModel(surface), null);
  root.children.reverse();
  Object.assign(parts[0]!, { component: "HTML" });
  assert.equal(reportModel(surface), null);
});

test("the macro and the page accept an omitted Next without a dangling binding", () => {
  const value = {
    lead: "The build passes", how: "Rebuilt", changed: { lines: [], files: [] },
    picture: { type: "code", lines: [] }, commands: [], differences: "none",
  };
  const surface = expandReportSurface({ messages: [
    { version: "v0.9", createSurface: { surfaceId: "report", catalogId: REPORT_CATALOG_ID } },
    { version: "v0.9", updateComponents: { surfaceId: "report", components: [{ id: "root", component: "Report" }] } },
    { version: "v0.9", updateDataModel: { surfaceId: "report", path: "/", value } },
  ] });
  const [root, ...parts] = surface.messages[1].updateComponents.components;
  assert.ok(!root.children.includes("next"));
  assert.ok(parts.every((part) => part.id !== "next"));
  assert.deepEqual(reportModel(surface), value);
});

test("report kind comes from the state or a canonical blocking question", () => {
  const question = "question q1 (blocking): Which option?";
  assert.equal(model.reportKind("ready", "Done"), "complete");
  assert.equal(model.reportKind("blocked", "Waiting"), "choice");
  assert.equal(model.reportKind("ready", `Summary\n${question}`), "choice");
  assert.equal(model.reportKind("progress", question), "choice");
  assert.equal(model.reportKind("progress", "question q1 (non-blocking): Which option?\nquestion q2 withdrawn: Old question"), undefined);
  assert.equal(model.reportKind("ready", `Evidence quotes ${question}`), "complete");
});

test("a lead replaces just the summary, not the question, withdrawal or evidence", () => {
  const tail = "question q1 (blocking): Which option?\nquestion q2 withdrawn: Old question\nevidence: tests pass";
  const body = `Summary\n${tail}`;
  assert.equal(model.reportBodyWithLead(body, true), tail);
  assert.equal(model.reportBodyWithLead(body, false), body);
  assert.equal(model.reportBodyWithLead("Summary only", true), "");
});
