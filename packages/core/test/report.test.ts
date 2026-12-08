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
    assert.deepEqual(await core.report({ ticketId, state: "blocked", text: "need a key" }), { result: "accepted", stage: "open" });
    const open = await core.read({ kind: "ticket", ticketId });
    assert.equal(open?.stage, "open");
    assert.equal(open?.latestReport?.state, "blocked");
    assert.equal(open?.outcome, undefined);
    await assert.rejects(
      core.report({ ticketId, state: "progress", text: "bad picture", picture: { type: "sequence", actors: ["a"], messages: [{ from: "a", to: "b", label: "x" }] } as never }),
      (error: unknown) => error instanceof CoreError && error.code === "invalid_input",
    );
    await withTimeout(main.whenCalls(3), "the three relayed Reports");
    assert.deepEqual(
      main.calls.map((last) => parseReport(last.text)?.body),
      ["halfway", "with a picture", "need a key"],
    );
    const relayed = (await core.entries({ conversation: "main", limit: 20 })).items.find((entry) => entry.kind === "report" && entry.report?.text === "with a picture");
    assert.deepEqual(relayed?.report?.picture, picture, "the stored entry carries the picture the Console draws");
    assert.equal(relayed?.report?.ticketId, ticketId);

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
