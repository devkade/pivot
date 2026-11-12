import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { threadKey, type Report, type SourceContext } from "../src/index.ts";
import {
  channelContractCases,
  createFakeExecutor,
  createFakeExecutorAdapter,
  createFakeExecutorConversation,
  createFakeMessenger,
  createFakeMessengerAdapter,
  createMemoryCursors,
  executorContractCases,
  makeAssignment,
  makeTrigger,
  runChannelContract,
  runExecutorContract,
  runTriggerContract,
  triggerContractCases,
  type SurfaceContractAdapter,
  type SurfaceContractExtension,
} from "@pivot/extension-api/testing";

runTriggerContract(() => createFakeMessengerAdapter(), "fake messenger passes the trigger contract");
runTriggerContract(
  () => createFakeMessengerAdapter({ openThreads: false }),
  "fake messenger without openThread passes the trigger contract",
);
runChannelContract(() => createFakeMessengerAdapter(), "fake messenger passes the channel contract");
runChannelContract(
  () => createFakeMessengerAdapter({ openThreads: false }),
  "fake messenger without openThread passes the channel contract",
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
  }, { core: { report: async () => {} }, cursors: createMemoryCursors() });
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

test("fake messenger registers as one surface facet, carrying the same fake under both triggerApi and channelApi", () => {
  const fake = createFakeMessenger();
  assert.equal(fake.kind, "surface");
  assert.equal(fake.triggerApi, fake);
  assert.equal(fake.channelApi, fake);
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
  await fake.deliver("t1", "more", context, { key: "k1" });
  await fake.deliver("t1", "more", context, { key: "k1" });
  await fake.stop("t1", context);
  assert.deepEqual(fake.started, [assignment]);
  assert.deepEqual(fake.delivered, [{ ticketId: "t1", input: "more", key: "k1" }]);
  assert.deepEqual(fake.stopCalls, ["t1"]);
});

