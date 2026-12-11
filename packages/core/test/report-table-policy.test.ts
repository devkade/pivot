// New Reports write tables as Markdown; stored table pictures remain a readable wire format.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { CoreError } from "../src/errors.ts";
import { reportOf } from "../src/report-entry.ts";
import { checkReportPicture, readReportPicture } from "../src/report-picture.ts";
import { reportPictureSchema } from "../src/report-picture-schema.ts";
import { checkReportParts } from "../src/report-surface.ts";
import { checkInterviewInput } from "../src/interview-surface.ts";
import { observedTelemetry, say, scripted, SOURCE, whenAssigned, withPivot, withTimeout } from "./kit.ts";

const table = { type: "table", columns: ["Step", "Proof"], rows: [["build", "[log](https://example.org/log)"]] } as const;
const markdown = "| Step | Proof |\n| --- | --- |\n| build | [log](https://example.org/log) |";
const tableError = (error: unknown): boolean => error instanceof CoreError && error.code === "invalid_input" && /Markdown.*(?:text|how)/i.test(error.message);

test("the advertised picture schema excludes tables and explains the Markdown path", () => {
  assert.equal(compile(reportPictureSchema).validate(table).ok, false);
  assert.match(String(reportPictureSchema.description ?? ""), /Markdown.*(?:text|how)/i);
  assert.equal(compile(reportPictureSchema).validate({ type: "structure", columns: [["web"], ["api"]] }).ok, true);
});

test("new table pictures are refused with actionable guidance in every Report slot", () => {
  assert.throws(() => checkReportPicture(table), tableError);
  assert.throws(() => checkReportParts({ picture: table }, undefined), tableError);
  const options = [{ key: "a", label: "A", result: "a", preview: table }, { key: "b", label: "B", result: "b" }];
  assert.throws(() => checkReportParts({ next: { question: "Next?", options } }, undefined), tableError);
  assert.throws(() => checkInterviewInput({ questions: [{ text: "Next?", options }] }), tableError);
});

test("stored table pictures retain their data, while malformed old tables are refused", () => {
  assert.deepEqual(readReportPicture(table), table);
  assert.equal(readReportPicture({ ...table, rows: [["only one cell"]] }), undefined);
  const report = reportOf({ state: "ready", text: "Old results", ticketId: "T1", seq: 1, picture: table }).report;
  assert.deepEqual(report?.picture, table);
  assert.equal(report?.pictureUnreadable, undefined);
  assert.ok(report?.surface, "an old Report still lowers its table to a readable surface");
});

test("report rejects table submissions before storing and accepts Markdown in text and how", async () => {
  const telemetry = observedTelemetry();
  const main = scripted(() => say("ok"));
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const trigger = await pivot.messenger.emit({ text: "table work", addressed: false });
    const { ticketId } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "table work" });
    await whenAssigned(pivot, telemetry, ticketId);
    for (const extra of [{ picture: table }, { parts: { picture: table } }]) {
      await assert.rejects(pivot.core.report({ ticketId, state: "progress", text: "results", ...extra } as never), tableError);
    }
    assert.deepEqual(await pivot.core.report({ ticketId, state: "progress", text: markdown, parts: { how: markdown } }), { result: "accepted", stage: "open" });
    await withTimeout(main.whenCalls(1), "the Markdown report relay");
    const reports = (await pivot.core.entries({ conversation: "main", limit: 20 })).items.filter((entry) => entry.kind === "report");
    assert.equal(reports.length, 1, "refused tables did not create Report entries");
    assert.equal(reports[0]?.report?.text, markdown);
    assert.equal(reports[0]?.report?.picture, undefined);
    assert.ok(reports[0]?.report?.surface);
  });
});
