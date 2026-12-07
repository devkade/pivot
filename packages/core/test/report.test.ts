import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { CoreError } from "../src/index.ts";
import { observedTelemetry, parseReport, say, scripted, SOURCE, whenAssigned, withPivot, withTimeout } from "./kit.ts";
import { holdAt, hooksOf } from "./stop-kit.ts";

test("report records and relays states, ignores repeats and ends the Ticket only on the first ready", { timeout: 30_000 }, async () => {
  const main = scripted(() => say("ok"));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { core, messenger } = pivot;
    const trigger = await messenger.emit({ text: "quiet", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
    await whenAssigned(pivot, telemetry, ticketId);

    await assert.rejects(
      core.report({ ticketId: "missing", state: "progress", text: "x" }),
      (error: unknown) => error instanceof CoreError && error.code === "unknown_ticket",
    );
    await assert.rejects(
      core.report({ ticketId, state: "nope" as never, text: "x" }),
      (error: unknown) => error instanceof CoreError && error.code === "invalid_input",
    );

    assert.deepEqual(await core.report({ ticketId, state: "progress", text: "halfway" }), { result: "accepted", stage: "open" });
    const picture = { type: "sequence", actors: ["person", "executor"], messages: [{ from: "person", to: "executor", label: "fix it" }] } as const;
    assert.deepEqual(await core.report({ ticketId, state: "progress", text: "with a picture", picture }), { result: "accepted", stage: "open" });
    assert.deepEqual(await core.report({ ticketId, state: "progress", text: "with a picture", picture }), { result: "ignored", stage: "open" }, "a repeat with the same picture changes nothing");
    const parts = {
      how: "Rebuilt the wrapper.",
      changed: { lines: ["+ added.ts"], files: ["added.ts"] },
      commands: [{ command: "npm run check", output: ["2065 pass"] }],
      next: {
        question: "Ship it?",
        options: [
          { key: "a", label: "Ship", result: "merges", recommended: true },
          { key: "b", label: "Hold", result: "waits" },
        ],
      },
    } as const;
    assert.deepEqual(await core.report({ ticketId, state: "progress", text: "with parts", parts }), { result: "accepted", stage: "open" });
    assert.deepEqual(await core.report({ ticketId, state: "progress", text: "with parts", parts }), { result: "ignored", stage: "open" }, "a repeat with the same parts changes nothing");
    assert.deepEqual(await core.report({ ticketId, state: "blocked", text: "need a key" }), { result: "accepted", stage: "open" });
    const open = await core.read({ kind: "ticket", ticketId });
    assert.equal(open?.stage, "open");
    assert.equal(open?.latestReport?.state, "blocked");
    assert.equal(open?.outcome, undefined);
    await assert.rejects(
      core.report({ ticketId, state: "progress", text: "bad picture", picture: { type: "sequence", actors: ["a"], messages: [{ from: "a", to: "b", label: "x" }] } as never }),
      (error: unknown) => error instanceof CoreError && error.code === "invalid_input",
    );
    await withTimeout(main.whenCalls(4), "the four relayed Reports");
    assert.deepEqual(
      main.calls.map((last) => parseReport(last.text)?.body),
      ["halfway", "with a picture", "with parts", "need a key"],
    );
    const relayed = (await core.entries({ conversation: "main", limit: 20 })).items.find((entry) => entry.kind === "report" && entry.report?.text === "with a picture");
    assert.deepEqual(relayed?.report?.picture, picture, "the stored entry carries the picture the Console draws");
    assert.equal(relayed?.report?.ticketId, ticketId);
    const withParts = (await core.entries({ conversation: "main", limit: 20 })).items.find((entry) => entry.kind === "report" && entry.report?.text === "with parts");
    assert.equal(withParts?.report?.surface?.messages.length, 3, "the parts were lowered into one A2UI surface");
    const model = withParts?.report?.surface?.messages.find((message) => "updateDataModel" in message);
    assert.ok(model !== undefined && "updateDataModel" in model);
    const value = model.updateDataModel.value;
    assert.ok(value !== null && typeof value === "object" && !Array.isArray(value) && "content" in value && "records" in value);
    assert.deepEqual(value.content, {
      lead: "with parts",
      how: "Rebuilt the wrapper.",
      changed: { lines: ["+ added.ts"], files: ["added.ts"] },
      commands: [{ command: "npm run check", output: ["2065 pass"] }],
      next: { question: "Ship it?", options: parts.next.options },
    });
    const records = value.records;
    assert.ok(records !== null && typeof records === "object" && !Array.isArray(records));
    assert.ok("ticketId" in records && "state" in records && "at" in records);
    assert.equal(records.ticketId, ticketId);
    assert.equal(records.state, "progress");
    assert.equal(typeof records.at, "number");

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
    await withTimeout(main.whenCalls(4), "the ready Report's relay");
    assert.equal(main.calls.length, 4, "ignored Reports were not relayed");
  });
});

test("the first terminal Report is final even before the period settles", { timeout: 30_000 }, async () => {
  const seal = holdAt("settle.before-seal");
  const main = scripted(() => say("ok"));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry, testHooks: hooksOf(seal) }, async (pivot) => {
    const { core, messenger, probe } = pivot;
    const trigger = await messenger.emit({ text: "quiet", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
    await whenAssigned(pivot, telemetry, ticketId);
    const first = { ticketId, state: "ready", text: "first result", evidence: "first check" } as const;

    try {
      assert.deepEqual(await core.report(first), { result: "accepted", stage: "completed" });
      await withTimeout(seal.reached, "the period to reach settle.before-seal");
      assert.deepEqual(await core.report(first), { result: "ignored", stage: "completed" });
      assert.equal(
        (await core.report({ ...first, text: "replacement result" })).result,
        "ignored",
        "a different ready Report must not be accepted before settle",
      );
      assert.equal((await core.report({ ...first, state: "dropped" })).result, "ignored");
    } finally {
      seal.release();
    }

    await telemetry.waitEnded("pivot.ticket");
    const ended = await core.read({ kind: "ticket", ticketId });
    assert.equal(ended?.stage, "completed");
    assert.equal(ended?.outcome?.text, first.text);
    assert.equal(ended?.outcome?.evidence, first.evidence);
    await withTimeout(main.whenCalls(1), "the first result's relay");
    await probe.mainIdle();
    assert.deepEqual(main.calls.map((last) => parseReport(last.text)?.body), [first.text]);
  });
});
