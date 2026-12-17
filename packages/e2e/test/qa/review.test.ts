import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { call, say, scripted, SOURCE, withPivot, withTimeout, workDirEnv } from "@pivot/core/testing";
import { review } from "./review.ts";

const spec = { ticket: "T1", revision: 1, intent: "Keep pending orders visible", criteria: [{ id: "orders", expected: "Show two pending rows", surface: "page" }] };
const run = { id: "run1", target: "build1", profile: "dev" } as const;
const sample = { id: "read", criterion: "orders", surface: "page", phase: "result", status: "observed", elapsedMs: 15, sample: "pending orders A and B" } as const;
const finding = { criterion: "orders", verdict: "pass", evidence: ["read"] } as const;

test("a reviewer can follow a single cause without copying the sample into the index", () => {
  const qa = review(spec, run);
  qa.record({ ...sample, id: "action", surface: "input", phase: "input" });
  qa.record({ ...sample, parent: "action" });
  assert.deepEqual(qa.explain("read").map(e => e.id), ["action", "read"]);
  assert.equal(qa.open("read").sample, sample.sample);
  assert.ok(!JSON.stringify(qa.context()).includes(sample.sample));
  assert.throws(() => qa.record(sample), /duplicate/);
  assert.throws(() => qa.record({ ...sample, id: "new", parent: "other" }), /parent/);
  assert.throws(() => qa.judge({ scope: "stale", findings: [finding] }), /stale/);
  assert.throws(() => qa.judge({ scope: qa.context().scope, findings: [] }), /missing/);
});

test("missing observations, private samples and a different surface cannot substantiate a verdict", () => {
  for (const event of [sample, { ...sample, status: "missing" }, { ...sample, surface: "source", count: 2 }] as const) {
    const qa = review(spec, { ...run, profile: "prod" });
    qa.record(event);
    assert.ok(!JSON.stringify(qa.open("read")).includes(sample.sample));
    assert.equal(qa.judge({ scope: qa.context().scope, findings: [finding] }).verdict, "unknown");
  }
  const qa = review({ ...spec, criteria: [{ ...spec.criteria[0]!, expectedCount: 2 }] }, { ...run, profile: "prod" });
  qa.record({ ...sample, count: 0 });
  const result = qa.judge({ scope: qa.context().scope, findings: [finding] });
  assert.equal(result.verdict, "fail");
  assert.equal(result.observations[0]?.output, "read observed count=0");
  assert.equal(result.results[0]?.divergence, "read");
  qa.record({ ...sample, id: "later", count: 2, parent: "read" });
  const later = qa.judge({ scope: qa.context().scope, findings: [{ ...finding, evidence: ["later"] }] });
  assert.equal(later.verdict, "fail");
  assert.deepEqual(later.results[0]?.evidence, ["later", "read"]);
});

test("a count alone cannot prove text, and an earlier phase cannot prove delivery", () => {
  const qa = review({ ...spec, criteria: [{ ...spec.criteria[0]!, phase: "delivery" }] }, run);
  qa.record(sample);
  qa.record({ ...sample, sample: "", id: "delivery", phase: "delivery", count: 2, parent: "read" });
  const { verdict } = qa.judge({ scope: qa.context().scope, findings: [{ ...finding, evidence: ["delivery", "read"] }] });
  assert.equal(verdict, "unknown");
});

test("an isolated Ticket relays the review observation through a section Report", { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "qa-"));
  const main = scripted(last => {
    const match = /reportRef=(\S+) threadKey=(\S+)/.exec(last.text);
    return match && last.role !== "toolResult" ? call("reply", { reportRef: match[1]!, threadKey: match[2]! }) : say("");
  });
  const exec = scripted((_, i) => {
    if (i) return say("");
    const qa = review(spec, run);
    qa.record(sample);
    const { observations } = qa.judge({ scope: qa.context().scope, findings: [finding] });
    return call("report", {
      state: "ready",
      text: "The pending view shows both orders.",
      body: [
        {
          title: "확인한 관찰",
          summary: "이 계약 검사는 주어진 검토 관찰만 읽으며 판정을 보여 줄 시각 자료가 없습니다.",
          visuals: [{ kind: "markdown", text: "This contract check reads supplied review observations; no truthful visual artifact exists for a verdict.", visualEvidence: "unavailable" }],
        },
        {
          title: "관찰 원문",
          summary: observations.map(o => o.claim).join(" "),
          visuals: [{ kind: "markdown", text: observations.map(o => `${o.source}: ${o.output}`).join("\n\n") }],
        },
        { title: "남은 것", summary: "Only the sample list was inspected; retain the current selection." },
      ],
    });
  });
  try {
    await withPivot({ main, exec, env: workDirEnv, builtin: { agentHome: join(dir, "home"), workRoot: join(dir, "work"), reportContract: "sections/1" } }, async ({ core, messenger, probe }) => {
      const trigger = await messenger.emit({ text: spec.intent, addressed: false });
      await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: spec.intent });
      await withTimeout(main.whenCalls(2), "report delivery");
      await probe.mainIdle();
      assert.equal(messenger.sent.length, 1);
      assert.ok(messenger.sent[0]?.text.includes(sample.sample));
      assert.ok(main.calls[0]?.text.includes(sample.sample));
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
