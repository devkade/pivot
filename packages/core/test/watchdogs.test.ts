import assert from "node:assert/strict";
import { test } from "node:test";
import { threadKey, type ExtensionHandle, type Receive, type WatchdogFactory, type WatchdogExtension, type WatchdogReader } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { readOnlySourceContext, startWatchdogs, watchdogReaderOf } from "../src/watchdogs.ts";
import { consoleTrigger, deferred, say, scripted, SOURCE, startPivot, withPivot, withTimeout } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

function extension(name: string, begin: () => Promise<ExtensionHandle | void>): WatchdogExtension {
  return { kind: "watchdog", name, start: () => begin() };
}

test("W1: starting stops each Watchdog when the session closes, and builds one per start", async () => {
  const closed = deferred();
  const started = deferred();
  const stopped = deferred();
  let factoryCalls = 0;
  const factory: WatchdogFactory = () => {
    factoryCalls++;
    return extension("fake-watchdog", async () => {
      started.resolve();
      return { stop: async () => stopped.resolve() };
    });
  };
  startWatchdogs({ core: undefined as never, closed: closed.promise, factories: [factory], onError: (error) => assert.fail(String(error)) });
  await withTimeout(started.promise, "the Watchdog to start");
  assert.equal(factoryCalls, 1);
  closed.resolve();
  await withTimeout(stopped.promise, "the Watchdog to stop");
});

test("W2: the reader makes only the four read queries", async () => {
  const kinds: string[] = [];
  const core = {
    read: async (query: { kind: string }) => {
      kinds.push(query.kind);
      return query.kind === "open-tickets" || query.kind === "health" || query.kind === "jobs" ? [] : undefined;
    },
  };
  const reader = watchdogReaderOf(core as never);
  assert.deepEqual(Object.keys(reader).sort(), ["health", "openTickets", "thread"]);
  await reader.health();
  await reader.openTickets();
  assert.equal(await reader.thread("discord:c1"), undefined);
  assert.deepEqual(kinds, ["health", "open-tickets", "jobs", "thread"]);
});

test("W3: the reader narrows a TicketView and a ThreadView to their snapshots", async () => {
  const ticket = {
    ticketId: "t1",
    displayId: "do-it-t1",
    stage: "working",
    startThread: "discord:c1",
    brief: "do it",
    assignments: 2,
    startedAt: 3,
    openingAt: 4,
    openingAfter: "11",
    latestReport: { state: "progress", text: "half", receivedAt: 5, extra: "dropped" },
    outcome: { text: "dropped" },
    executor: "dropped",
  };
  const thread = { threadKey: "discord:c1", tickets: ["t1"], lastMessageAt: 7, lastMessageOrder: "12", extra: "dropped" };
  const job = { id: "j1", command: "npm test", owner: { kind: "ticket", ticketId: "t1" }, state: { kind: "running" }, startedAtMs: 6 };
  const core = {
    read: async (query: { kind: string }) => (query.kind === "open-tickets" ? [ticket] : query.kind === "thread" ? thread : query.kind === "jobs" ? [job] : undefined),
  };
  const reader = watchdogReaderOf(core as never);
  const [snapshot] = await reader.openTickets();
  assert.deepEqual(snapshot, {
    ticketId: "t1",
    displayId: "do-it-t1",
    stage: "working",
    startThread: "discord:c1",
    brief: "do it",
    assignments: 2,
    startedAt: 3,
    openingAt: 4,
    openingAfter: "11",
    latestReport: { state: "progress", text: "half", receivedAt: 5 },
    runningJob: { id: "j1", startedAtMs: 6 },
  });
  assert.deepEqual(await reader.thread("discord:c1"), { tickets: ["t1"], lastMessageAt: 7, lastMessageOrder: "12" });
});

test("W4: the read-only context rejects every report and never lists or keeps cursors", async () => {
  const context = readOnlySourceContext();
  await assert.rejects(context.core.report(undefined as never), /no authority to report/);
  const source = SOURCE;
  assert.deepEqual(await context.cursors.list(source), []);
  await context.cursors.seed(source, threadKey("discord:c1"), "");
  assert.deepEqual(await context.cursors.list(source), []);
});

