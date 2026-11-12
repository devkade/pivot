import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { ticketIdOf } from "../../src/ids.ts";
import { call, observedTelemetry, say, scripted, SOURCE, startPivot } from "../kit.ts";
import { profileExecutor, shield, TEST_OPTIONS, ticketTerminal } from "../recovery-kit.ts";

const reportReady = () => call("report", { state: "ready", text: "done", evidence: "checked" });

test("reported is true when the Report was accepted during the run", TEST_OPTIONS, async () => {
  const exec = scripted((last) => (last.role === "toolResult" ? say("finished") : reportReady()));
  const { extension, conversations, whenStarted } = profileExecutor({ submit: false });
  const messenger = createFakeMessenger();
  const pivot = await startPivot({ main: scripted(() => say("ok")), exec, executor: extension, messenger });
  try {
    const trigger = await messenger.emit({ text: "quiet", addressed: false });
    await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
    await whenStarted(1);
    const run = await conversations[0]!.submit("work", "assign:1");
    const outcome = await run.outcome;
    assert.equal(outcome.status, "answered");
    assert.equal(outcome.reported, true);
  } finally {
    await pivot.stop();
  }
});

test("the ledger survives a reopen: the unreported run stays unreported, its key dedupes, the nudge reports", TEST_OPTIONS, async () => {
  const exec = scripted((last, index) => (index === 0 ? say("working on it") : last.role === "toolResult" ? say("finished") : reportReady()));
  const main = scripted(() => say("ok"));
  const { extension, conversations, whenStarted } = profileExecutor({ submit: false });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();

  const first = await startPivot({ main, exec, executor: extension, messenger, storage: shield(base) });
  const trigger = await messenger.emit({ text: "quiet", addressed: false });
  const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
  await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
  await whenStarted(1);
  const run = await conversations[0]!.submit("work", "assign:1");
  assert.deepEqual(await run.outcome, { status: "answered", reported: false, text: "working on it" });
  await first.stop();

  const telemetry = observedTelemetry();
  const second = await startPivot({ main, exec, executor: extension, messenger: messenger.restart(), storage: shield(base), telemetry });
  try {
    assert.equal(conversations.length, 2, "Recovery started the open Assignment again");
    const calls = second.execFaux.state.callCount;
    const again = await (await conversations[1]!.submit("work", "assign:1")).outcome;
    assert.deepEqual(again, { status: "answered", reported: false, text: "working on it" }, "the key dedupes to the same run; the ledger still says unreported");
    assert.equal(second.execFaux.state.callCount, calls, "no second model call for the same key");

    const nudged = await (await conversations[1]!.submit("did you report?", "nudge:1")).outcome;
    assert.equal(nudged.status, "answered");
    assert.equal(nudged.reported, true, "the nudge's Report is counted against the nudge's own submission");
    await telemetry.waitFor(() => ticketTerminal(base), "the Ticket to complete");
    assert.equal((await second.core.read({ kind: "ticket", ticketId }))?.stage, "completed");
  } finally {
    await second.stop();
  }
});
