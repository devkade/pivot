// S7 end to end (contract section 4.3, E-STALL to E-REOPEN): the real host assembly and core with the SDK's fake messenger and
// fake executor, a faux Main Session, MemoryStorage and a manual clock. The Watchdog's timer is inert here (`every` never
// fires): the test drives `tick()` itself, so every tick runs at a time the test chose. Every wait is an exact event with a
// bounded timeout.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { watchdogReaderOf } from "@pivot/core";
import { startPivotHost, type PivotProbe } from "@pivot/host";
import { entryId, threadKey, type Clock, type ExecutorContext, type ExecutorExtension, type SourceContext } from "@pivot/extension-api";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createFakeExecutor, createFakeMessenger, waitUntil } from "@pivot/extension-api/testing";
import { createWatchdog, DEFAULT_WATCHDOG_CONFIG, type Watchdog, type WatchdogEvent } from "@pivot/extension-watchdog";
import { createManualClock } from "@pivot/extension-watchdog/testing";
import { withTimeout } from "../kit.ts";
import { call, deferred, fauxModels, observedTelemetry, openedIn, parseReport, parseTrigger, say, scripted } from "../kit.ts";

const OPTIONS = { timeout: 60_000 };
const MESSENGER_SOURCE = { entry: entryId("fake-messenger") };
const WATCH_SOURCE = { entry: entryId("e2e") };
const ASK = "Write a.txt containing aa and tell me when done.";
const MARKER = "WD-MARKER";
const PAST_STALL_MS = DEFAULT_WATCHDOG_CONFIG.stalledAfterMs + 3_600_000;
const SLACK_MS = 60_000;

interface Counter {
  readonly n: number;
  bump(): void;
  reached(count: number, what: string): Promise<void>;
}
function counter(): Counter {
  let n = 0;
  const waiters: { count: number; resolve: () => void }[] = [];
  return {
    get n() {
      return n;
    },
    bump() {
      n += 1;
      for (const waiter of waiters) if (n >= waiter.count) waiter.resolve();
    },
    reached(count, what) {
      if (n >= count) return Promise.resolve();
      return withTimeout(new Promise<void>((resolve) => waiters.push({ count, resolve })), what);
    },
  };
}

// The `key: value` lines of a Watchdog notice: the machine-consumed part of the text.
function noticeFields(body: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of body.split("\n")) {
    const found = /^(\w+): (.*)$/.exec(line);
    if (found) fields[found[1]!] = found[2]!;
  }
  return fields;
}
const START_LINE = "started on it";
const markerFor = (fields: Record<string, string>): string => `${MARKER} ${fields.kind} ${fields.ticket ?? fields.message ?? ""}`.trimEnd();

interface Options {
  readonly notifyThread?: string;
  readonly openStorage?: () => Promise<Storage>;
  readonly afterStart?: (ticketId: string, context: ExecutorContext) => Promise<void>;
  readonly loop?: { onFailure?: () => void; onOpen?: (attempt: number) => void };
  // Main stays silent after create_ticket instead of answering in the new thread: the run the silent-Ticket finding
  // exists to catch.
  readonly silentStart?: boolean;
}

