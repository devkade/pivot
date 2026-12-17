// New Reports write tables as Markdown; stored table pictures remain a readable wire format.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import type { JsonObject } from "@earendil-works/pi-durable";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import type { ExecutorExtension } from "@pivot/extension-api";
import { CoreError } from "../src/errors.ts";
import { createCoreExtensions } from "../src/tools.ts";
import { reportOf } from "../src/report-entry.ts";
import { checkReportPicture, readReportPicture } from "../src/report-picture.ts";
import { reportPictureSchema } from "../src/report-picture-schema.ts";
import { checkReportBody, checkReportParts } from "../src/report-surface.ts";
import { checkInterviewInput } from "../src/interview-surface.ts";
import { call, observedTelemetry, say, scripted, SOURCE, whenAssigned, withPivot, withTimeout } from "./kit.ts";

const table = { type: "table" as const, columns: ["Step", "Proof"], rows: [["build", "[log](https://example.org/log)"]] };
const markdown = "| Step | Proof |\n| --- | --- |\n| build | [log](https://example.org/log) |";
const tableError = (error: unknown): boolean => error instanceof CoreError && error.code === "invalid_input" && /Markdown.*(?:text|how)/i.test(error.message);

test("the advertised picture schema excludes tables and explains the Markdown path", () => {
  assert.equal(compile(reportPictureSchema).validate(table).ok, false);
  const description = String(reportPictureSchema.description ?? "");
  assert.match(description, /Markdown.*(?:text|how)/i);
  assert.equal(createHash("sha256").update(description).digest("hex"), "f2d5998ff2ebb1a359948f40bc632eb13ef3eb42558a11235623350d03888aa3", "pin the model-facing picture guidance (663 characters, Pele replaces structure; appended the Ticket folder file rule)");
  assert.equal(compile(reportPictureSchema).validate({ type: "file", path: "evidence/clip.mp4", kind: "video" }).ok, true);
  assert.equal(compile(reportPictureSchema).validate({ type: "pele", source: "flowchart LR\nweb --> web" }).ok, true);
});

test("new table pictures are refused with actionable guidance in every Report slot", () => {
  assert.throws(() => checkReportPicture(table), tableError);
  assert.throws(() => checkReportParts({ picture: table }, undefined), tableError);
  const options = [{ key: "a", label: "A", result: "a", preview: table }, { key: "b", label: "B", result: "b" }];
  assert.throws(() => checkReportParts({ next: { question: "Next?", options } }, undefined), tableError);
  assert.throws(() => checkInterviewInput({ questions: [{ text: "Next?", options }] }), tableError);
});

test("the real report tool gives Markdown guidance before schema validation, without changing valid arguments", () => {
  const extensions = createCoreExtensions(() => { throw new Error("preparation must not read runtime state"); }, {} as never);
  type Tool = { name: string; parameters: object; prepareArguments?: (value: unknown) => unknown };
  const tool = (extensions.executor as unknown as { tools: Tool[] }).tools.find((item) => item.name === "report");
  assert.ok(tool);
  const options = [{ key: "a", label: "A", result: "a", preview: table }, { key: "b", label: "B", result: "b" }];
  for (const extra of [{ picture: table }, { parts: { picture: table } }, { parts: { next: { question: "Next?", options } } }, { interview: { questions: [{ text: "Next?", options }] } }]) {
    const args = { state: "progress", text: "results", ...extra };
    assert.equal(compile(tool.parameters).validate(args).ok, false, "the tool does not advertise or admit a table picture");
    assert.throws(() => tool.prepareArguments?.(args), tableError, "the harness must not replace guidance with a generic union error");
  }
  const args = { state: "progress", text: markdown, parts: { how: markdown } };
  assert.equal(tool.prepareArguments?.(args), args, "valid arguments are passed unchanged to normal schema validation");
});

