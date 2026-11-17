import assert from "node:assert/strict";
import { test } from "node:test";
import { viewOf } from "../attention-kit.ts";
import { countIn, OTHER_THREAD, post, postedTexts } from "../follow-kit.ts";
import { deferred, shownAs, withTimeout } from "../kit.ts";
import { TEST_OPTIONS } from "../recovery-kit.ts";
import { lastPeriod, modelCalls, openTicket, periodIs, resumedTicket } from "../stop-kit.ts";
import { replyTextFor, withMainStops, type MainStopWorld } from "../stop-main-kit.ts";

const STOPPED = (ticketId: string) => replyTextFor("stop_ticket", ticketId);
// The id the tool shows: the Ticket's title slug, then its id (`openTicket` creates with the brief "work").
const shown = (ticketId: string) => shownAs(ticketId, "work");

async function ask(world: MainStopWorld, thread: string, text: string, results: number): Promise<void> {
  await post(world.pivot, thread, text);
  await world.telemetry.waitFor(async () => world.main.results.length >= results, `${results} stop_ticket result(s)`);
  await withTimeout(world.pivot.probe.mainIdle(), "Main to finish its replies");
}

test("TS1: STOP in the Ticket thread: stop_ticket then one reply there; the Ticket is stopped and sealed", TEST_OPTIONS, async () => {
  const gate = deferred();
  await withMainStops({ from: { index: 0, until: gate.promise } }, async (world) => {
    const { pivot, executor, main } = world;
    const { ticketId, startThread } = await openTicket(world);
    await world.exec.whenCalls(1);

    await ask(world, startThread, `STOP:${ticketId}`, 1);
    assert.ok(main.results[0]!.text.startsWith(`ticket ${shown(ticketId)} stopped`), main.results[0]!.text);
    assert.equal(main.results[0]!.isError, false);
    assert.equal(countIn(postedTexts(pivot, startThread), STOPPED(ticketId)), 1, "one reply in that thread");
    assert.equal((await viewOf(pivot, ticketId)).stage, "stopped");
    assert.equal(await pivot.probe.sealed(ticketId), true);
    assert.deepEqual(executor.stops, [ticketId], "extension.stop once");
    gate.resolve();
  });
});

test("TS2: STOP of a resumed Ticket through Main: no model call after the stop, sealed, one reply", TEST_OPTIONS, async () => {
  const gate = deferred();
  await withMainStops({ from: { index: 2, until: gate.promise } }, async (world) => {
    const { pivot, main } = world;
    const { ticketId, startThread } = await resumedTicket(world);
    const calls = modelCalls(world.exec);

    await ask(world, startThread, `STOP:${ticketId}`, 1);
    assert.ok(main.results[0]!.text.startsWith(`ticket ${shown(ticketId)} stopped`), main.results[0]!.text);
    gate.resolve();
    await periodIs(world, ticketId, "stopped");
    await withTimeout(pivot.probe.mainIdle(), "Main to settle");
    assert.equal(modelCalls(world.exec), calls, "the model calls are frozen at the stop");
    assert.equal(await pivot.probe.sealed(ticketId), true);
    assert.equal((await lastPeriod(pivot, ticketId))?.reason, "resume");
    assert.equal(countIn(postedTexts(pivot, startThread), STOPPED(ticketId)), 1);
  });
});

test("TS3: stop_ticket on a completed Ticket says it already ended; Main replies once; nothing changes", TEST_OPTIONS, async () => {
  await withMainStops({}, async (world) => {
    const { pivot, executor, main } = world;
    const { ticketId, startThread } = await openTicket(world);
    await periodIs(world, ticketId, "completed");
    await world.telemetry.waitEnded("pivot.outbox.send", 2);
    await withTimeout(pivot.probe.mainIdle(), "Main to relay the result");
    const before = await viewOf(pivot, ticketId);

    await ask(world, startThread, `STOP:${ticketId}`, 1);
    assert.ok(main.results[0]!.text.startsWith(`ticket ${shown(ticketId)} already ended as completed`), main.results[0]!.text);
    assert.equal(countIn(postedTexts(pivot, startThread), STOPPED(ticketId)), 1);
    assert.deepEqual(await viewOf(pivot, ticketId), before);
    assert.deepEqual(executor.stops, []);
  });
});

test("TS4: stop_ticket on a stopped Ticket, an unknown id and an empty id: already stopped, then error results; nothing escapes", TEST_OPTIONS, async () => {
  const gate = deferred();
  await withMainStops({ from: { index: 0, until: gate.promise } }, async (world) => {
    const { pivot, main } = world;
    const { ticketId, startThread } = await openTicket(world);
    assert.equal((await pivot.core.stop({ ticketId })).result, "stopped");

    await ask(world, startThread, `STOP:${ticketId}`, 1);
    assert.ok(main.results[0]!.text.startsWith(`ticket ${shown(ticketId)} already stopped`), main.results[0]!.text);
    assert.equal(main.results[0]!.isError, false);

    await ask(world, startThread, "STOP:T-nope", 2);
    assert.ok(main.results[1]!.text.startsWith("unknown_ticket:"), main.results[1]!.text);
    assert.equal(main.results[1]!.isError, true);

    await ask(world, startThread, "STOP:", 3);
    assert.ok(main.results[2]!.text.startsWith("invalid_input:"), main.results[2]!.text);
    assert.equal(main.results[2]!.isError, true);
    assert.deepEqual(pivot.hostErrors, []);
    gate.resolve();
  });
});

test("TS5: a replayed stop_ticket call answers already stopped, and the person gets exactly one reply", TEST_OPTIONS, async () => {
  const gate = deferred();
  await withMainStops({ from: { index: 0, until: gate.promise }, replayStop: true }, async (world) => {
    const { pivot, executor, main } = world;
    const { ticketId, startThread } = await openTicket(world);

    await ask(world, startThread, `STOP:${ticketId}`, 2);
    assert.ok(main.results[0]!.text.startsWith(`ticket ${shown(ticketId)} stopped`));
    assert.ok(main.results[1]!.text.startsWith(`ticket ${shown(ticketId)} already stopped`));
    assert.equal(countIn(postedTexts(pivot, startThread), STOPPED(ticketId)), 1);
    assert.deepEqual(executor.stops, [ticketId]);
    gate.resolve();
  });
});

test("TS6: a stop asked from another thread gets one reply there and one in the Start Thread", TEST_OPTIONS, async () => {
  const gate = deferred();
  const starts = new Map<string, string>();
  await withMainStops({ from: { index: 0, until: gate.promise }, startThreadOf: (ticketId) => starts.get(ticketId) }, async (world) => {
    const { pivot } = world;
    const { ticketId, startThread } = await openTicket(world);
    starts.set(ticketId, startThread);
    const sendsBefore = world.telemetry.endedCount("pivot.outbox.send");

    await ask(world, OTHER_THREAD, `STOP:${ticketId}`, 1);
    await world.telemetry.waitEnded("pivot.outbox.send", sendsBefore + 2);
    assert.equal(countIn(postedTexts(pivot, OTHER_THREAD), STOPPED(ticketId)), 1, "one reply where the person asked");
    assert.equal(countIn(postedTexts(pivot, startThread), STOPPED(ticketId)), 1, "one reply in the Start Thread");
    const ids = [...postedTexts(pivot, OTHER_THREAD), ...postedTexts(pivot, startThread)].filter((text) => text === STOPPED(ticketId));
    assert.equal(ids.length, 2);
    gate.resolve();
  });
});
