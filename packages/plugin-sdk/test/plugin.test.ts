import { test } from "node:test";
import assert from "node:assert/strict";
import {
  contributePivotPlugin,
  definePivotPlugin,
  threadKey,
  type ExecutorPlugin,
  type MessengerPlugin,
  type WatchdogPlugin,
} from "../src/index.ts";

const messenger: MessengerPlugin = {
  kind: "messenger",
  name: "fake-messenger",
  start: async () => {},
  send: async () => "sent",
  threadContext: async () => [],
  homeThread: () => threadKey("fake:home"),
  health: () => [],
};

const executor: ExecutorPlugin = {
  kind: "executor",
  name: "fake-executor",
  description: "A test executor.",
  start: async () => {},
  deliver: async () => {},
  stop: async () => {},
};

const watchdog: WatchdogPlugin = {
  kind: "watchdog",
  name: "fake-watchdog",
  start: async () => {},
};

test("definePivotPlugin accepts each kind and returns the same object", () => {
  assert.equal(definePivotPlugin(messenger), messenger);
  assert.equal(definePivotPlugin(executor), executor);
  assert.equal(definePivotPlugin(watchdog), watchdog);
});

test("definePivotPlugin rejects an empty or blank name", () => {
  assert.throws(() => definePivotPlugin({ ...executor, name: "" }), /name/);
  assert.throws(() => definePivotPlugin({ ...executor, name: "   " }), /name/);
});

test("definePivotPlugin rejects an unknown kind", () => {
  const unknown = { ...executor, kind: "storage" } as unknown as ExecutorPlugin;
  assert.throws(() => definePivotPlugin(unknown), /kind/);
});

test("definePivotPlugin rejects a non-object", () => {
  assert.throws(() => definePivotPlugin(null as unknown as ExecutorPlugin), /object/);
});

test("contributePivotPlugin keys the plugin by name", () => {
  assert.deepEqual(contributePivotPlugin(watchdog), { "fake-watchdog": watchdog });
});

test("threadKey rejects an empty value", () => {
  assert.throws(() => threadKey(""), /ThreadKey/);
  assert.equal(threadKey("discord:123"), "discord:123");
});
