import assert from "node:assert/strict";
import { test } from "node:test";
import { expandReportSurface, REPORT_CATALOG_ID } from "@pivot/extension-api";
import { reportModel } from "../src/server/static/parts/report-surface.js";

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
