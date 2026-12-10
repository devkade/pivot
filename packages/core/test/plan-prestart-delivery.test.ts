import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor, waitForValue } from "@pivot/extension-api/testing";
import type { PlanInput } from "../src/api.ts";
import { CoreError } from "../src/errors.ts";
import { triggerKeyOf } from "../src/ids.ts";
import { CONSOLE_SOURCE, consoleTrigger, say, scripted, SOURCE, withPivot } from "./kit.ts";

const PLAN: PlanInput = {
  goal: "Write the note",
  deliverables: [{ path: "note.txt", kind: "file" }],
  criteria: [{ id: "C1", statement: "The note exists", kind: "artifact", check: { path: "note.txt" } }],
  stop: "The note exists",
};
const TEXT = "Include the follow-up in the note";
const notStarted = (error: unknown) => error instanceof CoreError && error.code === "invalid_input";

for (const rejected of [false, true]) {
  for (const boundary of ["deliver", "receive"] as const) {
    test(`${boundary} refuses a ${rejected ? "rejected" : "pending"} plan without recording a follow-up; approval permits the same request once`, { timeout: 30_000 }, async () => {
      const executor = createFakeExecutor();
      await withPivot({ main: scripted(() => say("")), executor }, async (pivot) => {
        const origin = await pivot.messenger.emit({ text: PLAN.goal });
        await pivot.probe.mainIdle();
        const { ticketId, startThread } = await pivot.core.createTicket({ source: SOURCE, triggerId: origin.triggerId, brief: PLAN.goal, plan: PLAN });
        if (rejected) await pivot.core.planDecision({ ticketId, rev: 1, decision: "reject", reason: "Reconsider the plan" });

        const trigger = boundary === "deliver"
          ? await pivot.messenger.emit({ text: `${TEXT} {thread:${startThread}}`, inThread: startThread })
          : consoleTrigger("prestart-follow-up", TEXT);
        await pivot.probe.mainIdle();
        const source = boundary === "deliver" ? SOURCE : CONSOLE_SOURCE;
        const request = { ticketId, source, triggerId: trigger.triggerId, ...(boundary === "deliver" ? { attachThread: true } : {}) };
        const followUp = () => boundary === "deliver"
          ? pivot.core.deliver(request)
          : pivot.core.receive(trigger, { deliverTo: ticketId });
        const before = {
          ticket: await pivot.core.read({ kind: "ticket", ticketId }),
          thread: await pivot.core.read({ kind: "thread", threadKey: trigger.threadKeys[0]! }),
          startThread: await pivot.core.read({ kind: "thread", threadKey: startThread }),
          disposition: await pivot.core.read({ kind: "disposition", source, triggerId: trigger.triggerId }),
          entries: await pivot.core.entries({ conversation: "main", limit: 200 }),
        };
        assert.equal(before.ticket?.assignments, 0);
        assert.equal(before.ticket?.plan?.state, rejected ? "rejected" : "pending");
        if (boundary === "receive") assert.equal(before.disposition, undefined);

        await assert.rejects(followUp(), notStarted);
        assert.deepEqual(await pivot.core.read({ kind: "ticket", ticketId }), before.ticket, "refusal leaves the unstarted Ticket unchanged");
        assert.deepEqual(await pivot.core.read({ kind: "thread", threadKey: trigger.threadKeys[0]! }), before.thread, "no follow-up thread or attachment was recorded");
        assert.deepEqual(await pivot.core.read({ kind: "thread", threadKey: startThread }), before.startThread);
        assert.deepEqual(await pivot.core.read({ kind: "disposition", source, triggerId: trigger.triggerId }), before.disposition, "no delivery or handover was recorded");
        assert.deepEqual(await pivot.core.entries({ conversation: "main", limit: 200 }), before.entries, "no handover notice reached Main");
        assert.equal(executor.started.length, 0);
        assert.equal(executor.delivered.length, 0);

        const rev = rejected ? (await pivot.core.plan({ ticketId, plan: PLAN })).rev : 1;
        await pivot.core.planDecision({ ticketId, rev, decision: "approve" });
        await waitForValue(() => executor.started.find((assignment) => assignment.ticketId === ticketId), "the approved plan to reach Executor.start");
        const result = await followUp();
        assert.equal("delivery" in result ? result.delivery : result.result, "delivered");
        await waitForValue(() => executor.delivered.find((delivery) => delivery.ticketId === ticketId), "the same follow-up to reach Executor.deliver");
        await followUp();
        assert.equal(executor.started.length, 1);
        assert.deepEqual(executor.delivered.map(({ ticketId: deliveredTo, key }) => [deliveredTo, key]), [[ticketId, `trigger:${triggerKeyOf(source, trigger.triggerId)}`]]);
        assert.ok(executor.delivered[0]!.input.includes(TEXT));
        const disposition = await pivot.core.read({ kind: "disposition", source, triggerId: trigger.triggerId });
        if (boundary === "receive") assert.deepEqual(disposition, { kind: "ticket", ticketId });
        else {
          assert.equal(disposition?.kind, "main-session");
          if (disposition?.kind === "main-session") assert.deepEqual(disposition.delivered, [ticketId]);
        }
        assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.assignments, 1);
      });
    });
  }
}
