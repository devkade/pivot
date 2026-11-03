import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { threadKey, type Report } from "../src/index.ts";
import {
  createFakeExecutor,
  createFakeExecutorAdapter,
  createFakeExecutorConversation,
  createFakeMessenger,
  createFakeMessengerAdapter,
  executorContractCases,
  makeAssignment,
  makeTrigger,
  messengerContractCases,
  runExecutorContract,
  runMessengerContract,
} from "@pivot/plugin-sdk/testing";

runMessengerContract(() => createFakeMessengerAdapter(), "fake messenger passes the messenger contract");
runMessengerContract(
  () => createFakeMessengerAdapter({ openThreads: false }),
  "fake messenger without openThread passes the messenger contract",
);
runExecutorContract(() => createFakeExecutorAdapter(), "fake executor passes the executor contract");

test("fake messenger records sends once per messageId and keeps the thread history", async () => {
  const fake = createFakeMessenger();
  await fake.send(fake.channel, "hi", "m1");
  await fake.send(fake.channel, "hi", "m1");
  assert.deepEqual(fake.sent, [{ threadKey: fake.channel, text: "hi", messageId: "m1" }]);
});

test("fake messenger opens a thread per start Trigger and records it", async () => {
  const fake = createFakeMessenger();
  const trigger = makeTrigger({ triggerId: "msg-9" });
  const key = await fake.openThread!(trigger, "Papers");
  assert.equal(await fake.openThread!(trigger, "Papers"), key);
  assert.deepEqual(fake.openedThreads, [{ threadKey: key, startTriggerId: "msg-9", title: "Papers" }]);
});

test("fake messenger replays Triggers through receive and tracks the unacknowledged ones", async () => {
  const fake = createFakeMessenger();
  const seen: string[] = [];
  let fail = true;
  await fake.start(async (trigger) => {
    seen.push(trigger.triggerId);
    if (fail) throw new Error("not yet");
  }, { core: { report: async () => {} } });
  const trigger = await fake.emit({ text: "hello" });
  assert.equal(fake.receiveFailures.length, 1);
  assert.deepEqual(fake.unacknowledged.map((t) => t.triggerId), [trigger.triggerId]);
  fail = false;
  await fake.redeliverUnacknowledged();
  assert.deepEqual(fake.unacknowledged, []);
  await fake.replay([trigger]);
  assert.deepEqual(seen, [trigger.triggerId, trigger.triggerId, trigger.triggerId]);
});

test("fake messenger can fail sends and drop a thread", async () => {
  const fake = createFakeMessenger();
  fake.failNextSends(1);
  await assert.rejects(fake.send(fake.channel, "x", "m1"), /send failed/);
  assert.equal(await fake.send(fake.channel, "x", "m1"), "sent");
  const other = threadKey("fake:other");
  fake.deleteThread(other);
  assert.equal(await fake.send(other, "x", "m2"), "gone");
});

test("fake executor plays scripted Reports for start and deliver and records the calls", async () => {
  const fake = createFakeExecutor();
  const reports: Report[] = [];
  const context = { core: { report: async (r: Report) => void reports.push(r) } };
  fake.script("t1", [{ state: "progress", text: "p" }, { state: "ready", text: "r" }]);
  const assignment = makeAssignment({ ticketId: "t1" });
  await fake.start(assignment, context);
  await fake.settle();
  assert.deepEqual(reports.map((r) => r.state), ["progress", "ready"]);
  await fake.deliver("t1", "more", context);
  await fake.stop("t1", context);
  assert.deepEqual(fake.started, [assignment]);
  assert.deepEqual(fake.delivered, [{ ticketId: "t1", input: "more" }]);
  assert.deepEqual(fake.stopCalls, ["t1"]);
});

test("fake executor conversation returns the original run for a repeated submissionKey", async () => {
  let calls = 0;
  const conversation = createFakeExecutorConversation(async () => {
    calls++;
    return { status: "answered", reported: true };
  });
  const first = await conversation.submit("go", "assign:1");
  const second = await conversation.submit("go", "assign:1");
  assert.equal(first, second);
  assert.equal(calls, 1);
  assert.deepEqual(await first.outcome, { status: "answered", reported: true });
});

test("the messenger contract fails an adapter that posts a repeated messageId twice", async () => {
  const adapter = createFakeMessengerAdapter();
  const real = adapter.plugin;
  const broken = { ...adapter, plugin: { ...real, send: (k: Parameters<typeof real.send>[0], t: string) => real.send(k, t, randomUUID()) } };
  const cases = messengerContractCases(() => broken);
  const once = cases.find((c) => c.name.includes("repeated messageId"))!;
  await assert.rejects(once.run());
});

test("the executor contract fails an adapter whose stop does not stop", async () => {
  const adapter = createFakeExecutorAdapter();
  const broken = { ...adapter, plugin: { ...adapter.plugin, stop: async () => {} } };
  const stopCase = executorContractCases(() => broken).find((c) => c.name.includes("after stop"))!;
  await assert.rejects(stopCase.run());
});
