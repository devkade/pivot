// `/clear` (clear.ts): a person starts the Main Session's context over. The tests read the context Durable builds, so
// "started over" means the next request carries the ticket-state header and nothing else; the transcript, its Tickets and
// a message already waiting in Main's queue are all still there.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionHandle, Receive, WatchdogFactory } from "@pivot/extension-api";
import { entryId, threadKey } from "@pivot/extension-api";
import { CLEARED_LINE, CLEARED_NOTE } from "../src/compaction.ts";
import { CoreError } from "../src/index.ts";
import { clearedText } from "../src/messages.ts";
import { compactionParts, ON_REQUEST, parseSummary, withCompaction, type CompactionWorld } from "./compaction-kit.ts";
import { CONSOLE_SOURCE, consoleTrigger, deferred, SOURCE, startPivot, withTimeout } from "./kit.ts";
import { mainForReads } from "./read-kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

const ALPHA = "alpha blocked job";
const GAMMA = "invoice gamma job";

const rejectsWith = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: unknown) => error instanceof CoreError && error.code === code);

const resets = async (world: CompactionWorld): Promise<number> =>
  (await world.pivot.core.entries({ conversation: "main" })).items.filter((entry) => entry.kind === "reset").length;

// Main's context as one text, oldest first, so a test can say exactly what the model would read.
const contextText = async (world: CompactionWorld): Promise<string> =>
  (await world.pivot.probe.mainMessages()).map((message) => message.text).join("\n");

// A Main model that answers everything, but holds its `hold`th request until the test releases it: the way a test finds
// Main mid-turn. `entered` resolves once that request is waiting, so the test acts while the run is in flight.
function holdingMain(hold: number) {
  const parts = compactionParts();
  const entered = deferred();
  const gate = deferred();
  let seen = 0;
  const base = parts.main.factory;
  const main = {
    ...parts.main,
    factory: async (...args: Parameters<typeof base>) => {
      seen += 1;
      if (seen === hold) {
        entered.resolve();
        await gate.promise;
      }
      return base(...args);
    },
  };
  return { parts: { ...parts, main }, entered: entered.promise, release: () => gate.resolve() };
}

test("CL1: /clear starts the context over: the ticket-state header, no earlier message, and every record still there", TEST_OPTIONS, async () => {
  await withCompaction(ON_REQUEST, async (world) => {
    const a = await world.ticket(ALPHA, "blocked");
    const c = await world.ticket(GAMMA, "completed");
    await world.fill(3);
    const before = await world.pivot.probe.mainContext();
    assert.ok(before.messages >= 6, `Main read ${before.messages} messages before the clear`);
    const transcript = await world.pivot.core.entries({ conversation: "main" });
    const callsBefore = world.main.calls.length;

    const cleared = await world.pivot.core.clearMain({ requestId: "c1" });
    assert.equal(cleared.result, "cleared");

    const after = await world.pivot.probe.mainContext();
    assert.equal(after.messages, 1, "the header is the only message the model would read");
    assert.ok(after.reset !== undefined, "the head is the reset, not a compaction summary");
    assert.ok(after.chars < before.chars);
    const lines = after.reset.split("\n");
    assert.equal(lines[0]?.startsWith("pivot-state asof="), true);
    assert.equal(lines[1], CLEARED_LINE, "the header says the earlier turns are gone");
    assert.equal(lines.at(-1), CLEARED_NOTE);
    const header = parseSummary(after.reset);
    assert.deepEqual(
      header.open.map((ticket) => ticket.ticketId),
      [a.ticketId],
      "the open Ticket is named",
    );
    assert.equal(header.ended[0]?.ticketId, c.ticketId, "the newest ended Ticket is named");
    assert.deepEqual(header.digest, [], "no digest of what was said");
    assert.ok(!after.reset.includes("filler"), "nothing a person said is in it");

    assert.equal(world.main.calls.length, callsBefore, "clearing starts no run and costs no model call");
    assert.equal(await resets(world), 1);
    const kept = await world.pivot.core.entries({ conversation: "main" });
    assert.ok(kept.items.length > transcript.items.length, "the transcript keeps the old rows and adds the divider");
    assert.ok(
      kept.items.some((entry) => entry.kind === "trigger"),
      "what a person said is still in the history",
    );
  });
});

test("CL2: a repeated request clears once, and a bad request is refused before anything is written", TEST_OPTIONS, async () => {
  await withCompaction(ON_REQUEST, async (world) => {
    await world.fill(2);
    const { pivot } = world;
    await pivot.core.clearMain({ requestId: "c1" });
    const again = await pivot.core.clearMain({ requestId: "c1" });
    assert.equal(again.result, "cleared", "the repeat answers the first submission");
    assert.equal(await resets(world), 1, "and writes no second reset");

    await pivot.core.clearMain({ requestId: "c2" });
    assert.equal(await resets(world), 2, "a new request clears again, and changes nothing else");

    await rejectsWith(pivot.core.clearMain({ requestId: "" }), "invalid_input");
    await rejectsWith(pivot.core.clearMain({ requestId: "x".repeat(201) }), "invalid_input");
    assert.equal(await resets(world), 2);
  });
});

