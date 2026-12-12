import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sep } from "node:path";
import { threadKey, ticketPath, type ExecutorContext, type ExecutorInput, type Report, type SourceContext } from "../src/index.ts";
import {
  agentContractCases,
  channelContractCases,
  createFakeAgent,
  createFakeAgentAdapter,
  createFakeExecutor,
  createFakeExecutorAdapter,
  createFakeExecutorConversation,
  createFakeMessenger,
  createFakeMessengerAdapter,
  createFakeWebhook,
  createFakeWebhookAdapter,
  createFakePaneDriver,
  createFakePaneDriverAdapter,
  createMemoryClaimStore,
  createMemoryCursors,
  createMemoryStore,
  executorContractCases,
  makeAssignment,
  makeTrigger,
  runAgentContract,
  runChannelContract,
  runExecutorContract,
  runTriggerContract,
  runWebhookContract,
  triggerContractCases,
  webhookContractCases,
  type SurfaceContractAdapter,
  type SurfaceContractExtension,
} from "@pivot/extension-api/testing";

function makeExecutorContext(ticketId: string, reports: Report[]): ExecutorContext {
  return {
    core: { report: async (r: Report) => void reports.push(r), progress: async () => "relayed" },
    workDir: `/fake/agent/tickets/${ticketId}`,
    ticketId,
    claim: createMemoryClaimStore(),
  };
}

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
runChannelContract(
  () => createFakeMessengerAdapter({ textLimit: { max: 40, unit: "code-points" } }),
  "fake messenger with a small limit passes the channel contract",
);
runExecutorContract(() => createFakeExecutorAdapter(), "fake executor passes the executor contract");
runWebhookContract(() => createFakeWebhookAdapter(), "fake webhook passes the webhook contract");
runAgentContract(() => createFakeAgentAdapter(), "fake agent passes the agent contract");

test("fake messenger records sends once per messageId and keeps the thread history", async () => {
  const fake = createFakeMessenger();
  await fake.send(fake.channel, "hi", "m1");
  await fake.send(fake.channel, "hi", "m1");
  assert.deepEqual(fake.sent, [{ threadKey: fake.channel, text: "hi", messageId: "m1" }]);
});

test("fake messenger declares a limit and posts a longer text as pieces within it", async () => {
  const fake = createFakeMessenger({ textLimit: { max: 10, unit: "code-points" } });
  assert.deepEqual(fake.textLimit, { max: 10, unit: "code-points" });
  const text = "x".repeat(25);
  await fake.send(fake.channel, text, "long");
  assert.deepEqual(
    fake.posts(fake.channel).map((post) => post.text),
    ["x".repeat(10), "x".repeat(10), "x".repeat(5)],
  );
  assert.deepEqual(fake.sent, [{ threadKey: fake.channel, text, messageId: "long" }], "one send, its text whole");
});

test("fake messenger recovers the final post of a completed split retry", async () => {
  const fake = createFakeMessenger({ textLimit: { max: 10, unit: "code-points" } });
  const text = "x".repeat(30);
  const attempt = { earlierAttemptAt: Date.now() };
  fake.failPost(2);
  await assert.rejects(fake.send(fake.channel, text, "split"), /post failed/);
  const completed = await fake.send(fake.channel, text, "split", attempt);
  assert.deepEqual(completed, { status: "sent", post: await fake.latestPost?.(fake.channel) });
  const count = fake.posts(fake.channel).length;
  const restarted = fake.restart();
  assert.deepEqual(await restarted.send(fake.channel, text, "split", attempt), completed);
  assert.equal(restarted.posts(fake.channel).length, count);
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
  }, { core: { report: async () => {} }, cursors: createMemoryCursors(), store: createMemoryStore() });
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
  const sent = await fake.send(fake.channel, "x", "m1");
  assert.equal(typeof sent === "string" ? sent : sent.status, "sent");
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
  const context = makeExecutorContext("t1", reports);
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
  const context = makeExecutorContext("t2", reports);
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

runExecutorContract(() => createFakePaneDriverAdapter(), "fake pane driver passes the executor contract");

// The pane driver is the external shape P6 describes; these four are the properties an external Executor must show and
// a plain fake cannot express, because they are about state that outlives the extension object.
test("a pane driver re-attaches after a restart instead of spawning a second pane", async () => {
  const driver = createFakePaneDriver();
  const context = makeExecutorContext("t1", []);
  const assignment = makeAssignment({ ticketId: "t1" });
  await driver.start(assignment, context);
  const reopened = driver.restart();
  await reopened.start(assignment, context);
  assert.deepEqual(reopened.started, [assignment], "the pane is found, not spawned again");
  assert.equal(reopened.isPaneAlive("t1"), true);
});

test("a pane driver reports failed when its pane is gone instead of pretending to run", async () => {
  const driver = createFakePaneDriver();
  const reports: Report[] = [];
  const assignment = makeAssignment({ ticketId: "t1" });
  await driver.start(assignment, makeExecutorContext("t1", reports));
  await driver.stop("t1", makeExecutorContext("t1", reports));
  const reopened = driver.restart();
  await reopened.start(assignment, makeExecutorContext("t1", reports));
  assert.deepEqual(reports.map((r) => r.state), ["failed"]);
});

test("a pane driver writes a claim that carries evidence, and the next run reads it", async () => {
  const driver = createFakePaneDriver();
  const context = makeExecutorContext("t1", []);
  driver.script("t1", [{ state: "ready", text: "done", evidence: "pnpm test: 412 passing" }]);
  await driver.start(makeAssignment({ ticketId: "t1" }), context);
  await driver.settle();
  const claim = await context.claim.read(1);
  assert.equal(claim?.evidence.summary, "pnpm test: 412 passing");
  assert.ok(claim?.evidence.command !== undefined, "a claim that carries evidence says what was run");
});

