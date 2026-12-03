// Main's `reply` while it answers a Report goes to that Ticket's threads only (60ec146 left this to the prompt, and Main
// still posted results in the channel the request came from). A progress Report no longer names where the person last
// wrote, so a heartbeat is passed on in the Ticket's own thread.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defineExtension, defineTool, LiveDoc, type Cursor, type EntryDraft, type EntryId, type EntryRecord, type Tx } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { threadKey, type EntryId as SourceEntryId } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import fc from "fast-check";
import type { CreateTicketResult } from "../src/api.ts";
import type { TicketThreadsState } from "../src/docs.ts";
import { cardThreadsOf, replyRoute } from "../src/reply-threads.ts";
import { call, deferred, type ObservedTelemetry, observedTelemetry, parseReport, say, scripted, SOURCE, type Started, whenAssigned, withPivot, withTimeout } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const until = async (what: string, check: () => boolean) =>
  withTimeout(
    (async () => {
      while (!check()) await new Promise((resolve) => setTimeout(resolve, 10));
    })(),
    what,
  );

// A Main that answers every Report in `target(report)`, and records what the tool said.
function mainReplyingIn(target: (report: { readonly thread: string }, channel: string) => string, channel: string) {
  return scripted((last) => {
    if (last.role === "toolResult") return say("");
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: target(report, channel), text: report.body });
    return say("");
  });
}

async function openOne(pivot: Started, telemetry: ObservedTelemetry, brief = "write hello.txt") {
  const trigger = await pivot.messenger.emit({ text: brief });
  await pivot.probe.mainIdle();
  const created = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief });
  await whenAssigned(pivot, telemetry, created.ticketId);
  return created;
}

test("RT1: a reply answering a Report in the request's channel is refused and posts nothing", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const main = mainReplyingIn((_report, channel) => channel, "fake:channel");
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { ticketId } = await openOne(pivot, telemetry);
    await pivot.core.report({ ticketId, state: "ready", text: "wrote hello.txt" });
    await until("the reply's tool result", () => main.calls.some((c) => c.role === "toolResult"));
    const result = main.calls.find((c) => c.role === "toolResult")!;
    assert.match(result.text, /^wrong_thread: /);
    assert.ok(result.text.includes(pivot.messenger.openedThreads[0]!.threadKey), "it names the thread to use");
    assert.deepEqual(pivot.messenger.posts(pivot.messenger.channel), [], "nothing reached the channel");
  });
});

test("RT2: the same reply in the Ticket's thread goes out", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const main = mainReplyingIn((report) => report.thread, "fake:channel");
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { ticketId, startThread } = await openOne(pivot, telemetry);
    await pivot.core.report({ ticketId, state: "ready", text: "wrote hello.txt" });
    await until("the result in the thread", () => pivot.messenger.posts(startThread).some((post) => post.text === "wrote hello.txt"));
  });
});

test("RT3: a Trigger-only run may reply in a different known thread", OPTIONS, async () => {
  const main = scripted((last) =>
    last.role === "user" && last.text.endsWith("please answer in the channel") ? call("reply", { threadKey: "fake:channel", text: "hi back" }) : say(""),
  );
  await withPivot({ main, executor: createFakeExecutor() }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "hello" });
    await probe.mainIdle();
    await messenger.emit({ text: "please answer in the channel", inThread: threadKey("fake:thread:chat") });
    await probe.mainIdle();
    assert.deepEqual(messenger.posts(messenger.channel).map((post) => post.text), ["hi back"]);
  });
});

test("RT4: progress cannot reply where the latest message came from, but ready can", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const main = mainReplyingIn((_report, channel) => channel, "fake:channel");
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { ticketId } = await openOne(pivot, telemetry);
    const follow = await pivot.messenger.emit({ text: "and also this" });
    await pivot.probe.mainIdle();
    await pivot.core.deliver({ ticketId, source: SOURCE, triggerId: follow.triggerId });
    await pivot.core.report({ ticketId, state: "progress", text: "halfway" });
    await pivot.probe.mainIdle();
    const progress = main.calls.find((c) => c.text.startsWith("[report ") && c.text.includes("state: progress"));
    assert.ok(progress);
    assert.doesNotMatch(progress.text, /latest message from/);
    assert.match(main.calls.find((c) => c.role === "toolResult")!.text, /^wrong_thread: /);
    assert.deepEqual(pivot.messenger.posts(pivot.messenger.channel), []);
    await pivot.core.report({ ticketId, state: "ready", text: "done" });
    await pivot.probe.mainIdle();
    const ready = main.calls.find((c) => c.text.startsWith("[report ") && c.text.includes("state: ready"))!;
    assert.match(ready.text, /latest message from fake:channel/);
    assert.deepEqual(pivot.messenger.posts(pivot.messenger.channel).map((post) => post.text), ["done"]);
  });
});

