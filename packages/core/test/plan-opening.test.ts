import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { threadKey } from "@pivot/extension-api";
import { createFakeExecutor, createFakeMessenger, waitForValue, type FakeMessenger } from "@pivot/extension-api/testing";
import type { PlanInput } from "../src/api.ts";
import { ctx, say, scripted, SOURCE, startPivot, withPivot, withTimeout, type Started } from "./kit.ts";
import { armedBy, fellArmed, shield } from "./recovery-kit.ts";

const OPTIONS = { timeout: 30_000 };
const PLAN: PlanInput = {
  goal: "Write the note",
  deliverables: [{ path: "note.txt", kind: "file" }],
  criteria: [{ id: "C1", statement: "The note exists", kind: "artifact", check: { path: "note.txt" } }],
  stop: "The note exists",
};

function plannedMessenger(messenger = createFakeMessenger()) {
  return Object.assign(messenger, {
    planThread: (trigger: Parameters<NonNullable<FakeMessenger["openThread"]>>[0]) => ({ threadKey: threadKey(`fake:thread:${trigger.triggerId}`), open: true }),
  });
}

function holdOpening(messenger: FakeMessenger) {
  const open = messenger.openThread!.bind(messenger);
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  messenger.openThread = async (trigger, title) => {
    if (title === PLAN.goal) {
      reached.resolve();
      await release.promise;
    }
    return open(trigger, title);
  };
  return { reached: reached.promise, release: () => release.resolve() };
}

async function createPlanned(pivot: Started) {
  const trigger = await pivot.messenger.emit({ text: PLAN.goal, addressed: false });
  return pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: PLAN.goal, plan: PLAN });
}

// Drive a second Ticket all the way into its Executor while the first opening is held. This observes actual scheduler
// progress without a sleep or treating the period's allocated Assignment counter as an Executor start.
async function startControl(pivot: Started, started: readonly { readonly ticketId: string }[]) {
  const trigger = await pivot.messenger.emit({ text: "control", addressed: false });
  const control = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "control" });
  await waitForValue(() => started.some((assignment) => assignment.ticketId === control.ticketId) || undefined, "the control Executor to start");
  return control;
}

test("approving a plan waits for its held thread opening and starts Executor exactly once after success", OPTIONS, async () => {
  const messenger = plannedMessenger();
  const gate = holdOpening(messenger);
  const executor = createFakeExecutor();
  let starts = 0;
  const start = executor.start.bind(executor);
  executor.start = async (...args) => { starts += 1; await start(...args); };
  await withPivot({ main: scripted(() => say("ok")), messenger, executor }, async (pivot) => {
    try {
      const { ticketId } = await createPlanned(pivot);
      await withTimeout(gate.reached, "the planned thread opening to reach its gate");
      await pivot.core.planDecision({ ticketId, rev: 1, decision: "approve" });
      const control = await startControl(pivot, executor.started);
      assert.deepEqual(executor.started.map((assignment) => assignment.ticketId), [control.ticketId]);
      assert.equal(starts, 1, "the approved Ticket has not called Executor.start while its opening is held");
      assert.equal(messenger.openedThreads.some((thread) => thread.title === PLAN.goal), false);

      gate.release();
      await waitForValue(() => executor.started.find((assignment) => assignment.ticketId === ticketId), "the approved Executor to start after opening");
      await pivot.core.planDecision({ ticketId, rev: 1, decision: "approve" });
      await pivot.probe.mainIdle();
      assert.equal(starts, 2, "one control start and exactly one approved Ticket start, including repeated approval");
      assert.equal(executor.started.filter((assignment) => assignment.ticketId === ticketId).length, 1);
      assert.equal(messenger.openedThreads.filter((thread) => thread.title === PLAN.goal).length, 1);
    } finally {
      gate.release();
    }
  });
});

