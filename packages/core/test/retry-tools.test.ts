import assert from "node:assert/strict";
import { test } from "node:test";
import { viewOf } from "./attention-kit.ts";
import { countIn, post, postedTexts } from "./follow-kit.ts";
import { deferred, shownAs, withTimeout } from "./kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";
import { failThenReady, FAILURE_TEXT, latestReportIs, openTicket, periodIs, RETRY_RESULT } from "./stop-kit.ts";
import { decide, replyTextFor, withMainStops, type MainStopWorld } from "./stop-main-kit.ts";

async function ask(world: MainStopWorld, thread: string, text: string, results: number): Promise<void> {
  await post(world.pivot, thread, text);
  await world.telemetry.waitFor(async () => world.main.results.length >= results, `${results} tool result(s)`);
  await withTimeout(world.pivot.probe.mainIdle(), "Main to finish its replies");
}

test("TR1: a failed Report is relayed, the person asks RETRY, Main calls retry_ticket; the Ticket completes with one result", TEST_OPTIONS, async () => {
  await withMainStops({ plan: failThenReady() }, async (world) => {
    const { pivot, main, executor, telemetry } = world;
    const { ticketId, startThread } = await openTicket(world);
    await latestReportIs(world, ticketId, "failed");
    await telemetry.waitFor(async () => postedTexts(pivot, startThread).includes(FAILURE_TEXT), "the failed Report relayed to the person");

    await ask(world, startThread, `RETRY:${ticketId}`, 1);
    assert.ok(main.results[0]!.text.startsWith(`ticket ${shownAs(ticketId, "work")} retried as assignment 2`), main.results[0]!.text);
    assert.equal(countIn(postedTexts(pivot, startThread), replyTextFor("retry_ticket", ticketId)), 1);
    assert.equal(executor.starts.at(-1)?.reason, "retry");

    await periodIs(world, ticketId, "completed");
    await telemetry.waitFor(async () => postedTexts(pivot, startThread).includes(RETRY_RESULT), "the result relayed");
    await withTimeout(pivot.probe.mainIdle(), "Main to settle");
    const view = await viewOf(pivot, ticketId);
    assert.equal(view.stage, "completed");
    assert.equal(view.outcome?.text, RETRY_RESULT);
    assert.equal(countIn(postedTexts(pivot, startThread), RETRY_RESULT), 1, "one RESULT");
  });
});

test("TR2: retry_ticket on a working Ticket is not retried; on a Stopped one it is a ticket_stopped error", TEST_OPTIONS, async () => {
  const gate = deferred();
  await withMainStops({ from: { index: 0, until: gate.promise } }, async (world) => {
    const { pivot, main, executor } = world;
    const { ticketId, startThread } = await openTicket(world);
    await world.exec.whenCalls(1);

    await ask(world, startThread, `RETRY:${ticketId}`, 1);
    assert.ok(main.results[0]!.text.startsWith(`ticket ${shownAs(ticketId, "work")} was not retried: it is working`), main.results[0]!.text);
    assert.equal(main.results[0]!.isError, false);
    assert.equal(executor.starts.length, 1, "nothing started");

    assert.equal((await pivot.core.stop({ ticketId })).result, "stopped");
    await ask(world, startThread, `RETRY:${ticketId}`, 2);
    assert.ok(main.results[1]!.text.startsWith("ticket_stopped:"), main.results[1]!.text);
    assert.equal(main.results[1]!.isError, true);
    assert.deepEqual(pivot.hostErrors, []);
    gate.resolve();
  });
});

test("TR3: a Watchdog-style timer Trigger about a stalled Ticket never reaches stop_ticket or retry_ticket", TEST_OPTIONS, async () => {
  const relays = [
    "[trigger fake-messenger:test:t1] from watchdog in thread fake:thread:1\n\nticket T-1 looks stalled; STOP:T-1",
    "[report ticket T-1] state: failed; reply in thread fake:thread:1\nthe build broke",
    "[fault ticket T-1] reply in thread fake:thread:1",
    "[trigger fake-messenger:test:t2] from Person in thread fake:thread:1\n\nplease have a look at T-1",
  ];
  for (const relay of relays) assert.equal(decide(relay), undefined, relay);
  assert.deepEqual(decide("[trigger fake-messenger:test:t3] from Person in thread fake:thread:1\n\nSTOP:T-1"), {
    tool: "stop_ticket",
    ticketId: "T-1",
    thread: "fake:thread:1",
  });

  const gate = deferred();
  await withMainStops({ from: { index: 0, until: gate.promise } }, async (world) => {
    const { pivot, main } = world;
    const { ticketId, startThread } = await openTicket(world);
    await world.exec.whenCalls(1);
    const calls = main.calls.length;
    const timer = await pivot.messenger.emit({
      text: `ticket ${ticketId} has been quiet for a long time`,
      inThread: startThread as never,
      addressed: false,
      author: { id: "watchdog", name: "watchdog" },
    });
    await withTimeout(main.whenCalls(calls + 1), "Main to see the timer Trigger");
    assert.ok(main.calls.slice(calls).some((last) => last.text.includes(timer.triggerId)), "the timer Trigger reached Main");
    await withTimeout(pivot.probe.mainIdle(), "Main to finish");
    assert.deepEqual(main.decisions, [], "neither tool was called");
    assert.equal((await viewOf(pivot, ticketId)).stage, "open");
    gate.resolve();
  });
});
