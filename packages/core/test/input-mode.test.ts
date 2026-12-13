// `input.mode`: how a person's own message reaches a turn that is already going. A `steer` message joins the running
// Main turn at its next tool boundary, so that same run reads it before it answers; a `queue` message waits for the run
// to end and starts the next one. The same choice rides with a delivery to a Ticket's Executor.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { entryId, threadKey, type Trigger, type WatchdogFactory } from "@pivot/extension-api";
import { call, CONSOLE_SOURCE, consoleTrigger, deferred, parseTrigger, say, scripted, withPivot, withTimeout, type Last, type Scripted } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

const read = (messages: readonly Last[]): string => messages.map((message) => message.text).join("\n");

// A Main whose first run holds its first request open until `gate` opens, then makes one tool call (the boundary a
// steered message is placed at) and answers with text, which ends the run. Any later run answers at once.
function gatedMain() {
  const gate = deferred();
  const started = deferred();
  const main: Scripted = scripted(async (_last, index) => {
    if (index === 0) {
      started.resolve();
      await gate.promise;
      return call("read_tickets", {});
    }
    return say("answered");
  });
  return { main, gate, started };
}

// What the run under `mode` did with the second message: how many model calls it took, and what the call after the tool
// boundary read. A steer is in that call; a queued message needs a second run, and only the third call has it.
async function conversationUnder(mode: "queue" | "steer") {
  const { main, gate, started } = gatedMain();
  return withPivot({ main, executor: createFakeExecutor(), inputMode: mode }, async ({ core }) => {
    await core.receive(consoleTrigger("first", "apple"));
    await withTimeout(started.promise, "the first Main request");
    // The person's second message arrives while the first run is still going.
    await core.receive(consoleTrigger("second", "banana"));
    gate.resolve();
    const wanted = mode === "steer" ? 2 : 3;
    await withTimeout(
      (async () => {
        while (main.calls.length < wanted) await main.whenCalls(main.calls.length + 1);
      })(),
      `the ${wanted} Main calls under ${mode}`,
    );
    return { calls: main.calls.length, second: read(main.conversations[1] ?? []), third: read(main.conversations[2] ?? []) };
  });
}

test("a steered message is read inside the run that was going, and a queued one waits for its own run", OPTIONS, async () => {
  const steer = await conversationUnder("steer");
  assert.match(steer.second, /banana/, "the held run read the steered message before it answered");
  assert.equal(steer.calls, 2, "the steered message started no second run");

  const queue = await conversationUnder("queue");
  assert.doesNotMatch(queue.second, /banana/, "a queued message is not placed at the held run's boundary");
  assert.equal(queue.calls, 3, "the queued message started the next run");
  assert.match(queue.third, /banana/, "the next run read the queued message");
});

test("reconfigure applies input.mode to the next message the person sends", OPTIONS, async () => {
  const { main, gate, started } = gatedMain();
  await withPivot({ main, executor: createFakeExecutor() }, async ({ core, pivot }) => {
    await core.receive(consoleTrigger("first", "apple"));
    await withTimeout(started.promise, "the first Main request");
    // The setting changes while the run is going: the message sent after it is the first to follow it.
    await pivot.reconfigure({ inputMode: "steer" });
    await core.receive(consoleTrigger("second", "banana"));
    gate.resolve();
    await withTimeout(main.whenCalls(2), "the held run's second request");
    assert.match(read(main.conversations[1] ?? []), /banana/, "the message sent after the change joined the run that was going");
    assert.equal(main.calls.length, 2, "and started no run of its own");
  });
});

// `inputMode` on the call is this one message's own pick; `other` is whichever mode the setting does not use, which is what
// the console's Option+Enter sends.
async function modeOfOneMessage(choice: "queue" | "steer" | "other", setting: "queue" | "steer"): Promise<string> {
  const { main, gate, started } = gatedMain();
  return withPivot({ main, executor: createFakeExecutor(), inputMode: setting }, async ({ core }) => {
    await core.receive(consoleTrigger("first", "apple"));
    await withTimeout(started.promise, "the first Main request");
    const second = await core.receive(consoleTrigger("second", "banana"), { inputMode: choice });
    gate.resolve();
    const wanted = second.inputMode === "steer" ? 2 : 3;
    await withTimeout(
      (async () => {
        while (main.calls.length < wanted) await main.whenCalls(main.calls.length + 1);
      })(),
      `the ${wanted} Main calls`,
    );
    const steered = read(main.conversations[1] ?? []).includes("banana");
    assert.equal(steered, second.inputMode === "steer", "the message joined the run exactly when its mode said steer");
    assert.equal(main.calls.length, wanted);
    return second.inputMode ?? "none";
  });
}

