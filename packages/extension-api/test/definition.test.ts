import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, obj, str } from "@earendil-works/pi-schema";
import { definePivotExtension, definePivotExtensionDefinition, threadKey, type MessengerExtension } from "../src/index.ts";
import { createFakeHostServices, createFakeMessenger } from "../src/testing/index.ts";

const settingsSchema = obj({ name: str() });

const watchdogDefinition = {
  kind: "watchdog",
  settingsSchema,
  create: () => () => definePivotExtension({ kind: "watchdog", name: "w", start: async () => {} }),
} as const;

test("definePivotExtensionDefinition returns the same object for each kind", () => {
  const messenger = { kind: "messenger", settingsSchema, create: () => createFakeMessenger() } as const;
  const executor = { kind: "executor", settingsSchema, create: () => ({ extension: definePivotExtension({ kind: "executor", name: "e", description: "A test executor.", start: async () => {}, deliver: async () => {}, stop: async () => {} }) }) } as const;
  assert.equal(definePivotExtensionDefinition(messenger), messenger);
  assert.equal(definePivotExtensionDefinition(executor), executor);
  assert.equal(definePivotExtensionDefinition(watchdogDefinition), watchdogDefinition);
});

test("definePivotExtensionDefinition rejects an unknown kind, a missing schema, a missing create and a check that is not a function", () => {
  const bad = (patch: object) => definePivotExtensionDefinition({ ...watchdogDefinition, ...patch } as never);
  assert.throws(() => bad({ kind: "storage" }), /kind/);
  assert.throws(() => bad({ settingsSchema: undefined }), /settingsSchema/);
  assert.throws(() => bad({ create: undefined }), /create/);
  assert.throws(() => bad({ check: "nope" }), /check/);
  assert.doesNotThrow(() => bad({ check: async () => [] }));
  assert.throws(() => definePivotExtensionDefinition(null as never), /object/);
});

test("a settings schema built with pi-schema compiles and validates the settings slice", () => {
  const validator = compile(watchdogDefinition.settingsSchema);
  assert.equal(validator.check({ name: "x" }), true);
  assert.equal(validator.check({ name: "x", extra: 1 }), false);
});

test("fake host services serve messengers by name and expose no config tree and no credential accessor", () => {
  const home = threadKey("fake:home");
  const messenger: Pick<MessengerExtension, "homeThread"> = { homeThread: () => home };
  const services = createFakeHostServices({ messengers: { chat: messenger } });
  assert.equal(services.messenger("chat").homeThread(), home);
  assert.throws(() => services.messenger("nope"), /nope/);
  assert.deepEqual(Object.keys(services).sort(), ["agentDir", "clock", "entryId", "instance", "messenger", "timeZone"]);
});
