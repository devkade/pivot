import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReportFields } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { CoreError } from "../src/index.ts";
import { call, observedTelemetry, say, scripted, SOURCE, withPivot } from "./kit.ts";

const fields = {
  lead: "The build passes.",
  how: "Pinned the dependency.",
  changed: { lines: ["~ package-lock.json"], files: ["package-lock.json"] },
  picture: { type: "sequence", actors: ["npm", "registry"], messages: [{ from: "npm", to: "registry", label: "Get tarball" }] },
  verified: [{ command: "npm test", output: ["OK"] }],
  next: { question: "Remove the dependency?", options: [{ label: "Replace it", result: "One more change.", preview: { type: "diff", lines: ["- import pad"] } }] },
  divergence: "none",
} satisfies ReportFields;

const OPTIONS = { timeout: 30_000 };

test("show-me fields round-trip through a stored ready Report and conversation entry but stay out of the messenger relay", OPTIONS, async () => {
  const summary = "Ready: the build passes.";
  const main = scripted((last) => {
    const relay = /^\[report ticket \S+\] state: ready; reply in thread (\S+)\n([^\n]*)/.exec(last.text);
    return relay ? call("reply", { threadKey: relay[1]!, text: relay[2]! }) : say("");
  });
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ messenger, probe, core }) => {
    const trigger = await messenger.emit({ text: "Fix the build" });
    await probe.mainIdle();
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "Fix the build" });
    assert.equal((await core.report({ ticketId, state: "ready", text: summary, ...fields })).result, "accepted");
    await telemetry.waitEnded("pivot.ticket");
    await probe.mainIdle();

    const view = await core.read({ kind: "ticket", ticketId });
    assert.deepEqual(view?.latestReport, { ticketId, state: "ready", text: summary, ...fields, receivedAt: view?.latestReport?.receivedAt });
    const entry = (await core.entries({ conversation: "main" })).items.find(({ kind }) => kind === "report");
    assert.deepEqual(entry?.reportFields, fields);
    assert.ok(entry?.text.includes(`\n${summary}\n`));
    const relay = main.calls.find(({ text }) => text.startsWith("[report ticket "));
    assert.ok(relay);
    for (const detail of [fields.lead, fields.how, fields.picture.messages[0]!.label, fields.next.question]) {
      assert.ok(!relay.text.includes(detail), `Main does not receive ${detail}`);
    }
    assert.deepEqual(messenger.sent.filter(({ messageId }) => !messageId.startsWith("ack:")).map(({ text }) => text), [summary]);
  });
});

test("the core refuses invalid show-me data without recording it, then accepts an unchanged legacy Report", OPTIONS, async () => {
  await withPivot({ main: scripted(() => say("")), executor: createFakeExecutor() }, async ({ messenger, probe, core }) => {
    const trigger = await messenger.emit({ text: "Fix the build" });
    await probe.mainIdle();
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "Fix the build" });
    const report = { ticketId, state: "progress", text: "Working on it." } as const;
    const unknown = { type: "html", lines: [] } as never;
    const invalid = (pattern: RegExp) => (error: unknown) => error instanceof CoreError && error.code === "invalid_input" && pattern.test(error.message);
    await assert.rejects(core.report({ ...report, picture: unknown }), invalid(/picture.*unknown.*html/i));
    await assert.rejects(core.report({ ...report, next: { question: "Next?", options: [{ label: "A", result: "B", preview: unknown }] } }), invalid(/preview.*unknown.*html/i));
    await assert.rejects(core.report({ ...report, changed: { lines: [42 as never], files: [] } }), invalid(/changed/i));
    assert.equal((await core.read({ kind: "ticket", ticketId }))?.latestReport, undefined);
    assert.equal((await core.report(report)).result, "accepted");
    assert.equal((await core.report(report)).result, "ignored");
    assert.equal((await core.report({ ...report, how: "Tried a clean install." })).result, "accepted");
    await probe.mainIdle();
    const entries = (await core.entries({ conversation: "main" })).items.filter(({ kind }) => kind === "report");
    assert.equal(entries.length, 2);
    assert.equal(entries[1]?.reportFields, undefined);
    assert.deepEqual(entries[0]?.reportFields, { how: "Tried a clean install." });
  });
});
