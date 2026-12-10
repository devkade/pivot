import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitForValue } from "@pivot/extension-api/testing";
import type { PlanCardInput } from "../src/api.ts";
import { CoreError } from "../src/errors.ts";
import { validateCard } from "../src/plan.ts";
import { say, scripted, SOURCE, withPivot } from "./kit.ts";

const CARD: PlanCardInput = {
  goal: "Write the note",
  deliverables: [{ path: "note.txt", kind: "file" }],
  criteria: [{ id: "C1", statement: "The note exists", kind: "artifact", check: { path: "note.txt" } }],
  stop: "The note exists",
};

const invalid = (value: unknown) => assert.throws(() => validateCard(value as PlanCardInput), (error: unknown) => error instanceof CoreError && error.code === "invalid_input");

test("card validation rejects malformed runtime values before storing a card", () => {
  invalid({ ...CARD, goal: 1 });
  invalid({ ...CARD, deliverables: "note.txt" });
  invalid({ ...CARD, deliverables: [null] });
  invalid({ ...CARD, criteria: new Array(1) });
  invalid({ ...CARD, criteria: [{ ...CARD.criteria[0], check: null }] });
  invalid({ ...CARD, criteria: [{ ...CARD.criteria[0], required: "false" }] });
  invalid({ ...CARD, criteria: [{ ...CARD.criteria[0], check: { path: 1 } }] });
  invalid({ ...CARD, criteria: [{ ...CARD.criteria[0], check: { path: "note.txt", sha256: 1 } }] });
  invalid({ ...CARD, criteria: [{ ...CARD.criteria[0], kind: "command", check: { cmd: "pwd" } }] });
  invalid({ ...CARD, deliverables: [{ path: "note\0.txt", kind: "file" }] });
});

test("command validation preserves literal arguments, including empty arguments", () => {
  const cmd = ["printf", " %s ", ""];
  const card = validateCard({ ...CARD, criteria: [{ id: "C1", statement: "Print the literal value", kind: "command", check: { cmd } }] });
  assert.deepEqual(card.criteria[0]?.check, { cmd });
});

test("decisions survive lost acknowledgements and an identical rejected card can be resubmitted", { timeout: 30_000 }, async () => {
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
    const trigger = await messenger.emit({ text: CARD.goal });
    await probe.mainIdle();
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: CARD.goal, card: CARD });
    const listed = await core.read({ kind: "plans" });
    assert.deepEqual(JSON.parse(JSON.stringify(listed))[0].criteria, validateCard(CARD).criteria);
    await assert.rejects(core.planDecision({ ticketId, rev: 1, decision: "reject", reason: "Please reconsider" }), /lost acknowledgement/);
    assert.deepEqual(await core.planDecision({ ticketId, rev: 1, decision: "reject", reason: "Please reconsider" }), { ticketId, rev: 1, state: "rejected" });
    await assert.rejects(core.planDecision({ ticketId, rev: 1, decision: "approve" }), /rejected/);
    assert.deepEqual(await core.plan({ ticketId, card: CARD }), { rev: 2, state: "pending" });
    assert.deepEqual(await core.plan({ ticketId, card: CARD }), { rev: 2, state: "pending" });
    await assert.rejects(core.planDecision({ ticketId, rev: 1, decision: "reject", reason: "stale" }), /rev 2/);
    loseAcknowledgement = true;
    await assert.rejects(core.planDecision({ ticketId, rev: 2, decision: "approve" }), /lost acknowledgement/);
    assert.deepEqual(await core.planDecision({ ticketId, rev: 2, decision: "approve" }), { ticketId, rev: 2, state: "approved" });
    const view = await waitForValue(async () => {
      const ticket = await core.read({ kind: "ticket", ticketId });
      return ticket?.assignments === 1 ? ticket : undefined;
    }, "the approved card to start exactly one assignment");
    assert.equal(view.plan?.rev, 2);
    assert.equal(view.plan?.state, "approved");
    await assert.rejects(core.plan({ ticketId, card: CARD }), /fixed/);
    assert.deepEqual(await core.read({ kind: "plans" }), []);
  });
});
