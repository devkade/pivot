// The owner criterion hold: a required owner criterion a person has not judged keeps the ready Report from deciding the
// period. The Ticket waits in attention with one question per criterion carrying the card's evidence and the Executor's
// report evidence; the person's confirm completes, and a reject returns the Report with the person's reason under the same
// retry rules. A decision is bound to the held attempt (assignment, rev, report seq), never to the card or to a past
// verdict, and a rejection survives a crash as exactly one delivery. A non-required owner criterion never blocks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { waitForValue } from "@pivot/extension-api/testing";
import type { ConsoleCore, PlanView } from "../src/api.ts";
import type { PlanWriteInput } from "../src/plan.ts";
import { call, parseTrigger, say, scripted, withPivot } from "./kit.ts";
import { crashAt, shield } from "./recovery-kit.ts";

const OPTIONS = { timeout: 30_000 };
const BRIEF = "Remove the Workspace sidebar and its new-workspace dialog from the console";
const GATED = { requirePlan: true, autoPlan: false } as const;
const builtinHome = () => ({ workRoot: mkdtempSync(join(tmpdir(), "pivot-plan-work-")), agentHome: mkdtempSync(join(tmpdir(), "pivot-plan-home-")) });
const planIdOf = (text: string): string | undefined => /^plan (plan-\S+) rev/.exec(text)?.[1];
const ticketIdAfter = async (core: ConsoleCore): Promise<string> => (await core.read({ kind: "tickets" })).items[0]!.ticketId;

/** The held attempt as the console reads it: the identity a decision must name. */
async function holdOf(core: ConsoleCore, ticketId: string): Promise<{ readonly plan: PlanView; readonly entry: NonNullable<PlanView["awaiting"]>[number] }> {
  const found = await waitForValue(async () => {
    const plans = await core.read({ kind: "plans" });
    return plans.find((plan) => plan.ticketId === ticketId && plan.awaiting !== undefined);
  }, "the held plan card");
  return { plan: found, entry: found.awaiting![0]! };
}

const OWNER_CARD: PlanWriteInput = {
  title: "Remove the Workspace sidebar",
  goal: "Remove the Workspace sidebar from the console",
  inputs: ["the brief"],
  deliverables: [{ path: "packages/console/src/app.tsx", kind: "file" }],
  stop: "no Workspace entry is left in the console",
  criteria: [
    { id: "C1", statement: "true passes", kind: "command", check: { cmd: ["true"] } },
    { id: "C2", statement: "the console looks right", kind: "owner", check: { evidence: "a screenshot of the console" } },
  ],
};

/** A Main that plans the given card and opens its Ticket, and an Executor that only ever reports ready. */
function pair(card: PlanWriteInput) {
  let ref = "";
  let planId = "";
  let expectCreate = false;
  const exec = scripted((last) => (last.role === "toolResult" ? say("done") : call("report", { state: "ready", text: "done", evidence: "checked" })));
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      ref = trigger.ref;
      expectCreate = true;
      return call("plan", card);
    }
    if (last.role === "toolResult" && expectCreate) {
      const found = planIdOf(last.text);
      if (found !== undefined) {
        planId = found;
        expectCreate = false;
        return call("create_ticket", { triggerRef: ref, brief: BRIEF, planId });
      }
    }
    return say("done");
  });
  return { main, exec };
}

test("a required owner criterion holds the ready Report until a person confirms it", OPTIONS, async () => {
  const { main, exec } = pair(OWNER_CARD);
  await withPivot({ main, exec, builtin: builtinHome(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const id = await ticketIdAfter(core);
    const held = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.questions.length ? view : undefined;
    }, "the owner question");
    assert.equal(held.status, "attention", "the Ticket waits on a person, not on the Executor");
    assert.equal(held.outcome, undefined, "no result was recorded");
    assert.match(held.questions[0]!.text, /C2 확인 필요: the console looks right/);
    assert.match(held.questions[0]!.text, /기준 evidence: a screenshot of the console/);
    assert.match(held.questions[0]!.text, /Executor 근거: checked/);
    assert.ok(exec.calls.some((seen) => seen.text.startsWith("report held")), "the Executor is told its report waits");
    const { plan, entry } = await holdOf(core, id);
    assert.equal(plan.source, "ticket");
    assert.deepEqual(plan.awaiting, [{ id: "C2", assignment: 1, rev: held.plan!.rev, seq: entry.seq }]);

    const decided = await core.planCriterionDecision({ ticketId: id, assignment: entry.assignment, rev: entry.rev, seq: entry.seq, criterionId: "C2", decision: "confirm" });
    assert.equal(decided.outcome, "completed");
    assert.equal(decided.status, "met");
    const completed = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.status === "completed" ? view : undefined;
    }, "the completion the confirm recorded");
    assert.equal(completed.outcome?.state, "ready");
    assert.deepEqual(completed.questions, [], "the question closed with the decision");
    assert.deepEqual(await core.read({ kind: "plans" }), []);
  });
});

