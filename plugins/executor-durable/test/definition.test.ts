import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { createFakeHostServices, makeAssignment } from "@pivot/plugin-sdk/testing";
import { DEFAULT_MAX_TURNS, executorSettings, pivotPlugin } from "../src/index.ts";

const AGENT_DIR = "/agent-dir-for-test";

function built(settings: object) {
  const instance = pivotPlugin.create(settings as never, createFakeHostServices({ agentDir: AGENT_DIR }));
  assert.ok("plugin" in instance, "an Executor instance");
  return instance;
}

describe("executor plugin definition", () => {
  it("is an executor definition that needs no settings and rejects unknown or invalid ones", () => {
    assert.equal(pivotPlugin.kind, "executor");
    const validate = compile(executorSettings);
    assert.equal(validate.check({}), true);
    assert.equal(validate.check({ maxTurns: 5, extraEnv: ["A"] }), true);
    assert.equal(validate.check({ maxTurns: 0 }), false);
    assert.equal(validate.check({ unknown: 1 }), false);
  });

  it("keeps work and home under the host's agent directory", () => {
    const { plugin, durable } = built({});
    assert.equal(plugin.kind, "executor");
    assert.ok(durable, "it supplies the Durable extension its conversation selects");
    const profile = plugin.agentProfile?.(makeAssignment({ ticketId: "T1" }));
    assert.equal(profile?.workDir, join(AGENT_DIR, "work", "T1"));
    assert.equal(profile?.maxTurns, DEFAULT_MAX_TURNS);
  });

  it("takes the turn limit from settings", () => {
    const { plugin } = built({ maxTurns: 7 });
    assert.equal(plugin.agentProfile?.(makeAssignment())?.maxTurns, 7);
  });
});
