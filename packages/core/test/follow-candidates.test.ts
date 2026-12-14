import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { Storage } from "@earendil-works/pi-durable";
import { threadKey, type Trigger } from "@pivot/extension-api";
import { createFakeExecutor, createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import { triggerRefOf } from "../src/ids.ts";
import { parseCandidates } from "./follow-format.ts";
import {
  call,
  ctx,
  deferred,
  observedTelemetry,
  parseReport,
  parseTrigger,
  say,
  scripted,
  SOURCE,
  startPivot,
  withPivot,
  withTimeout,
  type Started,
} from "./kit.ts";
import { crashAt, execThatReports, fell, profileExecutor, TEST_OPTIONS, TICKET_ID } from "./recovery-kit.ts";

// A Main that only answers: the relays it saw are the evidence, keyed by the Trigger they carried.
function watchedMain() {
  const relays = new Map<string, ReturnType<typeof deferred<string>>>();
  const slot = (ref: string) => {
    let entry = relays.get(ref);
    if (!entry) {
      entry = deferred<string>();
      relays.set(ref, entry);
    }
    return entry;
  };
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) slot(trigger.ref).resolve(last.text);
    return say("ok");
  });
  return {
    main,
    relayOf: (trigger: Trigger) => withTimeout(slot(triggerRefOf(SOURCE, trigger.triggerId)).promise, `the relay of ${trigger.triggerId}`),
  };
}

// The fake Executor plus a way to wait until it was handed a Ticket's Assignment: only then can a Report decide the period.
function trackedExecutor() {
  const executor = createFakeExecutor();
  const waiting = new Map<string, ReturnType<typeof deferred<void>>>();
  const slot = (ticketId: string) => waiting.get(ticketId) ?? waiting.set(ticketId, deferred()).get(ticketId)!;
  const start = executor.start.bind(executor);
  executor.start = async (assignment, context) => {
    await start(assignment, context);
    slot(assignment.ticketId).resolve();
  };
  return { executor, started: (ticketId: string) => withTimeout(slot(ticketId).promise, `the Assignment of ${ticketId}`) };
}

type Tracked = ReturnType<typeof trackedExecutor>;

// A Ticket started from an unaddressed post, so the Main Session never sees it.
async function newTicket(pivot: Started, tracked: Tracked, brief = "work") {
  const trigger = await pivot.messenger.emit({ text: `start ${brief}`, addressed: false });
  const { ticketId, startThread } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief });
  await tracked.started(ticketId);
  return { ticketId, startThread };
}

const dispositionOf = (pivot: Started, trigger: Trigger) =>
  pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId });

test("CD1: a post in an open Ticket's Start Thread shows the Ticket as a candidate card", TEST_OPTIONS, async () => {
  const { main, relayOf } = watchedMain();
  const tracked = trackedExecutor();
  await withPivot({ main, executor: tracked.executor }, async (pivot) => {
    const { ticketId, startThread } = await newTicket(pivot, tracked);
    await pivot.core.report({ ticketId, state: "progress", text: "halfway" });

    const post = await pivot.messenger.emit({ text: "how is it going?", inThread: startThread });
    assert.deepEqual(await dispositionOf(pivot, post), { kind: "main-session", candidates: [ticketId], started: [], delivered: [] });

    const { cards, more } = parseCandidates(await relayOf(post));
    assert.deepEqual(cards, [
      { ticketId, stage: "open", goal: "work", title: "Ticket work report", via: ["start-thread"], latest: "progress: halfway", delivery: "continue" },
    ]);
    assert.equal(more, 0);
  });
});