test("CL3: a person's /clear in a Thread clears Main and never reaches the model; the Thread is told", TEST_OPTIONS, async () => {
  await withCompaction(ON_REQUEST, async (world) => {
    const a = await world.ticket(ALPHA, "blocked");
    await world.fill(2);
    const callsBefore = world.main.calls.length;
    const sentBefore = world.messenger.sent.length;

    const trigger = await world.messenger.emit({ text: "/clear", addressed: true });

    assert.deepEqual(await world.pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId }), { kind: "cleared" });
    assert.equal(world.main.calls.length, callsBefore, "the model never read the command");
    const after = await world.pivot.probe.mainContext();
    assert.ok(after.reset !== undefined, "the context started over");
    assert.deepEqual(
      parseSummary(after.reset).open.map((ticket) => ticket.ticketId),
      [a.ticketId],
    );
    assert.equal(await resets(world), 1);
    const sent = world.messenger.sent.slice(sentBefore).filter((message) => message.text === clearedText("cleared"));
    assert.equal(sent.length, 1, "one short confirmation in the Thread");
    assert.equal(sent[0]?.threadKey, trigger.threadKeys[0]);

    // A platform redelivery of the same Trigger is a duplicate: the clear it already made stands, and no second one runs.
    await world.pivot.messenger.replay([trigger]);
    assert.equal(await resets(world), 1);
  });
});

test("CL4: /clear while Main is mid-turn waits for the boundary: the answer is kept and only then does the context start over", TEST_OPTIONS, async () => {
  const held = holdingMain(1);
  await withCompaction({ ...ON_REQUEST, parts: held.parts }, async (world) => {
    const first = world.messenger.emit({ text: "hello there", addressed: true });
    await withTimeout(held.entered, "Main to start its answer");
    assert.equal((await world.pivot.probe.mainContext()).reset, undefined);

    const cleared = await world.pivot.core.clearMain({ requestId: "c1" });
    assert.equal(cleared.result, "queued", "nothing is aborted: the reset waits for Main's turn boundary");
    assert.equal((await world.pivot.probe.mainContext()).reset, undefined, "the context is untouched while the turn runs");

    held.release();
    await first;
    await withTimeout(world.pivot.probe.mainIdle(), "Main to finish the turn the clear waited for");
    const after = await world.pivot.probe.mainContext();
    assert.ok(after.reset !== undefined, "the reset landed at the boundary");
    assert.equal(after.messages, 1);
    const transcript = await world.pivot.core.entries({ conversation: "main" });
    assert.ok(
      transcript.items.some((entry) => entry.kind === "assistant" && entry.text.length > 0),
      "the answer the turn was writing is still in the transcript",
    );
    assert.equal(await resets(world), 1);
  });
});

test("CL5: a message waiting behind a queued /clear lands in the new context, and Main answers it", TEST_OPTIONS, async () => {
  const held = holdingMain(1);
  await withCompaction({ ...ON_REQUEST, parts: held.parts }, async (world) => {
    const first = world.messenger.emit({ text: "BEFORE: the old turn", addressed: true });
    await withTimeout(held.entered, "Main to start its answer");
    // Both wait while Main is busy: the message, then the clear. A boundary places queued writes first, so the message
    // lands after the reset instead of being cut off by it.
    await withTimeout(world.messenger.emit({ text: "AFTER: the message that waits", addressed: true }), "the messenger to record the waiting message");
    const cleared = await world.pivot.core.clearMain({ requestId: "c1" });
    assert.equal(cleared.result, "queued");

    held.release();
    await first;
    await withTimeout(world.pivot.probe.mainIdle(), "Main to answer the message that waited");

    const context = await contextText(world);
    assert.ok(context.includes("AFTER: the message that waits"), "the waiting message is in the new context");
    assert.ok(!context.includes("BEFORE: the old turn"), "the turn before the clear is not");
    assert.equal(context.split("\n").filter((line) => line.startsWith("[trigger ")).length, 1, "one message, the one that waited");
    assert.ok(
      world.main.calls.some((call) => call.text.includes("AFTER: the message that waits")),
      "Main answered it",
    );
  });
});