test("a rejected owner criterion returns the held Report with the person's reason", OPTIONS, async () => {
  const { main, exec } = pair(OWNER_CARD);
  await withPivot({ main, exec, builtin: builtinHome(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const id = await ticketIdAfter(core);
    const { entry } = await holdOf(core, id);
    const decided = await core.planCriterionDecision({ ticketId: id, assignment: entry.assignment, rev: entry.rev, seq: entry.seq, criterionId: "C2", decision: "reject", reason: "the sidebar is still there" });
    assert.equal(decided.outcome, "returned");
    assert.equal(decided.status, "unmet");
    const told = await waitForValue(async () => exec.calls.map((seen) => seen.text).find((text) => text.includes("report rejected")), "the rejection to reach the Executor");
    assert.match(told, /C2 \(the console looks right\): the sidebar is still there/);
    const view = await core.read({ kind: "ticket", ticketId: id });
    assert.equal(view?.outcome, undefined, "the period is still open");
    assert.equal(view?.status, "working", "the Executor got the work back");
    assert.equal(view?.plan?.criteria.find((criterion) => criterion.id === "C2")?.status, "pending", "a later ready Report asks the person again");
  });
});

test("an owner judgement is bound to the held attempt, not the card or a past verdict", OPTIONS, async () => {
  const { main, exec } = pair(OWNER_CARD);
  await withPivot({ main, exec, builtin: builtinHome(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const id = await ticketIdAfter(core);
    const { entry } = await holdOf(core, id);
    // A different assignment, revision or report sequence names no held request: refused, and the hold is untouched.
    await assert.rejects(
      core.planCriterionDecision({ ticketId: id, assignment: entry.assignment + 1, rev: entry.rev, seq: entry.seq, criterionId: "C2", decision: "confirm" }),
      /the held Report is assignment 1 rev 1 report 1; the decision named assignment 2 rev 1 report 1/,
    );
    await assert.rejects(
      core.planCriterionDecision({ ticketId: id, assignment: entry.assignment, rev: entry.rev + 1, seq: entry.seq, criterionId: "C2", decision: "confirm" }),
      /the held Report is assignment 1 rev 1 report 1/,
    );
    await assert.rejects(
      core.planCriterionDecision({ ticketId: id, assignment: entry.assignment, rev: entry.rev, seq: entry.seq + 1, criterionId: "C2", decision: "confirm" }),
      /the held Report is assignment 1 rev 1 report 1/,
    );
    await assert.rejects(
      core.planCriterionDecision({ ticketId: id, assignment: entry.assignment, rev: entry.rev, seq: entry.seq, criterionId: "C1", decision: "confirm" }),
      /C1 is not waiting on this Report/,
    );
    await assert.rejects(
      core.planCriterionDecision({ ticketId: id, assignment: entry.assignment, rev: entry.rev, seq: entry.seq, criterionId: "C2", decision: "reject" }),
      /a reject needs the reason/,
    );
    assert.equal((await core.read({ kind: "ticket", ticketId: id }))?.status, "attention", "a refused judgement changes nothing");
    // The held attempt's results are untouched by the refusals.
    const view = await core.read({ kind: "ticket", ticketId: id });
    assert.equal(view?.planJudgements?.["1"]?.results?.C2?.status, "pending");
  });
});

test("a decision names one attempt: an older report sequence is refused, never applied to the newer one", OPTIONS, async () => {
  const { main, exec } = pair(OWNER_CARD);
  await withPivot({ main, exec, builtin: builtinHome(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const id = await ticketIdAfter(core);
    const first = await holdOf(core, id);
    // The person rejects; the Executor reports ready again in the same Assignment with a new report sequence, and the
    // request is replaced (one request per Assignment). A decision that still names the older sequence is stale.
    await core.planCriterionDecision({ ticketId: id, assignment: first.entry.assignment, rev: first.entry.rev, seq: first.entry.seq, criterionId: "C2", decision: "reject", reason: "not yet" });
    const second = await waitForValue(async () => {
      const plans = await core.read({ kind: "plans" });
      const held = plans.find((plan) => plan.ticketId === id && plan.awaiting !== undefined);
      return held !== undefined && held.awaiting![0]!.seq !== first.entry.seq ? held : undefined;
    }, "the second held attempt");
    const entry = second.awaiting![0]!;
    assert.equal(entry.assignment, 1, "the retried ready Report is the same Assignment");
    assert.notEqual(entry.seq, first.entry.seq, "but a new Report sequence");
    await assert.rejects(
      core.planCriterionDecision({ ticketId: id, assignment: entry.assignment, rev: entry.rev, seq: first.entry.seq, criterionId: "C2", decision: "confirm" }),
      /the held Report is assignment 1 rev 1 report \d+; the decision named assignment 1 rev 1 report \d+/,
    );
    await core.planCriterionDecision({ ticketId: id, assignment: entry.assignment, rev: entry.rev, seq: entry.seq, criterionId: "C2", decision: "confirm" });
    const view = await core.read({ kind: "ticket", ticketId: id });
    const judgement = view?.planJudgements?.[String(entry.assignment)];
    assert.equal(judgement?.results?.C2?.status, "met", "only the held attempt's result changed");
    assert.equal(judgement?.seq, entry.seq, "and the request is the one the person saw");
  });
});

test("a non-required owner criterion never blocks the completion", OPTIONS, async () => {
  const optional: PlanWriteInput = {
    ...OWNER_CARD,
    criteria: [{ ...OWNER_CARD.criteria[0]! }, { ...OWNER_CARD.criteria[1]!, required: false }],
  };
  const { main, exec } = pair(optional);
  await withPivot({ main, exec, builtin: builtinHome(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const id = await ticketIdAfter(core);
    const completed = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.status === "completed" ? view : undefined;
    }, "the completion");
    assert.deepEqual(completed.outcome?.unchecked, [{ id: "C2", text: "the console looks right", detail: "an owner criterion waits for a person" }]);
    assert.deepEqual(await core.read({ kind: "plans" }), []);
  });
});

test("a crash before the owner judgement commits leaves the hold, and the decision applies after reopen", OPTIONS, async () => {
  let ticketId = "";
  let entry: { assignment: number; rev: number; seq: number } | undefined;
  const { main, exec } = pair(OWNER_CARD);
  const config = { main, exec, builtin: builtinHome(), planApproval: "off", ...GATED } as const;
  const base = new MemoryStorage();
  const crash = crashAt("planCriterionDecision.before-commit", 1);
  await withPivot({ ...config, storage: crash.wrap(base), testHooks: crash.hooks }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    ticketId = await ticketIdAfter(core);
    const held = await holdOf(core, ticketId);
    entry = held.entry;
    await core.planCriterionDecision({ ticketId, ...entry, criterionId: "C2", decision: "confirm" }).catch(() => undefined);
    await crash.hit;
  });
  await withPivot({ ...config, storage: shield(base) }, async ({ core }) => {
    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.status, "attention", "the crash landed before the commit, so the hold stands");
    const decided = await core.planCriterionDecision({ ticketId, ...entry!, criterionId: "C2", decision: "confirm" });
    assert.equal(decided.outcome, "completed");
  });
});