test("CD2: ended and stopped Tickets are cards with the delivery they would get", TEST_OPTIONS, async () => {
  const { main, relayOf } = watchedMain();
  const tracked = trackedExecutor();
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: tracked.executor, telemetry }, async (pivot) => {
    const done = await newTicket(pivot, tracked, "finish me");
    const dropped = await newTicket(pivot, tracked, "drop me");
    const stopped = await newTicket(pivot, tracked, "stop me");
    await pivot.core.report({ ticketId: done.ticketId, state: "ready", text: "all done" });
    await pivot.core.report({ ticketId: dropped.ticketId, state: "dropped", text: "nothing to do" });
    await telemetry.waitEnded("pivot.ticket", 2);
    await pivot.probe.abortTicket(stopped.ticketId);
    await telemetry.waitFor(async () => (await pivot.core.read({ kind: "ticket", ticketId: stopped.ticketId }))?.stage === "stopped", "the Ticket to stop");

    const cardIn = async (ticket: { startThread: string }) => {
      const post = await pivot.messenger.emit({ text: "and another thing", inThread: threadKey(ticket.startThread) });
      return parseCandidates(await relayOf(post)).cards;
    };
    assert.deepEqual(await cardIn(done), [
      { ticketId: done.ticketId, stage: "completed", goal: "finish me", title: "Ticket work report", via: ["start-thread"], latest: "ready: all done", delivery: "resume" },
    ]);
    assert.deepEqual(await cardIn(dropped), [
      { ticketId: dropped.ticketId, stage: "dropped", goal: "drop me", title: "Ticket work report", via: ["start-thread"], latest: "dropped: nothing to do", delivery: "resume" },
    ]);
    assert.deepEqual(await cardIn(stopped), [
      { ticketId: stopped.ticketId, stage: "stopped", goal: "stop me", title: "Ticket work report", via: ["start-thread"], delivery: "refused" },
    ]);
  });
});

async function faultedTickets(storage: Storage): Promise<number> {
  const page = await storage.scanTasks({ kind: "pivot.ticket" }, 20, undefined, ctx);
  return page.items.filter((task) => task.state.status === "terminal" && task.state.outcome.status === "faulted").length;
}

test("CD2: a Ticket that ended by a fault is a faulted card that resumes", TEST_OPTIONS, async () => {
  const LIMIT = 2;
  const relays = new Map<string, ReturnType<typeof deferred<string>>>();
  const slot = (ref: string) => relays.get(ref) ?? relays.set(ref, deferred<string>()).get(ref)!;
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      slot(trigger.ref).resolve(last.text);
      return last.text.endsWith("please write hello.txt")
        ? call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" })
        : say("ok");
    }
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
    const fault = /^\[fault ticket (\S+)\] reply in thread (\S+)/.exec(last.text);
    if (fault) return call("reply", { threadKey: fault[2]!, text: "Sorry, the work did not finish." });
    return say("ok");
  });
  const exec = execThatReports();
  const { extension } = profileExecutor({ submit: true });
  const base = new MemoryStorage();
  let messenger: FakeMessenger = createFakeMessenger();

  const firstCrash = crashAt("settle.before-seal");
  const first = await startPivot({ main, exec, executor: extension, messenger, storage: firstCrash.wrap(base), testHooks: firstCrash.hooks, restartLimit: LIMIT });
  void messenger.emit({ text: "please write hello.txt" }).catch(() => undefined);
  await fell(first, firstCrash);

  for (let kills = 1; ; kills += 1) {
    assert.ok(kills <= LIMIT + 2, "the Ticket faulted within the bound");
    messenger = messenger.restart();
    const crash = crashAt("settle.before-seal");
    const telemetry = observedTelemetry();
    const opened = await startPivot({ main, exec, executor: extension, messenger, storage: crash.wrap(base), testHooks: crash.hooks, restartLimit: LIMIT, telemetry }).then(
      (started) => ({ started }),
      (error: unknown) => ({ error }),
    );
    if ("error" in opened) {
      await crash.hit;
      continue;
    }
    const next = opened.started;
    const outcome = await Promise.race([
      crash.hit.then(() => "crashed" as const),
      telemetry.waitFor(async () => (await faultedTickets(base)) === 1, "the Ticket to fault").then(() => "faulted" as const),
    ]);
    if (outcome === "crashed") {
      await fell(next, crash);
      continue;
    }
    try {
      const thread = messenger.openedThreads[0]!.threadKey;
      await telemetry.waitFor(async () => messenger.posts(thread).some((post) => post.text.startsWith("Sorry")), "Main to tell the person");
      const post = await messenger.emit({ text: "any news?", inThread: thread });
      const relay = await withTimeout(slot(triggerRefOf(SOURCE, post.triggerId)).promise, "the relay of the follow-up");
      assert.deepEqual(parseCandidates(relay).cards, [
        { ticketId: TICKET_ID, stage: "faulted", goal: "write hello.txt containing hi", title: "Ticket work report", via: ["start-thread"], delivery: "resume" },
      ]);
      assert.equal((await next.core.read({ kind: "ticket", ticketId: TICKET_ID }))?.stage, "open", "TicketView still reads a faulted Ticket as open");
    } finally {
      await next.stop();
    }
    break;
  }
});

