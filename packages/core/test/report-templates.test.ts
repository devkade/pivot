import assert from "node:assert/strict";
import { test } from "node:test";
import { checkReportBody, lowerReportSurface } from "../src/report-surface.ts";
import type { ReportBlock } from "@pivot/extension-api";
import { reportTemplateExamples } from "./report-template-kit.ts";

const kindsOf = (body: readonly ReportBlock[], kind: ReportBlock["kind"]): readonly ReportBlock[] => body.filter((block) => block.kind === kind);
const picturesOf = (body: readonly ReportBlock[]) => kindsOf(body, "picture").flatMap((block) => (block.kind === "picture" ? [block.picture] : []));
const markdownOf = (body: readonly ReportBlock[]) => kindsOf(body, "markdown").flatMap((block) => (block.kind === "markdown" ? [block.text] : []));

for (const [kind, example] of Object.entries(reportTemplateExamples)) {
  test(`${kind} template example validates and lowers through the real Report path`, () => {
    const body = checkReportBody(example.body);
    if (kind === "code") {
      assert.equal(kindsOf(body, "changed").length, 1, "a code Report says what changed");
      const [graph] = picturesOf(body);
      assert.equal(graph?.type, "structure", "the flow is a real graph");
      assert.ok(graph?.type === "structure" && "nodes" in graph && graph.edges.length > 0, "a structure with no edges proves nothing");
    }
    if (kind === "research") assert.equal(picturesOf(body).some((picture) => picture.type === "chart"), true);
    if (kind === "prototype") {
      assert.match(example.text, /https:\/\//);
      const [graph] = picturesOf(body);
      assert.equal(graph?.type, "structure");
      assert.ok(graph?.type === "structure" && "edges" in graph && graph.edges.length >= 3, "the prototype example draws a flow, not four unrelated boxes");
      assert.ok(graph?.type === "structure" && "edges" in graph && graph.edges.every((edge) => edge.label !== undefined), "every step says what moves the user on");
    }
    if (kind === "plan") {
      assert.equal(kindsOf(body, "changed").length, 0, "a plan proposes no changes to report as made");
      assert.equal(kindsOf(body, "commands").length, 0);
      assert.equal(picturesOf(body).length, 0);
      assert.match(markdownOf(body).join("\n"), /\| Step \| Branch \| Scope \| Depends on \| Done when \|/);
    }
    if (kind === "ops") {
      assert.match(example.evidence, /Synthetic before\/after/);
      assert.match(markdownOf(body).join("\n"), /\| Probe \| Before \| After \|/);
    }
    const surface = lowerReportSurface({ ticketId: `example-${kind}`, seq: 1, text: example.text, evidence: example.evidence, body, parts: undefined, picture: undefined });
    const components = surface.messages.flatMap((message) => ("updateComponents" in message ? message.updateComponents.components : []));
    assert.equal(components[0]?.component, "Report");
    assert.equal(components[1]?.component, "Lead");
    assert.equal(components.filter((component) => component.component === "Picture").length, picturesOf(body).length, "every picture block draws");
    assert.equal(components.filter((component) => component.component === "Prose").length, markdownOf(body).length);
    const data = surface.messages.find((message) => "updateDataModel" in message);
    assert.ok(data && "updateDataModel" in data);
    assert.deepEqual(data.updateDataModel.value, { content: { lead: example.text, blocks: body, evidence: example.evidence } });
    const tableRows = markdownOf(body).join("\n").split("\n").filter((line) => line.startsWith("|"));
    for (const row of tableRows) {
      const cells = row.split("|").slice(1, -1).map((cell) => cell.trim());
      assert.ok(cells.length <= 5);
      assert.ok(cells.every((cell) => cell.length <= 20));
    }
  });
}
