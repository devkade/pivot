import { test } from "node:test";
import assert from "node:assert/strict";
import {
  contributePivotExtension,
  definePivotExtension,
  threadKey,
  type ExecutorExtension,
  type SurfaceExtension,
  type WatchdogExtension,
} from "../src/index.ts";

const messenger: SurfaceExtension = {
  kind: "surface",
  name: "fake-messenger",
  triggerApi: { start: async () => {} },
  channelApi: { send: async () => "sent", homeThread: () => threadKey("fake:home"), textLimit: { max: 2000, unit: "code-units" } },
  health: () => [],
};

const executor: ExecutorExtension = {
  kind: "executor",
  name: "fake-executor",
  description: "A test executor.",
  start: async () => {},
  deliver: async () => {},
  stop: async () => {},
};

const watchdog: WatchdogExtension = {
  kind: "watchdog",
  name: "fake-watchdog",
  start: async () => {},
};

test("definePivotExtension accepts each kind and returns the same object", () => {
  assert.equal(definePivotExtension(messenger), messenger);
  assert.equal(definePivotExtension(executor), executor);
  assert.equal(definePivotExtension(watchdog), watchdog);
});

test("definePivotExtension rejects an empty or blank name", () => {
  assert.throws(() => definePivotExtension({ ...executor, name: "" }), /name/);
  assert.throws(() => definePivotExtension({ ...executor, name: "   " }), /name/);
});

test("definePivotExtension rejects an unknown kind", () => {
  const unknown = { ...executor, kind: "storage" } as unknown as ExecutorExtension;
  assert.throws(() => definePivotExtension(unknown), /kind/);
});

test("definePivotExtension rejects a non-object", () => {
  assert.throws(() => definePivotExtension(null as unknown as ExecutorExtension), /object/);
});

test("contributePivotExtension keys the extension by name", () => {
  assert.deepEqual(contributePivotExtension(watchdog, "fake-watchdog"), { "fake-watchdog": watchdog });
});

test("threadKey rejects an empty value", () => {
  assert.throws(() => threadKey(""), /ThreadKey/);
  assert.equal(threadKey("discord:123"), "discord:123");
});