test("CD3: with exactly one open candidate and a Main that only replies, nothing reaches the Executor", TEST_OPTIONS, async () => {
  const { main, relayOf } = watchedMain();
  const tracked = trackedExecutor();
  const executor = tracked.executor;
  await withPivot({ main, executor }, async (pivot) => {
    const { ticketId, startThread } = await newTicket(pivot, tracked);
    const post = await pivot.messenger.emit({ text: "please also make it blue", inThread: startThread });
    assert.equal(parseCandidates(await relayOf(post)).cards.length, 1);
    const sentinel = await pivot.messenger.emit({ text: "sentinel", inThread: startThread });
    await relayOf(sentinel);

    assert.deepEqual(executor.delivered, []);
    assert.equal(executor.started.length, 1);
    assert.deepEqual(await dispositionOf(pivot, post), { kind: "main-session", candidates: [ticketId], started: [], delivered: [] });
    const open = await pivot.core.read({ kind: "open-tickets" });
    assert.deepEqual(open.map((view) => [view.ticketId, view.assignments]), [[ticketId, 1]]);
  });
});

test("CD4: an unaddressed post in a Ticket's Thread reaches Main; one elsewhere that links to a Ticket is filtered", TEST_OPTIONS, async () => {
  const { main, relayOf } = watchedMain();
  const tracked = trackedExecutor();
  await withPivot({ main, executor: tracked.executor }, async (pivot) => {
    const { ticketId, startThread } = await newTicket(pivot, tracked);

    const inThread = await pivot.messenger.emit({ text: "just thinking aloud", addressed: false, inThread: startThread });
    assert.deepEqual(parseCandidates(await relayOf(inThread)).cards.map((card) => card.ticketId), [ticketId]);

    const linking = await pivot.messenger.emit({ text: `{thread:${startThread}} fyi`, addressed: false });
    assert.deepEqual(await dispositionOf(pivot, linking), { kind: "filtered", reason: "unaddressed" });
  });
});

test("CD5: a post that links a Ticket's Thread makes it a reference candidate, attachable from a conversation Thread", TEST_OPTIONS, async () => {
  const { main, relayOf } = watchedMain();
  const tracked = trackedExecutor();
  await withPivot({ main, executor: tracked.executor }, async (pivot) => {
    const { ticketId, startThread } = await newTicket(pivot, tracked);
    const elsewhere = threadKey("fake:thread:elsewhere");

    const post = await pivot.messenger.emit({ text: `change {thread:${startThread}} to blue`, inThread: elsewhere });
    assert.deepEqual(await dispositionOf(pivot, post), { kind: "main-session", candidates: [ticketId], started: [], delivered: [] });
    assert.deepEqual(parseCandidates(await relayOf(post)).cards, [
      { ticketId, stage: "open", goal: "work", title: "Ticket work report", via: ["reference"], delivery: "continue", attach: "possible" },
    ]);

    const plain = await pivot.messenger.emit({ text: "something else entirely", inThread: elsewhere });
    assert.deepEqual(parseCandidates(await relayOf(plain)).cards, [], "similar topic without a link: no card");
  });
});

test("CD5: a messenger without references gives no reference candidates, and one that throws still delivers", TEST_OPTIONS, async () => {
  for (const kind of ["missing", "throws"] as const) {
    const { main, relayOf } = watchedMain();
    const tracked = trackedExecutor();
    const messenger = createFakeMessenger();
    if (kind === "missing") delete (messenger as { references?: unknown }).references;
    else (messenger as { references: unknown }).references = () => {
      throw new Error("references failed");
    };
    await withPivot({ main, executor: tracked.executor, messenger }, async (pivot) => {
      const { startThread } = await newTicket(pivot, tracked);
      const post = await pivot.messenger.emit({ text: `change {thread:${startThread}} to blue`, inThread: threadKey("fake:thread:elsewhere") });
      const relay = await relayOf(post);
      assert.deepEqual(parseCandidates(relay).cards, [], kind);
      assert.deepEqual(await dispositionOf(pivot, post), { kind: "main-session", candidates: [], started: [], delivered: [] });
    });
  }
});

