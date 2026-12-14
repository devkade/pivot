import assert from "node:assert/strict";
import { test } from "node:test";
import { commandError, linkState, timing } from "./link.ts";

test("a missing peer becomes suspect before authority expires even if a timer was delayed", () => {
  const suspect = timing.beat * timing.missed;
  assert.equal(linkState(suspect - 1, timing), "healthy");
  assert.equal(linkState(suspect, timing), "suspect");
  assert.equal(linkState(timing.lease - 1, timing), "suspect");
  assert.equal(linkState(timing.lease, timing), "expired");
  assert.equal(linkState(timing.lease * 10, timing), "expired");
});

test("only the assigned peer's bounded input and known protocol can reach the runtime", () => {
  const base = { version: 1, assignment: "one", kind: "start", key: "k", text: "hello" };
  assert.equal(commandError(base, "one"), undefined);
  assert.equal(commandError({ ...base, kind: "deliver" }, "one"), undefined);
  assert.equal(commandError(base, "two"), "incompatible");
  assert.equal(commandError({ ...base, version: 2 }, "one"), "incompatible");
  for (const patch of [{ key: "" }, { key: "a".repeat(257) }, { text: " /command" }, { kind: "shell" }, { env: {} }, { kind: "beat" }]) {
    assert.equal(commandError({ ...base, ...patch }, "one"), "invalid");
  }
});
