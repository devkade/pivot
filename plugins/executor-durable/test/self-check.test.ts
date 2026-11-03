import assert from "node:assert/strict";
import { test } from "node:test";
import { makeAssignment } from "@pivot/plugin-sdk/testing";
import type { Report } from "@pivot/plugin-sdk";
import { createDurableExecutor, EXTENSION_NAME, NUDGE_TEXT } from "../src/index.ts";
import { makeDurableAdapter } from "./adapter.ts";

function harness() {
  const adapter = makeDurableAdapter();
  const reports: Report[] = [];
  const base = adapter.contextFor({ async report(r) { reports.push(r); } });
  return { adapter, reports, base };
}

test("a session that never reports is nudged twice, then the plugin reports failed", async () => {
  const { adapter, reports, base } = harness();
  await adapter.plugin.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  const submissions = adapter.conversationFor("t1").submissions;
  assert.deepEqual(submissions.map((s) => s.submissionKey), ["assign:1", "nudge:1", "nudge:2"]);
  assert.equal(submissions[1]!.input, NUDGE_TEXT);
  assert.equal(reports.length, 1);
  assert.equal(reports[0]!.state, "failed");
  assert.equal(reports[0]!.ticketId, "t1");
});

test("a session that reports after one nudge is not failed", async () => {
  const { adapter, reports, base } = harness();
  adapter.driver.script("t1", []);
  adapter.driver.script("t1", [{ state: "ready", text: "done", evidence: "cat ok" }]);
  await adapter.plugin.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions.map((s) => s.submissionKey), ["assign:1", "nudge:1"]);
  assert.deepEqual(reports.map((r) => r.state), ["ready"]);
});

test("stop ends the nudge loop: no nudge and no failed report after it", async () => {
  const { adapter, reports, base } = harness();
  let release!: () => void;
  adapter.driver.script("t1", [], { gate: new Promise<void>((r) => (release = r)) });
  await adapter.plugin.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.plugin.stop("t1", base);
  release();
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions.map((s) => s.submissionKey), ["assign:1"]);
  assert.deepEqual(reports, []);
});

test("agentProfile names the extension, the Ticket's work directory and maxTurns; deliver keys by input hash", async () => {
  const executor = createDurableExecutor({ workRoot: "/w", agentHome: "/h", maxTurns: 7 });
  const profile = executor.agentProfile!(makeAssignment({ ticketId: "abc" }));
  assert.deepEqual(profile.extensions, [EXTENSION_NAME]);
  assert.equal(profile.workDir, "/w/abc");
  assert.equal(profile.maxTurns, 7);
  assert.match(profile.instructions, /report/);
  const { adapter, base } = harness();
  await adapter.plugin.deliver("t9", "more", base);
  await adapter.plugin.deliver("t9", "more", base);
  const keys = adapter.conversationFor("t9").submissions.map((s) => s.submissionKey);
  assert.equal(keys.length, 1);
  assert.match(keys[0]!, /^deliver:[0-9a-f]{16}$/);
});

test("start without a conversation handle rejects", async () => {
  const executor = createDurableExecutor({ workRoot: "/w", agentHome: "/h" });
  await assert.rejects(executor.start(makeAssignment(), { core: { async report() {} } }));
});
