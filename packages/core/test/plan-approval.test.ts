import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitForValue } from "@pivot/extension-api/testing";
import type { PlanInput } from "../src/api.ts";
import { CoreError } from "../src/errors.ts";
import { validatePlan } from "../src/plan.ts";
import { say, scripted, SOURCE, withPivot } from "./kit.ts";

const PLAN: PlanInput = {
  goal: "Write the note",
  deliverables: [{ path: "note.txt", kind: "file" }],
  criteria: [{ id: "C1", statement: "The note exists", kind: "artifact", check: { path: "note.txt" } }],
  stop: "The note exists",
};

const invalid = (value: unknown) => assert.throws(() => validatePlan(value as PlanInput), (error: unknown) => error instanceof CoreError && error.code === "invalid_input");

test("plan validation rejects malformed runtime values before storing a plan", () => {
  invalid({ ...PLAN, goal: 1 });
  invalid({ ...PLAN, deliverables: "note.txt" });
  invalid({ ...PLAN, deliverables: [null] });
  invalid({ ...PLAN, criteria: new Array(1) });
  invalid({ ...PLAN, criteria: [{ ...PLAN.criteria[0], check: null }] });
  invalid({ ...PLAN, criteria: [{ ...PLAN.criteria[0], required: "false" }] });
  invalid({ ...PLAN, criteria: [{ ...PLAN.criteria[0], check: { path: 1 } }] });
  invalid({ ...PLAN, criteria: [{ ...PLAN.criteria[0], check: { path: "note.txt", sha256: 1 } }] });
  invalid({ ...PLAN, criteria: [{ ...PLAN.criteria[0], kind: "command", check: { cmd: "pwd" } }] });
  invalid({ ...PLAN, deliverables: [{ path: "note\0.txt", kind: "file" }] });
});

test("command validation preserves literal arguments, including empty arguments", () => {
  const cmd = ["printf", " %s ", ""];
  const plan = validatePlan({ ...PLAN, criteria: [{ id: "C1", statement: "Print the literal value", kind: "command", check: { cmd } }] });
  assert.deepEqual(plan.criteria[0]?.check, { cmd });
});

test("decisions survive lost acknowledgements and an identical rejected plan can be resubmitted", { timeout: 30_000 }, async () => {
  let loseAcknowledgement = true;
  await withPivot({
    main: scripted(() => say("done")),
    exec: scripted(() => say("done")),
    builtin: {
      workRoot: mkdtempSync(join(tmpdir(), "pivot-approval-work-")),
      agentHome: mkdtempSync(join(tmpdir(), "pivot-approval-home-")),
    },
    testHooks: {
      failpoint: async (point: string) => {
        if (point === "planDecision.after-commit" && loseAcknowledgement) {
          loseAcknowledgement = false;
          throw new Error("lost acknowledgement");
        }
      },
    },
  }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: PLAN.goal });
    await probe.mainIdle();
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: PLAN.goal, plan: PLAN });
    const listed = await core.read({ kind: "plans" });
    assert.deepEqual(JSON.parse(JSON.stringify(listed))[0].criteria, validatePlan(PLAN).criteria);
    await assert.rejects(core.planDecision({ ticketId, rev: 1, decision: "reject", reason: "Please reconsider" }), /lost acknowledgement/);
    assert.deepEqual(await core.planDecision({ ticketId, rev: 1, decision: "reject", reason: "Please reconsider" }), { ticketId, rev: 1, state: "rejected" });
    await assert.rejects(core.planDecision({ ticketId, rev: 1, decision: "approve" }), /rejected/);
    assert.deepEqual(await core.plan({ ticketId, plan: PLAN }), { rev: 2, state: "pending" });
    assert.deepEqual(await core.plan({ ticketId, plan: PLAN }), { rev: 2, state: "pending" });
    await assert.rejects(core.planDecision({ ticketId, rev: 1, decision: "reject", reason: "stale" }), /rev 2/);
    loseAcknowledgement = true;
    await assert.rejects(core.planDecision({ ticketId, rev: 2, decision: "approve" }), /lost acknowledgement/);
    assert.deepEqual(await core.planDecision({ ticketId, rev: 2, decision: "approve" }), { ticketId, rev: 2, state: "approved" });
    const view = await waitForValue(async () => {
      const ticket = await core.read({ kind: "ticket", ticketId });
      return ticket?.assignments === 1 ? ticket : undefined;
    }, "the approved plan to start exactly one assignment");
    assert.equal(view.plan?.rev, 2);
    assert.equal(view.plan?.state, "approved");
    await assert.rejects(core.plan({ ticketId, plan: PLAN }), /fixed/);
    assert.deepEqual(await core.read({ kind: "plans" }), []);
  });
});