test("stop proves the pane dead, and reconcile kills a pane whose Ticket is no longer open", async () => {
  const driver = createFakePaneDriver();
  const context = makeExecutorContext("t1", []);
  await driver.start(makeAssignment({ ticketId: "t1" }), context);
  await driver.stop("t1", context);
  assert.equal(driver.isPaneAlive("t1"), false);

  const other = createFakePaneDriver();
  await other.start(makeAssignment({ ticketId: "t2" }), makeExecutorContext("t2", []));
  await other.reconcile({ openTickets: [], workDirOf: (ticketId) => `/fake/agent/tickets/${ticketId}` });
  assert.equal(other.isPaneAlive("t2"), false);
  assert.deepEqual(other.reconciledAway, ["t2"]);
});

test("the executor contract fails an adapter that injects into a busy pane", async () => {
  const adapter = createFakePaneDriverAdapter();
  const real = adapter.extension;
  // A driver that hands the delivery to the pane at once instead of waiting for the run in flight to end.
  const broken = {
    ...adapter,
    extension: {
      ...real,
      async deliver(ticketId: string, _input: ExecutorInput, context: ExecutorContext) {
        await context.core.report({ ticketId, state: "ready", text: "second" });
      },
    },
  };
  const busyCase = executorContractCases(() => broken).find((c) => c.name.includes("never injects into a run"))!;
  await assert.rejects(busyCase.run());
});

test("ticketPath refuses an absolute path and one that escapes the Ticket's directory", () => {
  assert.equal(ticketPath("t1", "notes/today.md"), `notes${sep}today.md`);
  for (const bad of ["", "/etc/passwd", "..", "../other/hello.txt", "a/../.."]) {
    assert.throws(() => ticketPath("t1", bad), bad === "" ? /non-empty relative/ : /escapes|non-empty relative/);
  }
});

test("the webhook contract fails a public route that answers 2xx to an unauthenticated sender", async () => {
  const adapter = createFakeWebhookAdapter();
  const routes = adapter.extension.routes.map((route) =>
    route.trust === "public" ? { ...route, handle: async () => ({ status: 202 as const, body: {} }) as never } : route,
  );
  const cases = webhookContractCases(() => ({ ...adapter, extension: { ...adapter.extension, routes } }));
  await assert.rejects(findCase(cases, "a public route refuses a request that proves no sender").run());
  await assert.rejects(findCase(cases, "a public route answers 2xx only with a verified sender").run());
});

test("the webhook contract fails a public route that takes a body signed for other bytes", async () => {
  const fake = createFakeWebhook();
  const body = new TextEncoder().encode(JSON.stringify({ text: "a push arrived" }));
  const routes = fake.api.routes.map((route) =>
    route.trust === "public"
      ? { ...route, handle: async (request: Parameters<typeof route.handle>[0]) => route.handle({ ...request, raw: body } as never) }
      : route,
  );
  const cases = webhookContractCases(() => ({
    extension: { ...fake.api, routes },
    driver: {
      entryId: fake.entryId,
      signed: (route) => ({ method: route.methods[0]!, path: route.path, query: {}, headers: fake.sign(body), raw: body }),
      unsigned: (route) => ({ method: route.methods[0]!, path: route.path, query: {}, headers: {}, raw: body }),
    },
  }));
  await assert.rejects(findCase(cases, "a public route refuses a body its sender did not sign").run());
});

test("the fake webhook raises one Trigger per accepted push and nothing for a refused one", async () => {
  const fake = createFakeWebhook();
  const body = new TextEncoder().encode(JSON.stringify({ text: "deploy finished" }));
  const push = fake.api.routes.find((route) => route.path === "/push")!;
  const raised: { text: string }[] = [];
  const request = { method: "POST" as const, path: "/push" as const, query: {}, raw: body, emit: async (t: { text: string }) => void raised.push(t) };
  assert.equal((await push.handle({ ...request, headers: {} } as never)).status, 401);
  assert.equal((await push.handle({ ...request, headers: fake.sign(body) } as never)).status, 202);
  assert.deepEqual(raised.map((t) => t.text), ["deploy finished"]);
  assert.deepEqual(fake.accepted, ["deploy finished"]);
});

test("the agent contract fails a bundle whose tool is not the one its package name promises", async () => {
  const adapter = createFakeAgentAdapter();
  const renamed = createFakeAgent({ name: "shout" });
  const cases = agentContractCases(() => ({ ...adapter, extension: { ...renamed, durable: { ...renamed.durable, name: adapter.extension.durable.name } } }));
  await assert.rejects(findCase(cases, "a tool package builds the one tool its name promises").run());
});

test("the agent contract fails a bundle on no bundle, and one that names a tool twice", async () => {
  const adapter = createFakeAgentAdapter();
  const stray = agentContractCases(() => ({ ...adapter, extension: { ...adapter.extension, scope: "neither" as never } }));
  await assert.rejects(findCase(stray, "joins one bundle, or both, and never neither").run());
  const tool = adapter.extension.durable.tools![0]!;
  const twice = agentContractCases(() => ({ ...adapter, extension: { ...adapter.extension, durable: { ...adapter.extension.durable, tools: [tool, tool] } } }));
  await assert.rejects(findCase(twice, "contributes every name once, so a collision can only come from another entry").run());
});