test("W5: a throw, a rejected start, and a rejected stop each reach onError while the other factories still run", async () => {
  const errors: unknown[] = [];
  const twoErrors = deferred();
  const threeErrors = deferred();
  const onError = (error: unknown) => {
    errors.push(error);
    if (errors.length === 2) twoErrors.resolve();
    if (errors.length === 3) threeErrors.resolve();
  };
  const goodStarted = deferred();
  const closed = deferred();
  const throwing: WatchdogFactory = () => {
    throw new Error("factory threw");
  };
  const startRejects: WatchdogFactory = () =>
    extension("start-rejects", async () => {
      throw new Error("start rejected");
    });
  const good: WatchdogFactory = () =>
    extension("good", async () => {
      goodStarted.resolve();
      return { stop: async () => {} };
    });
  const stopRejects: WatchdogFactory = () =>
    extension("stop-rejects", async () => ({
      stop: async () => {
        throw new Error("stop rejected");
      },
    }));

  const watchdogs = startWatchdogs({ core: undefined as never, closed: closed.promise, factories: [throwing, startRejects, good, stopRejects], onError });
  await withTimeout(twoErrors.promise, "the throw and the rejected start");
  await withTimeout(goodStarted.promise, "the later factory to start");
  closed.resolve();
  await withTimeout(threeErrors.promise, "the rejected stop");
  await assert.rejects(watchdogs.stop(), (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors, [errors[2]]);
    return true;
  });
  assert.deepEqual(
    errors.map((error) => (error instanceof Error ? error.message : String(error))),
    ["factory threw", "start rejected", "stop rejected"],
  );
});

test("W6: the core hands a Watchdog only the four scoped reads and a read-only context, and stops it at close", OPTIONS, async () => {
  const executor = createFakeExecutor();
  const seen = deferred<{ reader: WatchdogReader; report: () => Promise<unknown>; receive: (id: string) => Promise<unknown> }>();
  const stopped = deferred();
  let built = 0;
  const factory: WatchdogFactory = (reader) => {
    built++;
    return {
      kind: "watchdog",
      name: "w6",
      async start(receive, context) {
        seen.resolve({
          reader,
          report: () => context.core.report(undefined as never),
          receive: (id) => receive(consoleTrigger(id, "from the watchdog")),
        });
        return { stop: async () => stopped.resolve() };
      },
    };
  };
  await withPivot({ main: scripted(() => say("noted")), executor, watchdogs: [factory], onWatchdogError: (error) => assert.fail(String(error)) }, async () => {
    const { reader, report, receive } = await withTimeout(seen.promise, "the Watchdog to start");
    assert.equal(built, 1);
    assert.deepEqual(Object.keys(reader).sort(), ["health", "openTickets", "thread"]);
    assert.ok(Array.isArray(await reader.health()));
    assert.deepEqual(await reader.openTickets(), []);
    assert.equal(await reader.thread("console:nowhere"), undefined);
    assert.equal(await reader.thread("discord:nothing"), undefined);
    await assert.rejects(report(), /no authority to report/);
    await receive("w6-1");
  });
  await withTimeout(stopped.promise, "the Watchdog to stop at close");
});

test("W7: close() and closed settle only after a Watchdog stop that is still running has finished", OPTIONS, async () => {
  const began = deferred();
  const release = deferred();
  let stopDone = false;
  const factory: WatchdogFactory = () =>
    extension("slow-stop", async () => ({
      stop: async () => {
        began.resolve();
        await release.promise;
        stopDone = true;
      },
    }));
  const pivot = await startPivot({ main: scripted(() => say("noted")), executor: createFakeExecutor(), watchdogs: [factory], onWatchdogError: (error) => assert.fail(String(error)) });
  try {
    const closeSaw = pivot.running.close().then(() => stopDone);
    const closedSaw = pivot.running.closed.then(() => stopDone);
    await withTimeout(began.promise, "the Watchdog stop to begin");
    release.resolve();
    assert.equal(await withTimeout(closeSaw, "close()"), true, "close() resolved before the Watchdog stop finished");
    assert.equal(await withTimeout(closedSaw, "closed"), true, "closed settled before the Watchdog stop finished");
  } finally {
    await pivot.stop();
  }
});

