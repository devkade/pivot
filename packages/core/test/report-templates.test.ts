import assert from "node:assert/strict";
import { test } from "node:test";
import { checkReportParts, lowerReportSurface } from "../src/report-surface.ts";
import { reportTemplateExamples } from "./report-template-kit.ts";

for (const [kind, example] of Object.entries(reportTemplateExamples)) {
  test(`${kind} template example validates and lowers through the real Report path`, () => {
    const parts = checkReportParts(example.parts, undefined);
    if (kind === "code") assert.ok(parts.changed);
    if (kind === "research") assert.equal(parts.picture?.type, "chart");
    if (kind === "prototype") assert.match(example.text, /https:\/\//);
    if (kind === "plan") {
      assert.equal(parts.changed, undefined);
      assert.equal(parts.commands, undefined);
      assert.equal(parts.picture, undefined);
      assert.match(parts.how ?? "", /\| Step \| Branch \| Scope \| Depends on \| Done when \|/);
    }
    if (kind === "ops") {
      assert.match(example.evidence, /Synthetic before\/after/);
      assert.equal(parts.picture, undefined);
      assert.match(parts.how ?? "", /\| Probe \| Before \| After \|/);
    }
    const surface = lowerReportSurface({ ticketId: `example-${kind}`, seq: 1, text: example.text, evidence: example.evidence, parts, picture: undefined });
    const components = surface.messages.flatMap((message) => "updateComponents" in message ? message.updateComponents.components : []);
    assert.equal(components[0]?.component, "Report");
    assert.equal(components[1]?.component, "Lead");
    assert.equal(components.filter((component) => component.component === "Picture").length, parts.picture === undefined ? 0 : 1);
    const data = surface.messages.find((message) => "updateDataModel" in message);
    assert.ok(data && "updateDataModel" in data);
    assert.deepEqual(data.updateDataModel.value, { content: { lead: example.text, ...parts, evidence: example.evidence } });
    assert.notEqual(parts.picture?.type, "table", "ordinary tables do not consume the picture slot");
    const tableRows = (parts.how ?? "").split("\n").filter((line) => line.startsWith("|"));
    for (const row of tableRows) {
      const cells = row.split("|").slice(1, -1).map((cell) => cell.trim());
      assert.ok(cells.length <= 5);
      assert.ok(cells.every((cell) => cell.length <= 20));
    }
  });
}