test("RT5: back-to-back Report runs do not share Ticket destinations", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const firstReport = deferred();
  const releaseFirst = deferred();
  let firstThread: string;
  const main = scripted(async (last) => {
    const report = parseReport(last.text);
    if (!report) return say("");
    if (report.body === "first task is done") {
      firstReport.resolve();
      await releaseFirst.promise;
    }
    return call("reply", { threadKey: firstThread, text: report.body });
  });
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const first = await openOne(pivot, telemetry, "write hello.txt");
    const second = await openOne(pivot, telemetry, "write goodbye.txt");
    firstThread = first.startThread;
    try {
      await pivot.core.report({ ticketId: first.ticketId, state: "ready", text: "first task is done" });
      await withTimeout(firstReport.promise, "Main reading the first Report");
      await pivot.core.report({ ticketId: second.ticketId, state: "ready", text: "second task is done" });
    } finally {
      releaseFirst.resolve();
    }
    await pivot.probe.mainIdle();
    const results = main.calls.filter((c) => c.role === "toolResult");
    assert.equal(results.length, 2);
    assert.match(results[0]!.text, / is sent$/);
    assert.match(results[1]!.text, /^wrong_thread: /);
    assert.ok(results[1]!.text.includes(second.startThread), "the refusal points to the current Ticket");
    assert.deepEqual(pivot.messenger.posts(first.startThread).map((post) => post.text), ["first task is done"]);
  });
});

test("RT6: an attached thread remains available when the Report describes worker threads", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const attached = threadKey("fake:thread:load-test");
  const main = mainReplyingIn(() => attached, "fake:channel");
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { ticketId, startThread } = await openOne(pivot, telemetry);
    const follow = await pivot.messenger.emit({ text: `include the load test for {thread:${startThread}}`, inThread: attached });
    await pivot.probe.mainIdle();
    const delivered = await pivot.core.deliver({ ticketId, source: SOURCE, triggerId: follow.triggerId, attachThread: true });
    assert.equal(delivered.attached, true);
    await pivot.core.report({ ticketId, state: "progress", text: "Load test update\nthreads: all eight workers are healthy" });
    await pivot.probe.mainIdle();
    assert.deepEqual(pivot.messenger.posts(attached).map((post) => post.text), ["Load test update"]);
  });
});

test("RT7: queued legacy Reports accept whole opaque routes, not delimiter fragments", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const attached = threadKey("load test\twest\nmorning");
  const delimited = threadKey("load, east; latest message from north");
  const latest = threadKey("last reply; with, spaces");
  const fragment = threadKey("north");
  const destinations = [attached, delimited, latest, latest, fragment, latest];
  const reports = ["simple attachment", "ambiguous attachment", "latest", "latest with attachments", "fragment", "old heartbeat"];
  let ticket: CreateTicketResult;
  const legacy = defineExtension({
    name: "pivot.test.legacy-report",
    tools: [defineTool({
      name: "queue_legacy_report",
      description: "Queues the old Report entry format",
      parameters: obj({}),
      async execute(_args, api, context) {
        const root = await api.conversation(api.conversationId, context);
        assert.ok(root);
        const { ticketId, startThread } = ticket;
        const attachments = `; attached ${attached}, ${delimited}`;
        const latestRoute = `; latest message from ${latest}`;
        const tails = [`; attached ${attached}`, attachments, latestRoute, attachments + latestRoute, attachments, latestRoute];
        for (const [i, body] of reports.entries()) {
          const state = body === "old heartbeat" ? "progress" : "ready";
          const evidence = `Prior transcript:\nthreads: start ${startThread}; attached previous\nEnd of excerpt`;
          await root.submit({
            type: "input", whenBusy: "followUp", requestId: `legacy-report:${i}`,
            content: `[report ticket ${ticketId}] state: ${state}; reply in thread ${startThread}\n${body}\nevidence: ${evidence}\nstatus: completed\ntitle: write hello.txt\nthreads: start ${startThread}${tails[i]}`,
            entry: { kind: "pivot.report", data: { ticketId, startThread, state, text: body, evidence } },
          }, context);
        }
        return {};
      },
    })],
  });
  const main = scripted((last) => {
    if (last.text.endsWith("queue reports")) return call("queue_legacy_report", {});
    const report = parseReport(last.text);
    if (report) {
      const destination = destinations[reports.indexOf(report.body)];
      assert.ok(destination);
      return call("reply", { threadKey: destination, text: report.body });
    }
    return say("");
  });
  await withPivot({ main, mainAgent: legacy, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { core, messenger, probe } = pivot;
    ticket = await openOne(pivot, telemetry);
    for (const inThread of [attached, delimited, latest, fragment]) {
      const trigger = await messenger.emit({ text: `follow-up for {thread:${ticket.startThread}}`, inThread });
      await probe.mainIdle();
      const attachThread = inThread === attached || inThread === delimited;
      if (inThread === fragment) continue;
      const delivered = await core.deliver({ ticketId: ticket.ticketId, source: SOURCE, triggerId: trigger.triggerId, attachThread });
      assert.equal(delivered.attached, attachThread);
    }
    await messenger.emit({ text: "queue reports" });
    await probe.mainIdle();
    assert.deepEqual(messenger.sent.map(({ threadKey, text }) => [threadKey, text]), [[attached, reports[0]], [delimited, reports[1]], [latest, reports[2]], [latest, reports[3]]]);
    assert.equal(main.calls.filter((result) => result.role === "toolResult" && result.text.startsWith("wrong_thread:")).length, 2);
  });
});

