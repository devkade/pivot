import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { ticketIdOf } from "../../src/ids.ts";
import { call, observedTelemetry, say, scripted, SOURCE, startPivot } from "../kit.ts";
import { crashAt, fell, profileExecutor, shield, TEST_OPTIONS, ticketTerminal } from "../recovery-kit.ts";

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

// A `progress` Report is a heartbeat about the work, never a claim about how the run ended. It used to count, and a run
// cut off at the turn limit right after one left its Ticket with no nudge and no failed Report (ticket 4d1a98966bb7e16e).
test("a progress Report does not make a run reported, and the ledger keeps saying so after a reopen", TEST_OPTIONS, async () => {
  const exec = scripted((last) => (last.role === "toolResult" ? say("finished") : call("report", { state: "progress", text: "halfway" })));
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
  assert.deepEqual(await run.outcome, { status: "answered", reported: false, text: "finished" }, "a progress Report is not a result");
  assert.equal((await first.core.read({ kind: "ticket", ticketId }))?.latestReport?.state, "progress", "the Report itself is recorded");
  await first.stop();

  const second = await startPivot({ main, exec, executor: extension, messenger: messenger.restart(), storage: shield(base) });
  try {
    await whenStarted(2);
    const again = await (await conversations[1]!.submit("work", "assign:1")).outcome;
    assert.equal(again.reported, false, "the durable ledger still says the run did not report");
  } finally {
    await second.stop();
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

// e2e's K-E2 (CP-E2, scenario "nudge"): a crash right at the nudge's own submission commit must not make the
// Executor regenerate a third, spurious user turn. Unlike the test above (a clean `first.stop()`), this one really
// crashes: `crashAt` + `fell` reject every later commit and assert the session ended failed.
test("crash at exec.after-submit#2 (the nudge): the Executor saw the brief and exactly one nudge", TEST_OPTIONS, async () => {
  const exec = scripted((last, index) => (index === 0 ? say("working on it") : last.role === "toolResult" ? say("finished") : reportReady()));
  const main = scripted(() => say("ok"));
  const { extension, conversations, whenStarted } = profileExecutor({ submit: false });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();

  const crash = crashAt("exec.after-submit", 2);
  const first = await startPivot({ main, exec, executor: extension, messenger, storage: crash.wrap(base), testHooks: crash.hooks });
  const trigger = await messenger.emit({ text: "quiet", addressed: false });
  const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
  await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
  await whenStarted(1);
  const run = await conversations[0]!.submit("work", "assign:1");
  assert.deepEqual(await run.outcome, { status: "answered", reported: false, text: "working on it" }, "the brief's own run (hit 1) is unreported before the nudge");

  void conversations[0]!.submit("did you report?", "nudge:1").catch(() => undefined);
  await fell(first, crash);

  const telemetry = observedTelemetry();
  const second = await startPivot({ main, exec, executor: extension, messenger: messenger.restart(), storage: shield(base), telemetry });
  try {
    assert.equal(conversations.length, 2, "Recovery started the open Assignment again for the cut-off nudge");
    const nudged = await (await conversations[1]!.submit("did you report?", "nudge:1")).outcome;
    assert.equal(nudged.status, "answered");
    assert.equal(nudged.reported, true, "the nudge's Report is counted against the nudge's own submission");
    await telemetry.waitFor(() => ticketTerminal(base), "the Ticket to complete");
    assert.equal((await second.core.read({ kind: "ticket", ticketId }))?.stage, "completed");

    const turns = new Set(exec.calls.filter((call) => call.role !== "toolResult").map((call) => call.text));
    assert.equal(turns.size, 2, `the Executor saw ${turns.size} distinct user turns; expected the brief and exactly one nudge, not a third`);
  } finally {
    await second.stop();
  }
});
