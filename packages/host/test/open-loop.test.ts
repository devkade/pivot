import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { RunningPivot } from "@pivot/core";
import { PersonError } from "@pivot/extension-api";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { startPivotHost } from "../src/assemble.ts";
import { describeFailure, runPivot } from "../src/open-loop.ts";
import { deferred, fauxModels, say, scripted, withTimeout } from "./kit.ts";

const dir = await mkdtemp(join(tmpdir(), "pivot-reopen-"));
after(() => rm(dir, { recursive: true, force: true }));

function fakeRunning(end: Awaited<RunningPivot["closed"]>): RunningPivot {
  return { core: undefined as never, closed: Promise.resolve(end), close: async () => {}, restartSources: async () => {} };
}

test("closed ends the loop; failed reopens with a bounded, doubling backoff", async () => {
  const ends: Awaited<RunningPivot["closed"]>[] = [
    { kind: "failed", error: new Error("io") },
    { kind: "failed", error: new Error("io") },
    { kind: "failed", error: new Error("io") },
    { kind: "closed" },
  ];
  const delays: number[] = [];
  let opens = 0;
  await runPivot(async () => fakeRunning(ends[opens++]!), {
    backoff: { initialMs: 100, maxMs: 250, maxAttempts: 10 },
    sleep: async (ms) => void delays.push(ms),
  });
  assert.equal(opens, 4);
  assert.deepEqual(delays, [100, 200, 250]);
});

test("the loop gives up after maxAttempts consecutive failures, including a throwing open", async () => {
  let opens = 0;
  await assert.rejects(
    runPivot(
      async () => {
        opens++;
        throw new Error("cannot open");
      },
      { backoff: { maxAttempts: 3 }, sleep: async () => {} },
    ),
    /failed 3 times/,
  );
  assert.equal(opens, 3);
});


test("a session open for healthyAfterMs resets the failure count", async () => {
  let clock = 0;
  const ends: Awaited<RunningPivot["closed"]>[] = [
    { kind: "failed", error: new Error("io") },
    { kind: "failed", error: new Error("io") },
    { kind: "failed", error: new Error("io") },
    { kind: "closed" },
  ];
  const delays: number[] = [];
  let opens = 0;
  await runPivot(async () => fakeRunning(ends[opens++]!), {
    backoff: { initialMs: 100, maxMs: 1000, maxAttempts: 3 },
    healthyAfterMs: 60_000,
    now: () => clock,
    sleep: async (ms) => void delays.push(ms),
    // The second session runs for a full healthy period before it fails, so its failure is the first of a new run.
    onOpen: (_running, attempt) => {
      if (attempt === 2) clock += 60_000;
    },
  });
  assert.equal(opens, 4);
  assert.deepEqual(delays, [100, 100, 200]);
});

// The S0 E3 proxy: commits fail (and are dropped) while the predicate matches; stored commits are reported.
function failing(inner: Storage, shouldFail: (batches: unknown) => boolean, stored: (batches: unknown) => void): Storage {
  return new Proxy(inner, {
    get(target, key) {
      if (key === "commit") {
        return async (...args: Parameters<Storage["commit"]>) => {
          if (shouldFail(args[0])) throw Object.assign(new Error("disk I/O error (injected)"), { code: "SQLITE_IOERR" });
          const result = await target.commit(...args);
          stored(args[0]);
          return result;
        };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

test("a failed session reopens the same SQLite file; replays and resubmits relay nothing twice", { timeout: 60_000 }, async () => {
  const path = join(dir, "pivot.sqlite");
  const main = scripted(() => say("noted"));
  const messenger = createFakeMessenger();
  const executor = createFakeExecutor();
  let armed = false;
  const failed = deferred<unknown>();
  const reopened = deferred<RunningPivot>();
  const firstAnswered = deferred();
  const host = await startPivotHost({
    ...fauxModels(main),
    // This test counts Main's requests one per Trigger; its Main answers in text, which the reply nudge would ask about.
    replyNudge: false,
    openStorage: async () => {
      const storage = await openNodeSqliteStorage(path);
      return failing(
        storage,
        (batches) => armed && JSON.stringify(batches).includes("second message"),
        (batches) => {
          if (JSON.stringify(batches).includes("noted")) firstAnswered.resolve();
        },
      );
    },
    extensions: [
      { name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) },
      { name: "@pivot/test-executor", facet: definePivotExtensionFacet(executor, { entryId: executor.name }) },
    ],
    executors: { test: { extension: executor.name } },
    defaultExecutor: "test",
    messengers: [messenger.name],
    loop: {
      sleep: async () => {},
      onFailure: (error) => failed.resolve(error),
      onOpen: (running, attempt) => {
        if (attempt === 2) reopened.resolve(running);
      },
    },
  });
  try {
    const first = await messenger.emit({ text: "first message" });
    // The first Main answer is durable before storage starts failing, so recovery has no turn of it to re-run.
    await withTimeout(firstAnswered.promise, "the first answer to be stored");

    armed = true;
    await messenger.emit({ text: "second message" });
    assert.equal(messenger.receiveFailures.length, 1, "the failed commit rejected receive");
    await withTimeout(failed.promise, "the session to end failed");
    armed = false;
    const running = await withTimeout(reopened.promise, "the reopen");
    assert.equal(host.current(), running);

    // Catch-up after reconnect: the unacknowledged Trigger again, and the already-stored one replayed.
    await messenger.redeliverUnacknowledged();
    await messenger.replay([first]);
    assert.equal((await running.core.receive(first)).result, "duplicate");
    await messenger.emit({ text: "third message" });
    await main.whenCalls(3);

    const relays = (text: string) => main.calls.filter((c) => c.text.includes(text)).length;
    assert.equal(relays("first message"), 1, "the stored Trigger is relayed once");
    assert.equal(relays("second message"), 1, "the dropped Trigger is relayed once, after reopen");
    assert.equal(relays("third message"), 1);
    assert.equal(main.calls.length, 3, "no duplicate relay");
    assert.deepEqual(messenger.unacknowledged, []);
  } finally {
    await host.close();
  }
  await host.done;
});

test("describeFailure logs an PersonError's message and any other error by name only", () => {
  assert.equal(describeFailure(new PersonError("register the bot")), "register the bot");
  assert.equal(describeFailure(new TypeError("secret-bearing text")), "TypeError");
  assert.equal(describeFailure("a string"), "error");
});
