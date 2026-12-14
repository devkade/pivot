import assert from "node:assert/strict";
import { test } from "node:test";
import { makeAssignment } from "@pivot/extension-api/testing";
import type { Report } from "@pivot/extension-api";
import { NUDGE_TEXT } from "../src/builtin-self-check.ts";
import { makeBuiltinAdapter } from "./builtin-adapter.ts";

function harness() {
  const adapter = makeBuiltinAdapter();
  const reports: Report[] = [];
  const base = adapter.contextFor({ async report(r) { reports.push(r); }, async progress() { return "relayed" as const; } });
  return { adapter, reports, base };
}

const ready = { state: "ready", text: "done", evidence: "ok" } as const;

test("deliver submits under deliver:<key> with whenBusy steer", async () => {
  const { adapter, base } = harness();
  adapter.driver.script("t1", [ready]);
  await adapter.extension.deliver("t1", "also check the tests", base, { key: "trigger:abc" });
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions, [
    { input: "also check the tests", submissionKey: "deliver:trigger:abc", whenBusy: "steer" },
  ]);
});

test("deliver queues when the core marks the handoff followUp, and still joins by default", async () => {
  const { adapter, base } = harness();
  adapter.driver.script("t1", [ready]);
  await adapter.extension.deliver("t1", "wait your turn", base, { key: "trigger:queued", whenBusy: "followUp" });
  await adapter.driver.settle();
  const submissions = adapter.conversationFor("t1").submissions;
  assert.equal(submissions[0]?.whenBusy, "followUp", "the person's `input.mode` reaches the conversation's submit");
});

test("deliver preserves image parts and never adds a text part to them", async () => {
  const { adapter, base } = harness();
  adapter.driver.script("t1", [{ state: "idle", text: "noted" }]);
  const input = [{ type: "text" as const, text: "look" }, { type: "image" as const, data: "AA==", mimeType: "image/png" }];
  await adapter.extension.deliver("t1", input, { ...base, reportLanguage: "ko" }, { key: "picture" });
  await adapter.driver.settle();
  const content = adapter.conversationFor("t1").submissions[0]?.input;
  assert.ok(Array.isArray(content));
  assert.deepEqual(content, input, "the language is a line of the instructions, not a part of every message");
  assert.equal(input.length, 2, "the caller's parts were not mutated");
});

test("identical text under different keys runs twice; the same key twice runs once", async () => {
  const { adapter, reports, base } = harness();
  // `idle` rather than `progress`: a run that only sent progress has not reported, so the loop would nudge it, and this
  // test is about the keys of the deliveries alone.
  adapter.driver.script("t1", [{ state: "idle", text: "one" }]);
  adapter.driver.script("t1", [{ state: "idle", text: "two" }]);
  adapter.driver.script("t1", [{ state: "idle", text: "three" }]);
  await adapter.extension.deliver("t1", "same", base, { key: "k1" });
  await adapter.extension.deliver("t1", "same", base, { key: "k2" });
  await adapter.extension.deliver("t1", "same", base, { key: "k2" });
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions.map((s) => s.submissionKey), ["deliver:k1", "deliver:k2"]);
  assert.deepEqual(reports.map((r) => r.text), ["one", "two"]);
});

test("start for number 2 on the same conversation is a new Assignment keyed assign:2", async () => {
  const { adapter, reports, base } = harness();
  adapter.driver.script("t1", [{ state: "ready", text: "first" }]);
  adapter.driver.script("t1", [{ state: "ready", text: "resumed" }]);
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  await adapter.extension.start(makeAssignment({ ticketId: "t1", number: 2, reason: "resume", brief: "go on" }), base);
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions.map((s) => s.submissionKey), ["assign:1", "assign:2"]);
  assert.deepEqual(reports.map((r) => r.text), ["first", "resumed"]);
});

test("a delivered run that ends unreported is nudged with keys scoped to the delivery", async () => {
  const { adapter, reports, base } = harness();
  adapter.driver.script("t1", []);
  adapter.driver.script("t1", [ready]);
  await adapter.extension.deliver("t1", "more", base, { key: "k7" });
  await adapter.driver.settle();
  const submissions = adapter.conversationFor("t1").submissions;
  assert.deepEqual(submissions.map((s) => s.submissionKey), ["deliver:k7", "nudge:k7:1"]);
  assert.equal(submissions[1]!.input, NUDGE_TEXT);
  assert.deepEqual(reports.map((r) => r.state), ["ready"]);
});

test("an Assignment's nudges are scoped by its number", async () => {
  const { adapter, base } = harness();
  adapter.driver.script("t1", []);
  adapter.driver.script("t1", [ready]);
  await adapter.extension.start(makeAssignment({ ticketId: "t1", number: 3, reason: "resume" }), base);
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions.map((s) => s.submissionKey), ["assign:3", "nudge:3:1"]);
});
