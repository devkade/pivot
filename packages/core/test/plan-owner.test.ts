// The owner criterion hold: a required owner criterion a person has not judged keeps the ready Report from deciding the
// period. The Ticket waits in attention with one question per criterion carrying the card's evidence and the Executor's
// report evidence; the person's confirm completes, and a reject returns the Report with the person's reason under the same
// retry rules. A non-required owner criterion never blocks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { waitForValue } from "@pivot/extension-api/testing";
import type { ConsoleCore } from "../src/api.ts";
import type { PlanWriteInput } from "../src/plan.ts";
import { call, parseTrigger, say, scripted, withPivot } from "./kit.ts";
import { crashAt, shield } from "./recovery-kit.ts";

const OPTIONS = { timeout: 30_000 };
const BRIEF = "Remove the Workspace sidebar and its new-workspace dialog from the console";
const GATED = { requirePlan: true, autoPlan: false } as const;
const builtinHome = () => ({ workRoot: mkdtempSync(join(tmpdir(), "pivot-plan-work-")), agentHome: mkdtempSync(join(tmpdir(), "pivot-plan-home-")) });
const planIdOf = (text: string): string | undefined => /^plan (plan-\S+) rev/.exec(text)?.[1];
const ticketIdAfter = async (core: ConsoleCore): Promise<string> => (await core.read({ kind: "tickets" })).items[0]!.ticketId;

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
    const pending = await core.read({ kind: "plans" });
    assert.equal(pending.length, 1);
    assert.equal(pending[0]!.source, "ticket");
    assert.deepEqual(pending[0]!.awaiting, ["C2"]);
    assert.equal(pending[0]!.ticketId, id);

    const decided = await core.planCriterionDecision({ ticketId: id, rev: held.plan!.rev, criterionId: "C2", decision: "confirm" });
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
    const held = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.questions.length ? view : undefined;
    }, "the owner question");
    const decided = await core.planCriterionDecision({ ticketId: id, rev: held.plan!.rev, criterionId: "C2", decision: "reject", reason: "the sidebar is still there" });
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

test("an owner judgement is bound to the revision and criterion the person saw", OPTIONS, async () => {
  const { main, exec } = pair(OWNER_CARD);
  await withPivot({ main, exec, builtin: builtinHome(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const id = await ticketIdAfter(core);
    const held = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.questions.length ? view : undefined;
    }, "the owner question");
    await assert.rejects(core.planCriterionDecision({ ticketId: id, rev: held.plan!.rev + 1, criterionId: "C2", decision: "confirm" }), /the card is at rev 1; the person saw rev 2/);
    await assert.rejects(core.planCriterionDecision({ ticketId: id, rev: held.plan!.rev, criterionId: "C1", decision: "confirm" }), /must name an owner criterion/);
    await assert.rejects(core.planCriterionDecision({ ticketId: id, rev: held.plan!.rev, criterionId: "C9", decision: "confirm" }), /must name an owner criterion/);
    await assert.rejects(core.planCriterionDecision({ ticketId: id, rev: held.plan!.rev, criterionId: "C2", decision: "reject" }), /a reject needs the reason/);
    assert.equal((await core.read({ kind: "ticket", ticketId: id }))?.status, "attention", "a refused judgement changes nothing");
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
  const { main, exec } = pair(OWNER_CARD);
  const config = { main, exec, builtin: builtinHome(), planApproval: "off", ...GATED } as const;
  const base = new MemoryStorage();
  const crash = crashAt("planCriterionDecision.before-commit", 1);
  await withPivot({ ...config, storage: crash.wrap(base), testHooks: crash.hooks }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    ticketId = await ticketIdAfter(core);
    const held = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId });
      return view?.questions.length ? view : undefined;
    }, "the owner question");
    await core.planCriterionDecision({ ticketId, rev: held.plan!.rev, criterionId: "C2", decision: "confirm" }).catch(() => undefined);
    await crash.hit;
  });
  await withPivot({ ...config, storage: shield(base) }, async ({ core }) => {
    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.status, "attention", "the crash landed before the commit, so the hold stands");
    const decided = await core.planCriterionDecision({ ticketId, rev: view!.plan!.rev, criterionId: "C2", decision: "confirm" });
    assert.equal(decided.outcome, "completed");
  });
});

test("a crash after the owner judgement commits is finished once by the reopen", OPTIONS, async () => {
  let ticketId = "";
  const { main, exec } = pair(OWNER_CARD);
  const config = { main, exec, builtin: builtinHome(), planApproval: "off", ...GATED } as const;
  const base = new MemoryStorage();
  const crash = crashAt("planCriterionDecision.after-commit", 1);
  await withPivot({ ...config, storage: crash.wrap(base), testHooks: crash.hooks }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    ticketId = await ticketIdAfter(core);
    const held = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId });
      return view?.questions.length ? view : undefined;
    }, "the owner question");
    await core.planCriterionDecision({ ticketId, rev: held.plan!.rev, criterionId: "C2", decision: "confirm" }).catch(() => undefined);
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