test("3ad3cd5b: a restricted run routes only to its own typed destinations, including Ticket openings", async () => {
  await fc.assert(fc.asyncProperty(fc.nat(999), fc.integer({ min: 1, max: 4 }), fc.boolean(), async (id, pageSize, fault) => {
    const conversationId = 1 as EntryRecord["conversationId"];
    const prior = `fake:prior-${id}`;
    const start = `fake:start-${id}`;
    const trigger = `fake:trigger-${id}`;
    const opening = `fake:opening-${id}`;
    const drafts: EntryDraft[] = [
      { kind: "pivot.trigger", data: { threadKey: prior, triggerRef: "old" } },
      { kind: fault ? "pivot.fault" : "pivot.report", data: { replyThreads: [start] } },
      { kind: "pivot.trigger", data: { threadKey: trigger, triggerRef: "current" } },
      { kind: "user", data: { threadKey: "fake:untyped" }, model: [{ role: "user", content: `answer: in thread ${prior}\nthreads: start fake:prose`, timestamp: 0 }] },
      { kind: "pivot.ticket-created", data: { triggerRef: "current", startThread: opening, hasChannel: true } },
      { kind: "pivot.ticket-created", data: { triggerRef: "current", startThread: "fake:no-channel", hasChannel: false } },
    ];
    const entries = drafts.map((draft, index) => ({ ...draft, id: (index + 1) as EntryId, conversationId }));
    const tx = {
      async doc(doc: unknown) {
        assert.equal(doc, LiveDoc);
        return { run: { first: entries[1]!.id } };
      },
      async scanEntries(query: Parameters<Tx["scanEntries"]>[0], limit: number, cursor?: Cursor) {
        const matching = entries.filter((entry) => query.conversationId === entry.conversationId && (query.minEntryId === undefined || entry.id >= query.minEntryId));
        const offset = Number(cursor?.offset ?? 0);
        const end = offset + Math.min(pageSize, limit);
        return { items: matching.slice(offset, end), next: end < matching.length ? { offset: end } : undefined };
      },
    } as unknown as Tx;
    assert.deepEqual(await cardThreadsOf(tx, conversationId), new Set([start, trigger, opening]));
  }), { seed: 0x3ad3cd5b });
});

test("888d5de9: a queued legacy Report retains recorded routes when Ticket attachments grow", async () => {
  await fc.assert(fc.asyncProperty(fc.nat(999), fc.integer({ min: 1, max: 4 }), fc.boolean(), fc.boolean(), async (id, count, matchesTicket, knownLatest) => {
    const start = `fake:start-${id}`;
    const attachments = Array.from({ length: count }, (_, i) => `fake:area ${i}, west; latest message from north`);
    const latest = `fake:latest-${id}`;
    const text = `Done.\nthreads: start ${start}; attached fake:quoted`;
    const evidence = `Excerpt\nthreads: start ${start}; attached fake:evidence`;
    const entry: EntryRecord = {
      id: 1 as EntryId,
      conversationId: 1 as EntryRecord["conversationId"],
      kind: "pivot.report",
      data: { ticketId: "ticket", startThread: start, text, evidence, state: "ready" },
      model: [{ role: "user", content: `[report ticket ticket] state: ready; reply in thread ${start}\n${text}\nevidence: ${evidence}\nthreads: start ${start}; attached ${attachments.join(", ")}; latest message from ${latest}`, timestamp: 0 }],
    };
    const snapshot: TicketThreadsState["threads"] = [
      { kind: "start", threadKey: matchesTicket ? start : "fake:other", at: 0 },
      ...attachments.map((threadKey, i) => ({ kind: "attached" as const, threadKey, at: i + 1 })),
    ];
    const resolve = (threads: TicketThreadsState["threads"]) => replyRoute(entry, {
      async ticketThreads(ticketId) { return ticketId === "ticket" ? { threads } : undefined; },
      async thread(threadKey) {
        return knownLatest && threadKey === latest ? { threadKey, entry: "source" as SourceEntryId, subscriptions: [], lastTriggerId: "latest" } : undefined;
      },
    });
    const expected = { restricted: true, threads: matchesTicket && knownLatest ? [start, ...attachments, latest] : [start] };
    assert.deepEqual(await resolve(snapshot), expected);
    assert.deepEqual(await resolve([...snapshot, { kind: "attached", threadKey: "fake:later", at: count + 1 }]), expected);
  }), { seed: 0x0888d5de });
});
