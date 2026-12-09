import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { CoreError } from "../src/index.ts";
import { ticketIdOf } from "../src/ids.ts";
import { planMove, validatePlan, type PlanWriteInput } from "../src/plan.ts";
import { call, openedIn, parseTrigger, say, scripted, SOURCE, withPivot } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const BRIEF = "Remove the Workspace sidebar and its new-workspace dialog from the console";
const CARD: PlanWriteInput = {
  goal: "Remove the Workspace sidebar from the console",
  inputs: ["the brief"],
  deliverables: [{ path: "packages/console/src/app.tsx", kind: "file" }],
  stop: "no Workspace entry is left in the console",
  criteria: [{ id: "C1", statement: "the static checks pass", kind: "command", check: { cmd: ["pnpm", "run", "check:static"] } }],
};

const reason = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof CoreError, `a CoreError, not ${String(error)}`);
    return error.message;
  }
  assert.fail("no error was thrown");
};

const withCard = (change: Partial<PlanWriteInput>): PlanWriteInput => ({ ...CARD, ...change });

test("a plan card validates and fills the defaults the settle check reads", () => {
  assert.deepEqual(validatePlan(CARD, BRIEF), {
    goal: CARD.goal,
    inputs: ["the brief"],
    deliverables: [{ path: "packages/console/src/app.tsx", kind: "file", mustExist: true }],
    stop: CARD.stop,
    criteria: [{ id: "C1", statement: "the static checks pass", kind: "command", check: { cmd: ["pnpm", "run", "check:static"] }, required: true, status: "pending" }],
    nonGoals: [],
    assumptions: [],
    risks: [],
    verification: [],
  });
});

test("a path outside the Ticket's working directory is refused, in a deliverable or an artifact check", () => {
  assert.match(reason(() => validatePlan(withCard({ deliverables: [{ path: "/etc/passwd", kind: "file" }] }), BRIEF)), /deliverables\[0\]: \/etc\/passwd is absolute/);
  assert.match(reason(() => validatePlan(withCard({ deliverables: [{ path: "../outside.txt", kind: "file" }] }), BRIEF)), /leaves the Ticket's working directory/);
  assert.match(
    reason(() =>
      validatePlan(withCard({ criteria: [{ id: "C1", statement: "the file is gone", kind: "artifact", check: { path: "../../etc/passwd" } }] }), BRIEF),
    ),
    /leaves the Ticket's working directory/,
  );
});

test("a criterion without its check is refused: no command, no artifact path, no owner evidence", () => {
  assert.match(reason(() => validatePlan(withCard({ criteria: [{ id: "C1", statement: "the checks pass", kind: "command", check: {} }] }), BRIEF)), /needs check\.cmd/);
  assert.match(
    reason(() => validatePlan(withCard({ criteria: [{ id: "C1", statement: "the file exists", kind: "artifact", check: {} }] }), BRIEF)),
    /artifact: path is empty/,
  );
  assert.match(reason(() => validatePlan(withCard({ criteria: [{ id: "C1", statement: "it looks right", kind: "owner", check: {} }] }), BRIEF)), /check\.evidence is empty/);
});

test("a goal about another job, an empty card and a repeated criterion id are each refused", () => {
  assert.match(reason(() => validatePlan(withCard({ goal: "Rewrite the scheduler in Rust" }), BRIEF)), /shares no word with the Ticket's brief/);
  assert.match(reason(() => validatePlan(withCard({ criteria: [] }), BRIEF)), /criteria is empty/);
  assert.match(reason(() => validatePlan(withCard({ deliverables: [] }), BRIEF)), /deliverables is empty/);
  const twice = [CARD.criteria[0]!, CARD.criteria[0]!];
  assert.match(reason(() => validatePlan(withCard({ criteria: twice }), BRIEF)), /id C1 is used twice/);
});

test("a write is a new revision: proposed with approval on, approved at once with it off", () => {
  const draft = validatePlan(CARD, BRIEF);
  const proposed = planMove(undefined, draft, { approval: "on", state: "proposed", at: 10, by: "main" });
  assert.equal(proposed.plan.state, "proposed");
  assert.equal(proposed.plan.rev, 1);
  assert.deepEqual(proposed.event, { rev: 1, at: 10, from: "none", to: "proposed", by: "main" });

  const approved = planMove(undefined, draft, { approval: "off", state: "proposed", at: 20, by: "main" });
  assert.equal(approved.plan.state, "approved");
  assert.equal(approved.plan.approvedBy, "auto");
  assert.equal(approved.plan.approvedAt, 20);
  assert.deepEqual(approved.event, { rev: 1, at: 20, from: "none", to: "approved", by: "auto" });

  const saved = planMove(undefined, draft, { approval: "on", state: "draft", at: 30, by: "main" });
  assert.equal(saved.plan.state, "draft");

  // An approved card changed again is a new revision that must be approved again (approval on).
  const changed = planMove(approved.plan, draft, { approval: "on", state: "proposed", at: 40, by: "executor" });
  assert.equal(changed.plan.rev, 2);
  assert.equal(changed.plan.state, "proposed");
  assert.deepEqual(changed.event, { rev: 2, at: 40, from: "approved", to: "proposed", by: "executor" });
});

test("the plan tool stores the card on the Ticket record and reads it back with the Ticket", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened) return call("plan", { ticketId: opened.displayId, ...CARD });
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor() }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const view = await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) });
    assert.deepEqual(view?.plan, {
      rev: 1,
      state: "proposed",
      approval: "on",
      goal: CARD.goal,
      inputs: ["the brief"],
      deliverables: [{ path: "packages/console/src/app.tsx", kind: "file", mustExist: true }],
      stop: CARD.stop,
      criteria: [{ id: "C1", statement: "the static checks pass", kind: "command", check: { cmd: ["pnpm", "run", "check:static"] }, required: true, status: "pending" }],
      nonGoals: [],
      assumptions: [],
      risks: [],
      verification: [],
    });
  });
});

test("with approval off the tool approves the card at once", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened) return call("plan", { ticketId: opened.displayId, ...CARD });
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), planApproval: "off" }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const plan = (await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) }))?.plan;
    assert.equal(plan?.state, "approved");
    assert.equal(plan?.approval, "off");
    assert.equal(plan?.approvedBy, "auto");
  });
});

test("a refused card is not stored, and its rule comes back to Main", OPTIONS, async () => {
  const answers: string[] = [];
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened) return call("plan", { ticketId: opened.displayId, ...CARD, deliverables: [{ path: "../outside.txt", kind: "file" }] });
    if (last.role === "toolResult") answers.push(last.text);
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor() }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.equal(answers.length, 1);
    assert.match(answers[0]!, /invalid_input: plan: deliverables\[0\]: \.\.\/outside\.txt leaves the Ticket's working directory/);
    assert.equal((await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) }))?.plan, undefined);
  });
});