test("fake executor passes a draft's question, blocking and withdraw to the core unchanged", async () => {
  const fake = createFakeExecutor();
  const reports: Report[] = [];
  const context = { core: { report: async (r: Report) => void reports.push(r) } };
  fake.script("t2", [{ state: "progress", text: "p", question: "Which branch?", blocking: true, withdraw: ["q1"] }]);
  await fake.start(makeAssignment({ ticketId: "t2" }), context);
  await fake.settle();
  assert.deepEqual(reports, [{ ticketId: "t2", state: "progress", text: "p", question: "Which branch?", blocking: true, withdraw: ["q1"] }]);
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

test("the channel contract fails an adapter that posts a repeated messageId twice", async () => {
  const adapter = createFakeMessengerAdapter();
  const real = adapter.extension;
  const broken = { ...adapter, extension: { ...real, send: (k: Parameters<typeof real.send>[0], t: string) => real.send(k, t, randomUUID()) } };
  const cases = channelContractCases(() => broken);
  const once = cases.find((c) => c.name.includes("repeated messageId"))!;
  await assert.rejects(once.run());
});

test("the executor contract fails an adapter whose stop does not stop", async () => {
  const adapter = createFakeExecutorAdapter();
  const broken = { ...adapter, extension: { ...adapter.extension, stop: async () => {} } };
  const stopCase = executorContractCases(() => broken).find((c) => c.name.includes("after stop"))!;
  await assert.rejects(stopCase.run());
});

function findCase(cases: readonly { readonly name: string; run(): Promise<void | { readonly skip: string }> }[], name: string) {
  const found = cases.find((c) => c.name === name);
  assert.ok(found, name);
  return found!;
}

test("the trigger contract fails an adapter that ignores the cursors it is given", async () => {
  const adapter = createFakeMessengerAdapter();
  const skipCursors = (extension: SurfaceContractExtension): SurfaceContractExtension => ({
    ...extension,
    start: (receive, context: SourceContext) => extension.start(receive, { core: context.core } as SourceContext),
  });
  const broken: SurfaceContractAdapter = {
    get extension() {
      return skipCursors(adapter.extension);
    },
    driver: { ...adapter.driver, restart: async () => skipCursors(await adapter.driver.restart!()) },
  };
  const cases = triggerContractCases(() => broken);
  await assert.rejects(
    findCase(cases, "catches up on messages posted while it was stopped, from the cursors it is given").run(),
  );
});

test("the channel contract fails an adapter that posts blind on earlierAttemptAt", async () => {
  const make = () => {
    const adapter = createFakeMessengerAdapter();
    const blind = (extension: SurfaceContractExtension): SurfaceContractExtension => ({
      ...extension,
      send: (key, text, messageId) => extension.send(key, text, messageId),
    });
    return { ...adapter, driver: { ...adapter.driver, restart: async () => blind(await adapter.driver.restart!()) } };
  };
  const cases = channelContractCases(make);
  await assert.rejects(
    findCase(cases, "send with earlierAttemptAt does not post again when the earlier attempt landed").run(),
  );
});

test("the trigger contract fails an adapter that delivers past a rejected message", async () => {
  const make = () => {
    const adapter = createFakeMessengerAdapter();
    // No cursors: the fake falls back to delivering every live event as it comes, skipping the rejected one.
    const extension: SurfaceContractExtension = {
      ...adapter.extension,
      start: (receive, context) => adapter.extension.start(receive, { core: context.core } as SourceContext),
    };
    return { ...adapter, extension };
  };
  const cases = triggerContractCases(make);
  await assert.rejects(
    findCase(cases, "stops a thread at a message the core rejected and retries from it, never skipping ahead").run(),
  );
});

test("fake messenger throws instead of posting when the in-doubt lookup fails", async () => {
  const fake = createFakeMessenger();
  fake.failNextLookups(1);
  await assert.rejects(fake.send(fake.channel, "x", "m1", { earlierAttemptAt: Date.now() }), /lookup failed/);
  assert.deepEqual(fake.posts(fake.channel), []);
});

test("the executor contract fails an adapter that runs the Assignment again after a restart", async () => {
  const adapter = createFakeExecutorAdapter();
  const fake = adapter.extension;
  const broken = {
    ...adapter,
    restart: async () => ({ ...fake, start: (a: Parameters<typeof fake.start>[0], c: Parameters<typeof fake.start>[1]) => fake.deliver(a.ticketId, a.brief, c, { key: a.brief }) }),
  };
  const restartCase = executorContractCases(() => broken).find((c) => c.name.includes("new extension object"))!;
  await assert.rejects(restartCase.run());
});

test("the executor contract fails an adapter that dedupes start by Ticket only", async () => {
  const adapter = createFakeExecutorAdapter();
  const fake = adapter.extension;
  const seen = new Set<string>();
  const broken = {
    ...adapter,
    extension: {
      ...fake,
      async start(a: Parameters<typeof fake.start>[0], c: Parameters<typeof fake.start>[1]) {
        if (seen.has(a.ticketId)) return;
        seen.add(a.ticketId);
        await fake.start(a, c);
      },
    },
  };
  const numberCase = executorContractCases(() => broken).find((c) => c.name.includes("higher number"))!;
  await assert.rejects(numberCase.run());
});

test("the channel contract fails an adapter whose attachable is always true", async () => {
  const adapter = createFakeMessengerAdapter();
  const broken = { ...adapter, extension: { ...adapter.extension, attachable: () => true } };
  const cases = channelContractCases(() => broken);
  await assert.rejects(findCase(cases, "attachable is false for the watched channel stream and true for a Ticket thread").run());
});

test("fake messenger's references extracts {thread:<key>} references in order, once each", () => {
  const fake = createFakeMessenger();
  const trigger = makeTrigger({ text: "see {thread:fake:thread:a} and {thread:fake:b} and {thread:fake:thread:a}" });
  assert.deepEqual(fake.references!(trigger), [threadKey("fake:thread:a"), threadKey("fake:b")]);
  assert.equal(fake.attachable!(fake.channel), false);
  assert.equal(fake.attachable!(threadKey("fake:thread:a")), true);
});