async function startStack(options: Options = {}) {
  const manual = createManualClock(Date.now());
  const clock: Clock = { now: manual.now, every: () => ({ cancel() {} }) };
  const messenger = createFakeMessenger();
  const fake = createFakeExecutor();
  const reported: Promise<void>[] = [];
  const executor: ExecutorExtension = {
    ...fake,
    async start(assignment, context) {
      const result = await fake.start(assignment, context);
      if (options.afterStart) reported.push(options.afterStart(assignment.ticketId, context));
      return result;
    },
  };

  const notices: { ref: string; fields: Record<string, string> }[] = [];
  const created = counter();
  const noticeReplies = counter();
  const helloReplies = counter();
  let pending: Counter | undefined;
  const main = scripted((messages) => {
    const last = messages.at(-1)!;
    const opened = openedIn(last);
    if (last.role === "user" && opened) created.bump();
    if (last.role === "toolResult") {
      pending?.bump();
      pending = undefined;
    }
    // Main says its one start line in the new Ticket's thread; the core posts nothing there.
    if (opened && options.silentStart !== true) return call("reply", { threadKey: opened.thread, text: START_LINE });
    if (last.role === "toolResult" || opened) return say("ok");
    if (parseReport(last.text)) return say("noted");
    const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
    if (!trigger) return say("ok");
    const lines = trigger.body.split("\n");
    const ask = lines.find((line) => line.startsWith("Write "));
    if (lines.some((line) => line.startsWith("WATCHDOG NOTICE"))) {
      const fields = noticeFields(trigger.body);
      notices.push({ ref: trigger.ref, fields });
      pending = noticeReplies;
      return call("reply", { threadKey: trigger.thread, text: markerFor(fields) });
    }
    if (ask) {
      return call("create_ticket", { triggerRef: trigger.ref, brief: ask });
    }
    if (lines.some((line) => line.startsWith("hello"))) {
      pending = helloReplies;
      return call("reply", { threadKey: trigger.thread, text: "hello back" });
    }
    // A run's final text answers the person's message; empty text is the choice to stay silent, so these
    // scenarios count only the replies they script.
    return say("");
  });
  const { config: models } = fauxModels(main, scripted(() => say("nothing to do")));

  const watchdogs: Watchdog[] = [];
  const started: { promise: Promise<void>; resolve: () => void }[] = [];
  const events: WatchdogEvent[] = [];
  const watchdog = (reader: Parameters<typeof createWatchdog>[0]["reader"]) => {
    const inner = createWatchdog({
      reader,
      clock,
      config: { entry: WATCH_SOURCE.entry, ...(options.notifyThread ? { notifyThread: options.notifyThread } : {}) },
      onEvent: (event) => events.push(event),
    });
    const ready = deferred();
    started.push(ready);
    watchdogs.push(inner);
    return {
      ...inner,
      async start(...args: Parameters<Watchdog["start"]>) {
        const handle = await inner.start(...args);
        ready.resolve();
        return handle;
      },
    };
  };

  const telemetry = observedTelemetry();
  let probe: PivotProbe | undefined;
  const memory = new MemoryStorage();
  const host = await startPivotHost({
    ...models,
    telemetry,
    openStorage: options.openStorage ?? (async () => memory),
    extensions: [
      { name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) },
      { name: "@pivot/test-executor", facet: definePivotExtensionFacet(executor, { entryId: executor.name }) },
    ],
    executors: { test: { extension: executor.name } },
    defaultExecutor: "test",
    messengers: [messenger.name],
    watchdogs: [watchdog],
    testHooks: {
      onOpen(p) {
        probe = p;
      },
    },
    loop: {
      sleep: async () => {},
      ...(options.loop?.onFailure ? { onFailure: options.loop.onFailure } : {}),
      ...(options.loop?.onOpen ? { onOpen: (_running, attempt: number) => options.loop!.onOpen!(attempt) } : {}),
    },
  });
  await withTimeout(started[0]!.promise, "the Watchdog to start");

  const core = () => {
    const running = host.current();
    assert.ok(running, "Pivot is open");
    return running.core;
  };
  const ticketOf = async (triggerId: string): Promise<string> => {
    const disposition = await core().read({ kind: "disposition", source: MESSENGER_SOURCE, triggerId });
    assert.ok(disposition?.kind === "main-session" && disposition.started.length === 1, "one Ticket started from the ask");
    return disposition.started[0]!;
  };
  // A person asks; resolves with the Ticket and its thread once Main has created it.
  const ask = async (text = ASK, expected = created.n + 1) => {
    const trigger = await messenger.emit({ text });
    await created.reached(expected, "Main to create the Ticket");
    const ticketId = await ticketOf(trigger.triggerId);
    const view = await core().read({ kind: "ticket", ticketId });
    assert.ok(view, "the Ticket is readable");
    // Main's start line lands before any stall clock moves, so a story that is not about silence never raises it.
    if (options.silentStart !== true) {
      await waitUntil(async () => ((await core().read({ kind: "thread", threadKey: threadKey(view.startThread) }))?.lastMessageAt ?? 0) !== 0, "Main's start line to land");
    }
    return { ticketId, thread: view.startThread };
  };
  const markers = (thread: string) => messenger.posts(threadKey(thread)).filter((p) => p.text.startsWith(MARKER));
  const current = () => watchdogs.at(-1)!;
  // The tick that sees the Ticket for the first time, time passing, then the tick that finds it stalled.
  const stall = async (ms = PAST_STALL_MS) => {
    assert.equal((await current().tick()).raised.length, 0, "nothing is stalled at the first sighting");
    manual.advance(ms);
    return current().tick();
  };
  const close = async () => {
    await Promise.all(reported);
    await host.close();
    await host.done;
  };
  return { telemetry, clock, manual, messenger, fake, main, notices, created, noticeReplies, helloReplies, host, core, probe: () => probe!, ticketOf, ask, markers, current, watchdogs, started, events, stall, close, reported };
}

