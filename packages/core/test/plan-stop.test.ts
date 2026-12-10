// PR #451: stopping before approval must end the Ticket without starting or aborting an Executor task.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import type { PlanInput } from "../src/api.ts";
import { CoreError } from "../src/errors.ts";
import { say, scripted, SOURCE, startPivot, type Started, withPivot, withTimeout } from "./kit.ts";
import { crashAt, shield } from "./recovery-kit.ts";

const OPTIONS = { timeout: 30_000 };
const PLAN: PlanInput = {
  goal: "Write the note",
  deliverables: [{ path: "note.txt", kind: "file" }],
  criteria: [{ id: "C1", statement: "The note exists", kind: "artifact", check: { path: "note.txt" } }],
  stop: "The note exists",
};
const idleMain = () => scripted(() => say(""));
const invalid = (error: unknown) => error instanceof CoreError && error.code === "invalid_input";
const stopped = (error: unknown) => error instanceof CoreError && error.code === "ticket_stopped";

async function assertCancelled(pivot: Started, ticketId: string, main: ReturnType<typeof idleMain>): Promise<void> {
  const view = await pivot.core.read({ kind: "ticket", ticketId });
  assert.ok(view);
  assert.equal(view.status, "stopped");
  assert.equal(view.stage, "stopped");
  assert.equal(view.assignments, 0);
  assert.equal(view.plan?.state, "cancelled");
  assert.deepEqual(await pivot.core.read({ kind: "plans" }), []);
  assert.deepEqual(await pivot.core.read({ kind: "open-tickets" }), []);
  const listed = await pivot.core.read({ kind: "tickets" });
  assert.equal(listed.items.find((item) => item.ticketId === ticketId)?.status, "stopped");
  assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "already_stopped", ticketId });
  await assert.rejects(pivot.core.planDecision({ ticketId, rev: 1, decision: "approve" }), invalid);
  await assert.rejects(pivot.core.planDecision({ ticketId, rev: 1, decision: "reject", reason: "reconsider" }), invalid);
  await assert.rejects(pivot.core.plan({ ticketId, plan: PLAN }), invalid);
  await assert.rejects(pivot.core.retry({ ticketId }), stopped);
  const follow = await pivot.messenger.emit({ text: `continue {thread:${view.startThread}}`, inThread: view.startThread });
  await pivot.probe.mainIdle();
  assert.ok(main.calls.some((last) => last.text.includes(`ticket ${view.displayId} (stopped)`)), "Main sees the cancelled Ticket as stopped");
  await assert.rejects(pivot.core.deliver({ ticketId, source: SOURCE, triggerId: follow.triggerId }), stopped);
}

for (const rejected of [false, true]) {
  test(`Stop cancels a ${rejected ? "rejected" : "pending"} plan without starting an Assignment`, OPTIONS, async () => {
    const executor = createFakeExecutor();
    const main = idleMain();
    await withPivot({ main, executor }, async (pivot) => {
      const trigger = await pivot.messenger.emit({ text: PLAN.goal });
      await pivot.probe.mainIdle();
      const { ticketId } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: PLAN.goal, plan: PLAN });
      if (rejected) await pivot.core.planDecision({ ticketId, rev: 1, decision: "reject", reason: "reconsider" });
      assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "stopped", ticketId });
      await assertCancelled(pivot, ticketId, main);
      assert.deepEqual(executor.started, []);
      assert.deepEqual(executor.stopCalls, [], "a pre-start cancellation has no Executor to stop");
    });
  });
}

for (const point of ["stop.before-commit", "stop.after-intent-commit"] as const) {
  test(`pre-start cancellation survives a restart at ${point}`, OPTIONS, async () => {
    const base = new MemoryStorage();
    const crash = crashAt(point);
    const executor = createFakeExecutor();
    const first = await startPivot({ main: idleMain(), executor, messenger: createFakeMessenger(), storage: crash.wrap(base), testHooks: crash.hooks });
    let ticketId: string;
    try {
      const trigger = await first.messenger.emit({ text: PLAN.goal });
      await first.probe.mainIdle();
      ({ ticketId } = await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: PLAN.goal, plan: PLAN }));
      const operation = assert.rejects(first.core.stop({ ticketId }), /injected/);
      await withTimeout(crash.hit, "the Stop crash point");
      await operation;
    } finally {
      await first.stop();
    }
    const main = idleMain();
    const pivot = await startPivot({ main, executor: executor.restart(), messenger: createFakeMessenger(), storage: shield(base) });
    try {
      const restored = await pivot.core.read({ kind: "ticket", ticketId });
      assert.equal(restored?.status, point === "stop.before-commit" ? "approval" : "stopped");
      if (point === "stop.before-commit") assert.deepEqual(await pivot.core.stop({ ticketId }), { result: "stopped", ticketId });
      await assertCancelled(pivot, ticketId, main);
      assert.deepEqual(executor.started, []);
      assert.deepEqual(executor.stopCalls, []);
    } finally {
      await pivot.stop();
    }
  });
}
