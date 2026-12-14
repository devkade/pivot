import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { PROGRESS_CAP, PROGRESS_TEXT_MAX } from "../src/progress.ts";
import { createCoreExtensions } from "../src/tools.ts";
import { observedTelemetry, say, scripted, SOURCE, whenAssigned, withPivot } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

test("progress reports retain their text, reject repeats, respect the cap and never end a Ticket", OPTIONS, async () => {
  const clock = { t: 1_000 };
  const telemetry = observedTelemetry();
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), telemetry, now: () => clock.t }, async (pivot) => {
    const { core, messenger } = pivot;
    const trigger = await messenger.emit({ text: "inspect", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "inspect" });
    await whenAssigned(pivot, telemetry, ticketId);
    const text = "Found a compatibility risk. Keep the old reader. Regression tests cover both versions.";
    assert.equal((await core.progress({ ticketId, text })).result, "relayed");
    assert.equal((await core.progress({ ticketId, text })).result, "repeat", "a repeat never asks for a timer retry");
    for (let i = 1; i < PROGRESS_CAP; i += 1) {
      clock.t += 180_000;
      assert.equal((await core.progress({ ticketId, text: `Milestone ${i} changes the supported scope.` })).result, "relayed");
    }
    clock.t += 180_000;
    assert.deepEqual(await core.progress({ ticketId, text: "Another meaningful finding" }), { result: "capped", cap: PROGRESS_CAP });
    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.latestReport?.seq, PROGRESS_CAP);
    assert.equal(view?.outcome, undefined);
    const marks = await core.inbox({ kind: "seen", ticketId });
    assert.equal(marks.marks[ticketId]?.seen ?? null, null);
    assert.equal((await core.report({ ticketId, state: "progress", text: "Need a choice", question: "Which version?" })).result, "accepted");
    assert.equal((await core.report({ ticketId, state: "ready", text: "done" })).result, "accepted", "the cap cannot block outcomes");
    assert.equal((await core.progress({ ticketId, text: "late batch" })).result, "ignored");
  });
});

test("progress text is bounded at the API and tool boundaries, never clipped", OPTIONS, async () => {
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor() }, async ({ core }) => {
    await assert.rejects(core.progress({ ticketId: "", text: "x" }), /ticketId and a non-empty text/);
    await assert.rejects(core.progress({ ticketId: "missing", text: "  " }), /ticketId and a non-empty text/);
    await assert.rejects(core.progress({ ticketId: "missing", text: "x".repeat(PROGRESS_TEXT_MAX + 1) }), /longer than 600 characters/);
    await assert.rejects(core.progress({ ticketId: "missing", text: "x" }), /no Ticket missing/);
  });
  const executor = createCoreExtensions(() => { throw new Error("not called"); }, {} as never).executor as unknown as {
    tools: { name: string; parameters: { properties?: Record<string, { maxLength?: number }> } }[];
  };
  const properties = executor.tools.find((tool) => tool.name === "progress")!.parameters.properties!;
  assert.deepEqual(Object.keys(properties).sort(), ["evidence", "text", "work"], "a single progress update carries observations and work facts");
  assert.equal(properties.text?.maxLength, PROGRESS_TEXT_MAX);
});