test("one message can take the other mode than the setting, and the call says which it took", OPTIONS, async () => {
  assert.equal(await modeOfOneMessage("steer", "queue"), "steer", "this message steers although the setting queues");
  assert.equal(await modeOfOneMessage("queue", "steer"), "queue", "and this one queues although the setting steers");
  assert.equal(await modeOfOneMessage("other", "queue"), "steer", "Option+Enter is the opposite of the setting");
  assert.equal(await modeOfOneMessage("other", "steer"), "queue");
  assert.equal(await modeOfOneMessage("steer", "steer"), "steer", "naming the setting's own mode changes nothing");
});

test("a Watchdog's notice keeps its queue however input.mode steers", OPTIONS, async () => {
  const { main, gate, started } = gatedMain();
  // A Watchdog hands the core a notice the way it does in production: through its own receive, with no person behind it.
  let notice: ((trigger: Trigger) => Promise<unknown>) | undefined;
  const factory: WatchdogFactory = () => ({
    kind: "watchdog",
    name: "input-mode-watchdog",
    start: async (receive) => {
      notice = receive;
      return { stop: async () => undefined };
    },
  });
  await withPivot({ main, executor: createFakeExecutor(), inputMode: "steer", watchdogs: [factory] }, async ({ core }) => {
    await withTimeout(
      (async () => {
        while (notice === undefined) await new Promise((resolve) => setTimeout(resolve, 5));
      })(),
      "the Watchdog to start",
    );
    await core.receive(consoleTrigger("first", "apple"));
    await withTimeout(started.promise, "the first Main request");
    await notice!({ source: { entry: entryId("input-mode-watchdog") }, triggerId: "w1", threadKeys: [threadKey("discord:home")], author: { id: "watchdog" }, text: "the build is late", addressed: true, receivedAt: Date.now(), raw: {} } as never);
    gate.resolve();
    await withTimeout(main.whenCalls(2), "the held run's second request");
    assert.doesNotMatch(read(main.conversations[1] ?? []), /the build is late/, "an automatic notice is not placed at the boundary of the run that was going");
    await withTimeout(main.whenCalls(3), "the notice's own run");
    assert.match(read(main.conversations[2] ?? []), /the build is late/, "it waits for the next run, as it always has");
  });
});

test("a delivery to a Ticket's Executor carries the person's mode", OPTIONS, async () => {
  const main: Scripted = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" });
    return say("ok");
  });
  const executor = createFakeExecutor();
  await withPivot({ main, executor, inputMode: "queue" }, async ({ core }) => {
    await core.receive(consoleTrigger("open", "make a ticket"));
    await withTimeout(
      (async () => {
        while ((await core.read({ kind: "open-tickets" })).length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
      })(),
      "Main to create the Ticket",
    );
    const [ticket] = await core.read({ kind: "open-tickets" });
    const follow = consoleTrigger("follow", "banana");
    await core.receive(follow);
    await core.deliver({ ticketId: ticket!.ticketId, source: CONSOLE_SOURCE, triggerId: follow.triggerId });
    await withTimeout(
      (async () => {
        while (executor.delivered.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
      })(),
      "the delivery to reach the Executor",
    );
    assert.equal(executor.delivered[0]?.whenBusy, "followUp", "queue hands the Executor a follow-up that waits for its run");

    // The same per-message pick on the hand-over: this message steers although the setting queues.
    const steering = consoleTrigger("steer-this", "cherry");
    await core.receive(steering);
    await core.deliver({ ticketId: ticket!.ticketId, source: CONSOLE_SOURCE, triggerId: steering.triggerId, inputMode: "steer" });
    await withTimeout(
      (async () => {
        while (executor.delivered.length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
      })(),
      "the second delivery to reach the Executor",
    );
    assert.equal(executor.delivered[1]?.whenBusy, "steer", "a message that named its own mode hands it to the Executor");
  });
});
