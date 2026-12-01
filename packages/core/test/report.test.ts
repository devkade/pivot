import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { CoreError } from "../src/index.ts";
import { observedTelemetry, parseReport, say, scripted, SOURCE, withPivot, withTimeout } from "./kit.ts";
import { REPORT_SURFACE } from "./report-surface-fixture.ts";

test("report records and relays states, ignores repeats and ends the Ticket only on the first ready", { timeout: 30_000 }, async () => {
  const main = scripted(() => say("ok"));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ core, messenger }) => {
    const trigger = await messenger.emit({ text: "quiet", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
    await telemetry.waitEnded("pivot.outbox.send");

    await assert.rejects(
      core.report({ ticketId: "missing", state: "progress", text: "x" }),
      (error: unknown) => error instanceof CoreError && error.code === "unknown_ticket",
    );
    await assert.rejects(
      core.report({ ticketId, state: "nope" as never, text: "x" }),
      (error: unknown) => error instanceof CoreError && error.code === "invalid_input",
    );
    const picture = structuredClone(REPORT_SURFACE);
    const pictureValue = picture.messages[2].updateDataModel.value.picture;
    assert.ok(pictureValue);
    Object.assign(pictureValue, { type: "unknown" });
    const preview = structuredClone(REPORT_SURFACE);
    const option = preview.messages[2].updateDataModel.value.next?.options[0];
    assert.ok(option);
    Object.assign(option, { preview: { type: "unknown" } });
    const component = structuredClone(REPORT_SURFACE);
    Object.assign(component.messages[1].updateComponents.components[0], { component: "HTML" });
    for (const surface of [picture, preview, component]) {
      await assert.rejects(core.report({ ticketId, state: "progress", text: "x", surface }),
        (error: unknown) => error instanceof CoreError && error.code === "invalid_input");
    }

    assert.deepEqual(await core.report({ ticketId, state: "progress", text: "halfway" }), { result: "accepted", stage: "open" });
    assert.deepEqual(await core.report({ ticketId, state: "progress", text: "halfway" }), { result: "ignored", stage: "open" });
    assert.deepEqual(await core.report({ ticketId, state: "blocked", text: "need a key" }), { result: "accepted", stage: "open" });
    const open = await core.read({ kind: "ticket", ticketId });
    assert.equal(open?.stage, "open");
    assert.equal(open?.latestReport?.state, "blocked");
    assert.equal(open?.latestReport?.surface, undefined);
    assert.ok((await core.entries({ conversation: "main" })).items.filter((entry) => entry.kind === "report").every((entry) => entry.surface === undefined));
    assert.equal(open?.outcome, undefined);
    await withTimeout(main.whenCalls(2), "the two relayed Reports");
    assert.deepEqual(
      main.calls.map((last) => parseReport(last.text)?.body),
      ["halfway", "need a key"],
    );

    assert.deepEqual(await core.report({ ticketId, state: "ready", text: "done", evidence: "ran it" }), {
      result: "accepted",
      stage: "completed",
    });
    await telemetry.waitEnded("pivot.ticket");
    const ended = await core.read({ kind: "ticket", ticketId });
    assert.equal(ended?.stage, "completed");
    assert.equal(ended?.outcome?.text, "done");
    assert.equal(ended?.outcome?.evidence, "ran it");
    assert.equal(ended?.latestReport?.state, "ready");

    assert.deepEqual(await core.report({ ticketId, state: "ready", text: "done", evidence: "ran it" }), { result: "ignored", stage: "completed" });
    assert.deepEqual(await core.report({ ticketId, state: "progress", text: "late" }), { result: "ignored", stage: "completed" });
    assert.deepEqual(await core.read({ kind: "open-tickets" }), []);
    await withTimeout(main.whenCalls(3), "the ready Report's relay");
    assert.equal(main.calls.length, 3, "ignored Reports were not relayed");
  });
});
