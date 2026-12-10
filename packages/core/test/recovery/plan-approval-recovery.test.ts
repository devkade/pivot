// Pending plans and their decisions survive a restart on either side of each write.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger, waitForValue } from "@pivot/extension-api/testing";
import type { PlanInput } from "../../src/api.ts";
import { ticketIdOf } from "../../src/ids.ts";
import { call, parseTrigger, say, scripted, SOURCE, startPivot, withTimeout } from "../kit.ts";
import { crashAt, execThatReports, profileExecutor, shield, TEST_OPTIONS } from "../recovery-kit.ts";

const BRIEF = "please write hello.txt";
const PLAN: PlanInput = {
  goal: "hello.txt exists",
  deliverables: [{ path: "hello.txt", kind: "file" }],
  criteria: [{ id: "C1", statement: "hello.txt is there", kind: "artifact", check: { path: "hello.txt" } }],
  stop: "the file is written",
};

function mainThatWaitsForApproval() {
  return scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF, plan: PLAN as never });
    return say("ok");
  });
}

for (const point of ["plan.before-commit", "plan.after-commit", "planDecision.before-commit", "planDecision.after-commit"] as const) {
  test(`crash at ${point}: the plan and its first period recover together`, TEST_OPTIONS, async () => {
    const base = new MemoryStorage();
    const crash = crashAt(point, 1);
    const { extension } = profileExecutor({ submit: true });
    const main = mainThatWaitsForApproval();
    const exec = execThatReports();
    const first = await startPivot({ main, exec, executor: extension, messenger: createFakeMessenger(), storage: crash.wrap(base), testHooks: crash.hooks });
    const trigger = await first.messenger.emit({ text: BRIEF });
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    await waitForValue(async () => ((await first.core.read({ kind: "ticket", ticketId }))?.status === "approval" ? true : undefined), "the plan to wait for approval");
    const rewriting = point.startsWith("plan.");
    const changed = { ...PLAN, goal: "hello.txt contains the greeting" };
    if (rewriting) await first.core.planDecision({ ticketId, rev: 1, decision: "reject", reason: "clarify the greeting" });
    const operation = rewriting
      ? first.core.plan({ ticketId, plan: changed })
      : first.core.planDecision({ ticketId, rev: 1, decision: "approve" });
    const rejected = assert.rejects(operation, /injected/);
    await withTimeout(crash.hit, "the crash point", 15_000);
    await rejected;
    await first.stop();

    const pivot = await startPivot({ main, exec, executor: extension, messenger: createFakeMessenger(), storage: shield(base) });
    try {
      const beforeCommit = point.endsWith("before-commit");
      const restored = await pivot.core.read({ kind: "ticket", ticketId });
      assert.ok(restored?.plan);
      assert.equal(restored.plan.state, rewriting ? (beforeCommit ? "rejected" : "pending") : (beforeCommit ? "pending" : "approved"));
      assert.equal(restored.plan.rev, rewriting && !beforeCommit ? 2 : 1);
      assert.equal(restored.assignments, !rewriting && !beforeCommit ? 1 : 0);
      // Nested fields remain usable after the read and after executor reconciliation's transaction settles.
      assert.deepEqual(restored.plan.criteria[0]?.check, { path: "hello.txt" });
      if (beforeCommit) {
        if (rewriting) await pivot.core.plan({ ticketId, plan: changed });
        else await pivot.core.planDecision({ ticketId, rev: 1, decision: "approve" });
      }
      if (rewriting) await pivot.core.planDecision({ ticketId, rev: 2, decision: "approve" });
      const view = await waitForValue(async () => {
        const seen = await pivot.core.read({ kind: "ticket", ticketId });
        return seen?.plan?.state === "approved" && seen.assignments === 1 ? seen : undefined;
      }, "the approved plan and its one period");
      assert.equal(view.plan?.goal, rewriting ? changed.goal : PLAN.goal);
      assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.assignments, 1);
    } finally {
      await pivot.stop();
    }
  });
}