test("a replaced plan approved after its thread opening fails faults without starting Executor", OPTIONS, async () => {
  const messenger = plannedMessenger();
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<string>();
  messenger.openThread = async () => {
    reached.resolve();
    await release.promise;
    throw new Error("thread opening denied");
  };
  const executor = createFakeExecutor();
  let starts = 0;
  executor.start = async () => { starts += 1; };
  await withPivot({
    main: scripted(() => say("ok")), messenger, executor,
    onEvent: (event) => { if (event.kind === "ticket-finished") finished.resolve(event.outcome); },
  }, async (pivot) => {
    try {
      const { ticketId } = await createPlanned(pivot);
      await withTimeout(reached.promise, "the failing opening to reach its gate");
      await pivot.core.planDecision({ ticketId, rev: 1, decision: "reject", reason: "Clarify the note" });
      assert.deepEqual(await pivot.core.plan({ ticketId, plan: { ...PLAN, goal: "Write the clarified note" } }), { rev: 2, state: "pending" });
      release.resolve();
      await waitForValue(() => messenger.sent.find((message) => message.text.includes("thread opening denied")), "the opening to fail before approval");
      assert.equal(starts, 0);
      await pivot.core.planDecision({ ticketId, rev: 2, decision: "approve" });
      assert.equal(await withTimeout(finished.promise, "the approved Ticket to fail after its opening"), "failed");
      assert.equal(starts, 0, "a failed thread opening never calls Executor.start, including after plan replacement");
      assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.status, "faulted");
    } finally {
      release.resolve();
    }
  });
});

test("a plan waiting across a crash retains its opening gate through approval and recovery", OPTIONS, async () => {
  const directory = mkdtempSync(join(tmpdir(), "pivot-plan-opening-"));
  const storage = await openNodeSqliteStorage(join(directory, "pivot.sqlite"));
  const messenger = plannedMessenger();
  const release = Promise.withResolvers<void>();
  const armed = Promise.withResolvers<void>();
  const crash = armedBy(storage);
  messenger.openThread = async () => {
    await release.promise;
    crash.arm();
    armed.resolve();
    throw new Error("crash before thread opening");
  };
  const executor = createFakeExecutor();
  const first = await startPivot({ main: scripted(() => say("ok")), messenger, executor, storage: crash.storage });
  try {
    const { ticketId } = await createPlanned(first);
    assert.equal((await first.core.read({ kind: "ticket", ticketId }))?.plan?.state, "pending");
    release.resolve();
    await fellArmed(first, armed.promise);
    assert.equal(executor.started.length, 0);

    const reopenedMessenger = plannedMessenger(messenger.restart());
    const gate = holdOpening(reopenedMessenger);
    const reopenedExecutor = executor.restart();
    let starts = 0;
    const start = reopenedExecutor.start.bind(reopenedExecutor);
    reopenedExecutor.start = async (...args) => { starts += 1; await start(...args); };
    await withPivot({ main: scripted(() => say("ok")), messenger: reopenedMessenger, executor: reopenedExecutor, storage: shield(storage) }, async (pivot) => {
      try {
        await withTimeout(gate.reached, "the recovered thread opening to reach its gate");
        assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.plan?.state, "pending");
        await pivot.core.planDecision({ ticketId, rev: 1, decision: "approve" });
        const control = await startControl(pivot, reopenedExecutor.started);
        assert.deepEqual(reopenedExecutor.started.map((assignment) => assignment.ticketId), [control.ticketId]);
        assert.equal(starts, 1, "recovery and approval still wait for the original opening task");
        gate.release();
        await waitForValue(() => reopenedExecutor.started.find((assignment) => assignment.ticketId === ticketId), "the recovered approved Executor to start");
        assert.equal(starts, 2);
        assert.equal(reopenedMessenger.openedThreads.filter((thread) => thread.title === PLAN.goal).length, 1);
      } finally {
        gate.release();
      }
    });
  } finally {
    release.resolve();
    await first.stop();
    await storage.close(ctx);
    rmSync(directory, { recursive: true, force: true });
  }
});