test("a crash after the owner judgement commits is finished once by the reopen", OPTIONS, async () => {
  let ticketId = "";
  let entry: { assignment: number; rev: number; seq: number } | undefined;
  const { main, exec } = pair(OWNER_CARD);
  const config = { main, exec, builtin: builtinHome(), planApproval: "off", ...GATED } as const;
  const base = new MemoryStorage();
  const crash = crashAt("planCriterionDecision.after-commit", 1);
  await withPivot({ ...config, storage: crash.wrap(base), testHooks: crash.hooks }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    ticketId = await ticketIdAfter(core);
    const held = await holdOf(core, ticketId);
    entry = held.entry;
    await core.planCriterionDecision({ ticketId, ...entry, criterionId: "C2", decision: "confirm" }).catch(() => undefined);
    await crash.hit;
  });
  await withPivot({ ...config, storage: shield(base) }, async ({ core }) => {
    const completed = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId });
      return view?.status === "completed" ? view : undefined;
    }, "the completion the reopen records");
    assert.equal(completed.outcome?.state, "ready");
    assert.deepEqual(completed.questions, [], "the question closed in the decision's own commit");
  });
});

test("a rejection's return is delivered once after a crash right after the decision commits", OPTIONS, async () => {
  let ticketId = "";
  let entry: { assignment: number; rev: number; seq: number } | undefined;
  const { main, exec } = pair(OWNER_CARD);
  const config = { main, exec, builtin: builtinHome(), planApproval: "off", ...GATED } as const;
  const base = new MemoryStorage();
  const crash = crashAt("planCriterionDecision.after-commit", 1);
  await withPivot({ ...config, storage: crash.wrap(base), testHooks: crash.hooks }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    ticketId = await ticketIdAfter(core);
    const held = await holdOf(core, ticketId);
    entry = held.entry;
    await core.planCriterionDecision({ ticketId, ...entry, criterionId: "C2", decision: "reject", reason: "the sidebar is still there" }).catch(() => undefined);
    await crash.hit;
  });
  await withPivot({ ...config, storage: shield(base) }, async ({ core }) => {
    // The decision committed (the criterion is judged unmet) and the crash cut the return; the reopen delivers it.
    const told = await waitForValue(async () => {
      const found = exec.calls.filter((seen) => seen.text.includes("report rejected"));
      return found.length > 0 ? found : undefined;
    }, "the delivered return");
    assert.equal(told.length, 1, "the Executor is told once, not twice");
    assert.match(told[0]!.text, /C2 \(the console looks right\): the sidebar is still there/);
    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.outcome, undefined, "the period is still open");
  });
});