function failingWhile(inner: Storage, shouldFail: (batches: unknown) => boolean): Storage {
  return new Proxy(inner, {
    get(target, key) {
      if (key === "commit") {
        return async (...args: Parameters<Storage["commit"]>) => {
          if (shouldFail(args[0])) throw Object.assign(new Error("disk I/O error (injected)"), { code: "SQLITE_IOERR" });
          return target.commit(...args);
        };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

// A storage that fails the commit of a "second message" while armed: posting one ends the session failed and the host reopens it.
async function reopenable() {
  const dir = await mkdtemp(join(tmpdir(), "pivot-wd-reopen-"));
  let armed = false;
  const failed = deferred();
  const reopened = deferred();
  return {
    dispose: () => rm(dir, { recursive: true, force: true }),
    options: {
      openStorage: async () =>
        failingWhile(await openNodeSqliteStorage(join(dir, "pivot.sqlite")), (batches) => armed && JSON.stringify(batches).includes("second message")),
      loop: {
        onFailure: () => failed.resolve(),
        onOpen: (attempt: number) => {
          if (attempt === 2) reopened.resolve();
        },
      },
    },
    async reopen(messenger: { emit(post: { text: string }): Promise<unknown> }) {
      armed = true;
      await messenger.emit({ text: "second message" });
      await withTimeout(failed.promise, "the session to fail");
      armed = false;
      await withTimeout(reopened.promise, "the reopen");
    },
  };
}

test("E-STALL: a Ticket with no Report is noticed once and the notice reaches Main once", OPTIONS, async () => {
  const s = await startStack();
  try {
    const { ticketId, thread } = await s.ask();
    const first = await s.stall();
    assert.equal(first.raised.length, 1, "exactly one notice at the threshold");
    const id = first.raised[0]!;
    assert.match(id, new RegExp(`^stalled:${ticketId}:1:(?:r\\d+|a\\d+|none)$`));
    await s.noticeReplies.reached(1, "Main to answer the notice");
    for (let i = 0; i < 3; i++) assert.equal((await s.current().tick()).raised.length, 0, "a later tick raises nothing");

    assert.equal(s.notices.length, 1, "Main saw one notice");
    assert.ok(s.notices[0]!.ref.startsWith(`${WATCH_SOURCE.entry}:`), "the relay names the watchdog source");
    assert.equal(s.notices[0]!.fields.ticket, (await s.core().read({ kind: "ticket", ticketId }))!.displayId, "the notice names the stalled Ticket by its display alias");
    assert.equal(s.notices[0]!.fields.kind, "stalled-ticket");
    assert.deepEqual(s.markers(thread).map((p) => p.text), [markerFor(s.notices[0]!.fields)], "Main replied once, in the Ticket thread");
    const disposition = await s.core().read({ kind: "disposition", source: WATCH_SOURCE, triggerId: id });
    assert.equal(disposition?.kind, "main-session");
    assert.ok(disposition?.kind === "main-session" && disposition.candidates.includes(ticketId), "the Ticket is a candidate");
  } finally {
    await s.close();
  }
});

test("E-CONN: a connection that stays down is noticed in the channel and the reply is delivered after reconnect", OPTIONS, async () => {
  const channel = "fake:channel";
  const reopening = await reopenable();
  const s = await startStack({ notifyThread: channel, ...reopening.options });
  try {
    await s.messenger.emit({ text: "good morning" });
    await s.main.whenCalls(1);
    await s.messenger.setConnected(false);
    s.manual.advance(DEFAULT_WATCHDOG_CONFIG.connectionDownMs + SLACK_MS);
    const summary = await s.current().tick();
    assert.equal(summary.raised.length, 1);
    assert.match(summary.raised[0]!, /^health:.*connection:down:\d+$/);
    await s.noticeReplies.reached(1, "Main to answer the connection notice");
    assert.equal(s.notices.length, 1);
    assert.equal(s.notices[0]!.fields.kind, "connection");
    assert.equal(s.messenger.posts(threadKey(channel)).filter((p) => p.text.startsWith(MARKER)).length, 0, "nothing was posted while the connection is down");

    const health = await s.core().read({ kind: "health" });
    const entry = health.find((e) => e.key.endsWith("/connection"));
    assert.equal(entry?.status, "down", "the Health board shows the entry");
    const pending = await s.probe().pendingReceipts();
    assert.equal(pending.length, 1, "the reply's Receipt waits");
    assert.equal((await s.core().read({ kind: "receipt", messageId: pending[0]! }))?.status, "pending");

    await s.messenger.setConnected(true);
    await reopening.reopen(s.messenger);
    await s.telemetry.waitEnded("pivot.outbox.send", 2);
    assert.deepEqual(await s.probe().pendingReceipts(), []);
    assert.equal((await s.core().read({ kind: "receipt", messageId: pending[0]! }))?.status, "sent");
    assert.equal(s.messenger.posts(threadKey(channel)).filter((p) => p.text.startsWith(MARKER)).length, 1, "one reply in the channel");
    assert.equal((await s.current().tick()).raised.length, 0, "no second notice for the same outage");
  } finally {
    await reopening.dispose();
    await s.close();
  }
});

test("E-UNKNOWN: a notify thread nobody posted in is skipped and stays unbound", OPTIONS, async () => {
  const ghost = "fake:ghost";
  const s = await startStack({ notifyThread: ghost });
  try {
    await s.messenger.setConnected(false);
    s.manual.advance(DEFAULT_WATCHDOG_CONFIG.connectionDownMs + SLACK_MS);
    const summary = await s.current().tick();
    assert.equal(summary.raised.length, 0, "no Trigger for an unknown Thread");
    assert.ok(s.events.some((e) => e.type === "skipped-unknown-thread" && e.threadKey === ghost));
    assert.equal(s.notices.length, 0);
    assert.equal(await s.core().read({ kind: "thread", threadKey: threadKey(ghost) }), undefined, "reading the Thread did not create it");

    await s.messenger.setConnected(true);
    await s.messenger.emit({ text: "hello there", inThread: threadKey(ghost) });
    await s.helloReplies.reached(1, "Main to answer the person in the ghost thread");
    assert.deepEqual(s.messenger.posts(threadKey(ghost)).map((p) => p.text), ["hello back"], "the reply reached the messenger");
    assert.equal(s.notices.length, 0, "the Watchdog never reached Main");
  } finally {
    await s.close();
  }
});

test("E-SILENT: a Ticket whose thread nobody ever wrote in is noticed once, in that thread", OPTIONS, async () => {
  // Main creates the Ticket and then says nothing: no start line, and the core posts none on its behalf.
  const s = await startStack({ silentStart: true });
  try {
    const { ticketId, thread } = await s.ask();
    assert.equal((await s.core().read({ kind: "thread", threadKey: threadKey(thread) }))?.lastMessageAt, 0, "nothing reached the new thread");

    assert.equal((await s.current().tick()).raised.length, 0);
    s.manual.advance(DEFAULT_WATCHDOG_CONFIG.silentThreadMs + SLACK_MS);
    const summary = await s.current().tick();
    const id = summary.raised.find((r) => r.startsWith(`silent:${ticketId}:`));
    assert.ok(id, `the silent-thread detector fired; raised ${summary.raised}`);
    await s.noticeReplies.reached(1, "Main to answer the silent-thread notice");
    assert.equal(s.notices[0]!.fields.kind, "ticket-silent");
    assert.equal(s.notices[0]!.fields.ticket, (await s.core().read({ kind: "ticket", ticketId }))!.displayId);
    assert.equal(s.markers(thread).length, 1, "the notice was answered in the Ticket's thread");
    for (let i = 0; i < 2; i++) assert.ok(!(await s.current().tick()).raised.includes(id), "the same silence is not raised again");
  } finally {
    await s.close();
  }
});

test("E-SILENT-OK: a Ticket Main announced in its own thread raises no silent-thread notice", OPTIONS, async () => {
  const s = await startStack();
  try {
    const { thread } = await s.ask();
    await waitUntil(async () => ((await s.core().read({ kind: "thread", threadKey: threadKey(thread) }))?.lastMessageAt ?? 0) !== 0, "Main's start line to land");
    assert.deepEqual(s.messenger.posts(threadKey(thread)).map((p) => p.text), [START_LINE], "the thread's first post is Main's own line");
    assert.equal((await s.current().tick()).raised.length, 0);
    s.manual.advance(DEFAULT_WATCHDOG_CONFIG.silentThreadMs + SLACK_MS);
    assert.ok(!(await s.current().tick()).raised.some((r) => r.startsWith("silent:")), "no silent-thread finding");
  } finally {
    await s.close();
  }
});

test("E-RO: a Watchdog built over a recording core view touches only read and receive", OPTIONS, async () => {
  const s = await startStack();
  try {
    const { thread } = await s.ask();
    const running = s.host.current()!;
    const used = new Set<string>();
    const view = new Proxy(running.core, {
      get(target, key) {
        used.add(String(key));
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const context: SourceContext = {
      core: {
        report: async () => {
          throw new Error("the Watchdog has no authority to report");
        },
      },
      cursors: { list: async () => [], seed: async () => {} },
      store: {
        read: async () => {
          throw new Error("the Watchdog has no store");
        },
        commit: async () => {
          throw new Error("the Watchdog has no store");
        },
      },
      deliver: async () => {
        throw new Error("the Watchdog hands no Trigger to a Ticket");
      },
    };
    const watchdog = createWatchdog({ reader: watchdogReaderOf(view), clock: s.clock, config: { entry: "e2e-ro" } });
    await watchdog.start(async (trigger) => {
      await view.receive(trigger);
    }, context);
    assert.equal((await watchdog.tick()).raised.length, 0);
    s.manual.advance(PAST_STALL_MS);
    const summary = await watchdog.tick();
    assert.equal(summary.raised.length, 1);
    await s.noticeReplies.reached(1, "Main to answer the notice");
    assert.equal(s.markers(thread).length, 1);
    assert.deepEqual([...used].sort(), ["read", "receive"], "nothing but read and receive");
  } finally {
    await s.close();
  }
});

test("E-BLOCKED: a blocked Report is not a stall", OPTIONS, async () => {
  const s = await startStack({
    afterStart: async (ticketId, context) => {
      await context.core.report({ ticketId, state: "blocked", text: "cannot pick the file name", question: "which name?" });
    },
  });
  try {
    await s.ask();
    await withTimeout(Promise.all(s.reported), "the blocked Report");
    const summary = await s.stall();
    assert.equal(summary.raised.length, 0, "a blocked Ticket is waiting for a person, not stalled");
    assert.equal((await s.current().tick()).raised.length, 0);
    assert.equal(s.notices.length, 0);
  } finally {
    await s.close();
  }
});

test("E-REOPEN: after the session reopens the new Watchdog does not notify the same stall again", OPTIONS, async () => {
  const reopening = await reopenable();
  const s = await startStack(reopening.options);
  try {
    const { ticketId, thread } = await s.ask();
    const first = await s.stall();
    assert.equal(first.raised.length, 1);
    await s.noticeReplies.reached(1, "Main to answer the notice");
    assert.equal(s.markers(thread).length, 1);

    await reopening.reopen(s.messenger);
    await withTimeout(s.started[1]!.promise, "the new Watchdog to start");
    assert.equal(s.watchdogs.length, 2, "one Watchdog per open");
    assert.deepEqual(await s.watchdogs[0]!.tick(), { status: "done", findings: 0, raised: [] }, "the old Watchdog was stopped");

    const again = await s.stall();
    assert.equal(again.raised.length, 1, "the new Watchdog raised the finding");
    assert.equal(again.raised[0], first.raised[0], "with the same id");
    assert.equal((await s.core().read({ kind: "open-tickets" })).map((t) => t.ticketId).includes(ticketId), true);
    assert.equal(s.notices.length, 1, "the core answered duplicate: Main saw one notice in total");
    assert.equal(s.markers(thread).length, 1, "one marker in the thread");
  } finally {
    await reopening.dispose();
    await s.close();
  }
});