test("CD6: a link posted from the channel stream shows attach: not-possible", TEST_OPTIONS, async () => {
  const { main, relayOf } = watchedMain();
  const tracked = trackedExecutor();
  await withPivot({ main, executor: tracked.executor }, async (pivot) => {
    const { ticketId, startThread } = await newTicket(pivot, tracked);
    const post = await pivot.messenger.emit({ text: `see {thread:${startThread}}` });
    assert.deepEqual(parseCandidates(await relayOf(post)).cards, [
      { ticketId, stage: "open", goal: "work", title: "Ticket work report", via: ["reference"], delivery: "continue", attach: "not-possible" },
    ]);
  });
});

test("CD7: more than eight candidates show eight cards, open ones first, and name the rest", TEST_OPTIONS, async () => {
  const { main, relayOf } = watchedMain();
  const tracked = trackedExecutor();
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: tracked.executor, telemetry }, async (pivot) => {
    const tickets = [];
    for (let index = 0; index < 10; index += 1) tickets.push(await newTicket(pivot, tracked, `work ${index}`));
    const ended = tickets.slice(0, 2);
    for (const { ticketId } of ended) await pivot.core.report({ ticketId, state: "ready", text: "done" });
    await telemetry.waitEnded("pivot.ticket", 2);

    const post = await pivot.messenger.emit({ text: tickets.map(({ startThread }) => `{thread:${startThread}}`).join(" ") });
    const disposition = await dispositionOf(pivot, post);
    assert.deepEqual(disposition?.kind === "main-session" ? disposition.candidates : [], tickets.map(({ ticketId }) => ticketId));

    const { cards, more, moreIds } = parseCandidates(await relayOf(post));
    assert.equal(cards.length, 8);
    assert.ok(cards.every((card) => card.stage === "open"));
    assert.equal(more, 2);
    assert.deepEqual([...moreIds].sort(), ended.map(({ ticketId }) => ticketId).sort());
  });
});

test("CD8: a duplicate receive returns the original Disposition and relays nothing again", TEST_OPTIONS, async () => {
  const { main, relayOf } = watchedMain();
  const tracked = trackedExecutor();
  await withPivot({ main, executor: tracked.executor }, async (pivot) => {
    const { ticketId, startThread } = await newTicket(pivot, tracked);
    const post = await pivot.messenger.emit({ text: "how is it going?", inThread: startThread });
    await relayOf(post);

    const again = await pivot.core.receive(post);
    assert.equal(again.result, "duplicate");
    assert.deepEqual(again.disposition, { kind: "main-session", candidates: [ticketId], started: [], delivered: [] });

    const sentinel = await pivot.messenger.emit({ text: "sentinel", inThread: startThread });
    await relayOf(sentinel);
    const relayed = main.calls.flatMap((last) => parseTrigger(last.text)?.ref ?? []);
    assert.deepEqual(relayed, [triggerRefOf(SOURCE, post.triggerId), triggerRefOf(SOURCE, sentinel.triggerId)]);
  });
});

test("CD9: a candidate card carries the Ticket's goal: the brief's first line, one line and bounded", TEST_OPTIONS, async () => {
  const { main, relayOf } = watchedMain();
  const tracked = trackedExecutor();
  await withPivot({ main, executor: tracked.executor }, async (pivot) => {
    // Main opened the brief with a "Goal:" label and a second paragraph; the card names the goal once.
    const brief = `Goal: ${"x".repeat(200)}\n\nbecause the first paragraph is long`;
    const { startThread } = await newTicket(pivot, tracked, brief);
    const post = await pivot.messenger.emit({ text: "anything new?", inThread: startThread });
    const [card] = parseCandidates(await relayOf(post)).cards;
    assert.equal(card?.goal, `${"x".repeat(157)}...`, "the first line without its label, cut to the card's bound");
  });
});