test("W8: a session end that rejects still stops each Watchdog", async () => {
  const { promise: closed, reject } = Promise.withResolvers<never>();
  const started = deferred();
  const stopped = deferred();
  const factory: WatchdogFactory = () =>
    extension("w8", async () => {
      started.resolve();
      return { stop: async () => stopped.resolve() };
    });
  startWatchdogs({ core: undefined as never, closed, factories: [factory], onError: (error) => assert.fail(String(error)) });
  await withTimeout(started.promise, "the Watchdog to start");
  reject(new Error("a close step failed"));
  await withTimeout(stopped.promise, "the Watchdog to stop");
});

test("W9 (#107): stuck start and stop do not block peers, and late startup is stopped with receive disabled", OPTIONS, async (t) => {
  const closed = deferred();
  const lateStart = deferred<ExtensionHandle>();
  const lateStopped = deferred();
  const stuckStop = deferred();
  const peerStopped = deferred();
  const receiveFromLate = deferred<Receive>();
  const received: string[] = [];
  const errors: unknown[] = [];
  let lateStops = 0;
  const watchdogs = startWatchdogs({
    core: {
      read: async () => {
        throw new Error("unexpected read");
      },
      receive: async (trigger) => {
        received.push(trigger.triggerId);
        return { result: "duplicate", disposition: { kind: "filtered", reason: "unaddressed" } };
      },
    },
    closed: closed.promise,
    factories: [
      () => ({
        kind: "watchdog",
        name: "stuck-start",
        async start(receive) {
          receiveFromLate.resolve(receive);
          return lateStart.promise;
        },
      }),
      () => extension("stuck-stop", async () => ({ stop: () => stuckStop.promise })),
      () => extension("peer", async () => ({ stop: async () => peerStopped.resolve() })),
    ],
    onError: (error) => errors.push(error),
  });
  const receive = await receiveFromLate.promise;
  await receive(consoleTrigger("before-shutdown", "live"));
  const peerCleanup = withTimeout(peerStopped.promise, "the peer to stop before the watchdog deadline", 1_000);
  const shutdown = deferred<Promise<void>>();
  const shutdownDone = withTimeout(shutdown.promise, "the bounded watchdog shutdown", 2_000);
  void shutdownDone.catch(() => undefined);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lateHandle = {
    stop: async () => {
      lateStops++;
      lateStopped.resolve();
    },
  };
  try {
    closed.resolve();
    const stopping = watchdogs.stop();
    shutdown.resolve(stopping);
    const failed = assert.rejects(shutdownDone, (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.match(String(error.errors[0]), /stuck-start.*start.*timed out/i);
      assert.match(String(error.errors[1]), /stuck-stop.*stop.*timed out/i);
      return true;
    });
    // Attach now so the assertion cannot become unhandled if the peer check fails first.
    void failed.catch(() => undefined);
    await peerCleanup;
    // Let the successful peer clear its deadline before advancing the fake clock.
    await new Promise<void>((resolve) => setImmediate(resolve));
    t.mock.timers.tick(60_000);
    await failed;
    assert.equal(errors.length, 2);
    assert.equal(watchdogs.stop(), stopping);
    await assert.rejects(receive(consoleTrigger("after-shutdown", "stale")), /stopped/i);
    assert.deepEqual(received, ["before-shutdown"]);
    lateStart.resolve(lateHandle);
    await lateStopped.promise;
    assert.equal(lateStops, 1);
  } finally {
    lateStart.resolve(lateHandle);
    stuckStop.resolve();
  }
});