test("CL6: only a person can clear: a Watchdog's /clear is a message that reaches Main", TEST_OPTIONS, async () => {
  const started = deferred();
  let deliver: Receive | undefined;
  const factory: WatchdogFactory = () => ({
    kind: "watchdog",
    name: "clear-watchdog",
    start: async (receive): Promise<ExtensionHandle> => {
      deliver = receive;
      started.resolve();
      return { stop: async () => undefined };
    },
  });
  const pivot = await startPivot({ main: mainForReads(), executor: compactionParts().executor.extension, watchdogs: [factory] });
  try {
    await withTimeout(started.promise, "the Watchdog to start");
    await deliver?.({
      source: { entry: entryId("clear-watchdog") },
      triggerId: "w1",
      threadKeys: [threadKey("discord:home")],
      author: { id: "watchdog" },
      text: "/clear",
      addressed: true,
      receivedAt: Date.now(),
      raw: {},
    });
    await withTimeout(pivot.probe.mainIdle(), "Main to answer the Watchdog's notice");
    const fromWatchdog = await pivot.core.read({ kind: "disposition", source: { entry: entryId("clear-watchdog") }, triggerId: "w1" });
    assert.equal(fromWatchdog?.kind, "main-session", "a Watchdog's notice reaches Main as a message, whatever it says");
    assert.equal((await pivot.probe.mainContext()).reset, undefined, "and clears nothing");
  } finally {
    await pivot.stop();
  }
});

test("CL7: a person's /clear handed straight to a Ticket is that Ticket's, and clears nothing", TEST_OPTIONS, async () => {
  await withCompaction(ON_REQUEST, async (world) => {
    const a = await world.ticket(ALPHA, "blocked");
    await world.fill(1);
    const handled = consoleTrigger("t2", "/clear");
    const received = await world.pivot.core.receive(handled, { deliverTo: a.ticketId });
    assert.equal(received.disposition.kind, "ticket");
    assert.deepEqual(await world.pivot.core.read({ kind: "disposition", source: CONSOLE_SOURCE, triggerId: "t2" }), { kind: "ticket", ticketId: a.ticketId });
    assert.equal((await world.pivot.probe.mainContext()).reset, undefined, "the Main Session's context is untouched");
  });
});

test("CL8: a /clear queued during a tool round ends that run at its boundary, and the round's work stays in the transcript", TEST_OPTIONS, async () => {
  const held = holdingMain(1);
  await withCompaction({ ...ON_REQUEST, parts: held.parts }, async (world) => {
    const turn = world.messenger.emit({ text: "CALL:read_tickets", addressed: true });
    await withTimeout(held.entered, "Main to start its first answer of the turn");
    const cleared = await world.pivot.core.clearMain({ requestId: "c1" });
    assert.equal(cleared.result, "queued");

    held.release();
    await turn;
    await withTimeout(world.pivot.probe.mainIdle(), "Main to settle the turn the clear cut");
    // The boundary after the tool round ends the run instead of asking the model again: that is the run a person's clear
    // gives up, and its request was never aborted mid-answer.
    assert.equal(world.main.calls.length, 1, "the cut run made no further model request");
    const after = await world.pivot.probe.mainContext();
    assert.ok(after.reset !== undefined, "the reset landed at that boundary");
    assert.equal(after.messages, 1);
    const kept = (await world.pivot.core.entries({ conversation: "main" })).items.map((entry) => entry.kind);
    assert.ok(kept.includes("tool_call") && kept.includes("tool_result"), "the round's work is still in the transcript");
  });
});

test("CL9: only the bare word is the command: a leading space or a mention stays a message", TEST_OPTIONS, async () => {
  await withCompaction(ON_REQUEST, async (world) => {
    await world.fill(1);
    // A person sending the word itself every way a platform or a composer can: the bare word clears, the same word behind
    // a space is their message (the console says so), a trailing space a platform added still clears, and a mention is text.
    const spaced = await world.messenger.emit({ text: " /clear", addressed: true });
    await withTimeout(world.pivot.probe.mainIdle(), "Main to answer the message that only looked like a command");
    assert.deepEqual(
      await world.pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: spaced.triggerId }),
      { kind: "main-session", candidates: [], started: [], delivered: [] },
      "a leading space keeps it a message",
    );
    assert.equal(await resets(world), 0);

    const mentioned = await world.messenger.emit({ text: "<@pivot> /clear", addressed: true });
    await withTimeout(world.pivot.probe.mainIdle(), "Main to answer the mention");
    assert.equal((await world.pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: mentioned.triggerId }))?.kind, "main-session");
    assert.equal(await resets(world), 0);

    const trailing = await world.messenger.emit({ text: "/clear ", addressed: true });
    assert.deepEqual(await world.pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trailing.triggerId }), { kind: "cleared" });
    assert.equal(await resets(world), 1, "a platform's trailing whitespace still clears");
    assert.ok((await world.pivot.probe.mainContext()).reset !== undefined);
  });
});
