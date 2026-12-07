import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import { ticketIdOf } from "../../src/ids.ts";
import { observedTelemetry, say, scripted, SOURCE, startPivot } from "../kit.ts";
import { crashAt, fell, shield, TEST_OPTIONS, ticketTerminal } from "../recovery-kit.ts";

test("a Report from an extension cut off before its signal: Recovery sends the signal again and the Ticket completes (CP-P2)", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const executor = createFakeExecutor();
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  const crash = crashAt("report.after-commit");

  const first = await startPivot({ main, executor, messenger, storage: crash.wrap(base), testHooks: crash.hooks });
  const trigger = await messenger.emit({ text: "quiet", addressed: false });
  const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
  executor.script(ticketId, [{ state: "ready", text: "done", evidence: "ran it" }]);
  void first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" }).catch(() => undefined);
  await fell(first, crash);
  assert.equal((await base.scanTasks({ kind: "pivot.ticket" }, 10, undefined, (await import("../kit.ts")).ctx)).items[0]?.state.status, "sleeping", "the Ticket sleeps on its settle signal at the crash");

  const telemetry = observedTelemetry();
  const second = await startPivot({ main, executor: executor.restart(), messenger: messenger.restart(), storage: shield(base), telemetry });
  try {
    await telemetry.waitFor(() => ticketTerminal(base), "the Ticket to complete");
    const view = await second.core.read({ kind: "ticket", ticketId });
    assert.equal(view?.stage, "completed");
    assert.equal(view?.outcome?.text, "done");
    assert.equal(view?.assignments, 1);
    const pass = telemetry.inner.getSpans().find((span) => span.name === "pivot.recovery");
    assert.equal(pass?.attributes?.settles, 1, "the recovery pass sent the settle signal (no tool call replays an extension's Report)");
    assert.equal(pass?.attributes?.assignments, 0, "and did not start the finished Assignment again");
    assert.equal(executor.started.length, 1);
  } finally {
    await second.stop();
  }
});