test("new structure pictures are refused with Pele source guidance", () => {
  const columns = { type: "structure", columns: [["web"], ["api"]] };
  const graphError = (error: unknown): boolean => error instanceof CoreError && error.code === "invalid_input" && /pele/.test(error.message);
  assert.throws(() => checkReportPicture(columns), graphError);
  assert.throws(() => checkReportBody([{ title: "그림", summary: "그림 하나가 무엇을 보여 주는지 정리했습니다.", visuals: [{ kind: "picture", picture: columns }] }]), graphError);
  const extensions = createCoreExtensions(() => { throw new Error("preparation must not read runtime state"); }, {} as never);
  type Tool = { name: string; prepareArguments?: (value: unknown) => unknown };
  const tool = (extensions.executor as unknown as { tools: Tool[] }).tools.find((item) => item.name === "report");
  assert.ok(tool);
  for (const extra of [{ picture: columns }, { body: [{ title: "그림", summary: "그림 하나가 무엇을 보여 주는지 정리했습니다.", visuals: [{ kind: "picture", picture: columns }] }] }, { parts: { picture: columns } }]) {
    assert.throws(() => tool.prepareArguments?.({ state: "progress", text: "results", ...extra }), graphError, "the model sees the fix, not a union error");
  }
});

test("stored table pictures retain their data, while malformed old tables are refused", () => {
  assert.deepEqual(readReportPicture(table), table);
  assert.equal(readReportPicture({ ...table, rows: [["only one cell"]] }), undefined);
  const report = reportOf({ state: "ready", text: "Old results", ticketId: "T1", seq: 1, picture: table }).report;
  assert.deepEqual(report?.picture, table);
  assert.equal(report?.pictureUnreadable, undefined);
  assert.ok(report?.surface, "an old Report still lowers its table to a readable surface");
  const storedSurface = reportOf({ state: "ready", text: "Old results", ticketId: "T1", seq: 1, surface: report.surface }).report?.surface;
  assert.deepEqual(storedSurface, report.surface, "already-lowered table surfaces also survive a read");
});

test("a model receives Markdown guidance from the harness for all four table locations", { timeout: 30_000 }, async () => {
  const executor: ExecutorExtension = {
    kind: "executor", name: "table-policy-executor", description: "Drive the real report tool.",
    agentProfile: () => ({ extensions: [], prompt: "Report results.", workDir: "/tmp/pivot-core-test" }),
    async start(assignment, context) {
      assert.ok(context.conversation);
      await context.conversation.submit(assignment.brief, "assign:1");
    },
    async deliver() {},
    async stop() {},
  };
  const options: JsonObject[] = [{ key: "a", label: "A", result: "a", preview: table }, { key: "b", label: "B", result: "b" }];
  const extras: JsonObject[] = [{ picture: table }, { parts: { picture: table } }, { parts: { next: { question: "Next?", options } } }, { interview: { questions: [{ text: "Next?", options }] } }];
  let index = 0;
  const exec = scripted((last) => {
    if (last.role === "toolResult" && last.text.startsWith("report ")) return say("finished");
    const extra = extras[index++];
    return call("report", extra === undefined ? { state: "ready", text: markdown, parts: { how: markdown } } : { state: "progress", text: "results", ...extra });
  });
  const main = scripted(() => say("ok"));
  const telemetry = observedTelemetry();
  await withPivot({ main, exec, executor, telemetry }, async (pivot) => {
    const trigger = await pivot.messenger.emit({ text: "table policy", addressed: false });
    await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "table policy" });
    await telemetry.waitEnded("pivot.ticket");
    await withTimeout(main.whenCalls(1), "the valid Markdown report relay");
    const refusals = exec.calls.filter((entry) => entry.role === "toolResult" && /Markdown.*(?:text|how)/i.test(entry.text));
    assert.equal(refusals.length, 4, "each rejected call reached the model with recovery guidance");
    assert.equal(exec.calls.some((entry) => entry.role === "toolResult" && entry.text.includes('Validation failed for tool "report"')), false);
    const reports = (await pivot.core.entries({ conversation: "main", limit: 20 })).items.filter((entry) => entry.kind === "report");
    assert.equal(reports.length, 1);
    assert.equal(reports[0]?.report?.text, markdown);
  });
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
    assert.partialDeepStrictEqual(await pivot.core.report({ ticketId, state: "progress", text: markdown, parts: { how: markdown } }), { result: "accepted", stage: "open" });
    await withTimeout(main.whenCalls(1), "the Markdown report relay");
    const reports = (await pivot.core.entries({ conversation: "main", limit: 20 })).items.filter((entry) => entry.kind === "report");
    assert.equal(reports.length, 1, "refused tables did not create Report entries");
    assert.equal(reports[0]?.report?.text, markdown);
    assert.equal(reports[0]?.report?.picture, undefined);
    assert.ok(reports[0]?.report?.surface);
  });
});
