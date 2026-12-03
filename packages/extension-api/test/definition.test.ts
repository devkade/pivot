import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, obj, str } from "@earendil-works/pi-schema";
import { definePivotExtension, definePivotExtensionDefinition, threadKey, type ChannelAPI } from "../src/index.ts";
import { createFakeHostServices, createFakeMessenger } from "../src/testing/index.ts";

const settingsSchema = obj({ name: str() });

const watchdogDefinition = {
  settingsSchema,
  create: () => ({ watchdog: () => definePivotExtension({ kind: "watchdog", name: "w", start: async () => {} }) }),
} as const;

test("definePivotExtensionDefinition returns the same object whatever attach points create() returns", () => {
  const messenger = { settingsSchema, create: () => ({ trigger: createFakeMessenger(), channel: createFakeMessenger() }) } as const;
  const executor = {
    settingsSchema,
    create: () => ({ executor: definePivotExtension({ kind: "executor", name: "e", description: "A test executor.", maxSessions: 4, start: async () => {}, deliver: async () => {}, stop: async () => {} }) }),
  } as const;
  assert.equal(definePivotExtensionDefinition(messenger), messenger);
  assert.equal(definePivotExtensionDefinition(executor), executor);
  assert.equal(definePivotExtensionDefinition(watchdogDefinition), watchdogDefinition);
});

test("definePivotExtensionDefinition rejects a missing schema, a missing create and a check that is not a function", () => {
  const bad = (patch: object) => definePivotExtensionDefinition({ ...watchdogDefinition, ...patch } as never);
  assert.throws(() => bad({ settingsSchema: undefined }), /settingsSchema/);
  assert.throws(() => bad({ create: undefined }), /create/);
  assert.throws(() => bad({ check: "nope" }), /check/);
  assert.doesNotThrow(() => bad({ check: async () => [] }));
  assert.throws(() => definePivotExtensionDefinition(null as never), /object/);
});

test("definePivotExtensionDefinition takes an optional deprecation sentence and rejects one that is empty or not text", () => {
  const bad = (patch: object) => definePivotExtensionDefinition({ ...watchdogDefinition, ...patch } as never);
  assert.equal(bad({ deprecated: "use the console instead." }).deprecated, "use the console instead.");
  assert.throws(() => bad({ deprecated: "" }), /deprecated/);
  assert.throws(() => bad({ deprecated: true }), /deprecated/);
  assert.equal(definePivotExtensionDefinition(watchdogDefinition).deprecated, undefined, "absent unless the package sets it");
});

test("a settings schema built with pi-schema compiles and validates the settings slice", () => {
  const validator = compile(watchdogDefinition.settingsSchema);
  assert.equal(validator.check({ name: "x" }), true);
  assert.equal(validator.check({ name: "x", extra: 1 }), false);
});

test("fake host services serve messengers by name and expose no config tree and no credential accessor", () => {
  const home = threadKey("fake:home");
  const messenger: Pick<ChannelAPI, "homeThread"> = { homeThread: () => home };
  const services = createFakeHostServices({ messengers: { chat: messenger } });
  assert.equal(services.messenger("chat").homeThread(), home);
  assert.throws(() => services.messenger("nope"), /nope/);
  assert.deepEqual(Object.keys(services).sort(), ["agentDir", "agentHome", "clock", "entryId", "instance", "messenger", "skillsDir", "timeZone"]);
});
