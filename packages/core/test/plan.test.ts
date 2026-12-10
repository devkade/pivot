import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor, waitForValue } from "@pivot/extension-api/testing";
import type { ConsoleCore, PlanCheck, PlanJudgement, PlanView } from "../src/api.ts";
import { claimOf } from "../src/plan-judge-request.ts";
import { judgeCheck, verdictOf } from "../src/plan-check-evaluate.ts";
import { streamMatcher } from "../src/plan-check-run.ts";
import { CoreError } from "../src/index.ts";
import { ticketIdOf } from "../src/ids.ts";
import { planMove, validatePlan, type PlanWriteInput } from "../src/plan.ts";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, deferred, openedIn, parseTrigger, say, scripted, SOURCE, withPivot } from "./kit.ts";
import { crashAt, shield } from "./recovery-kit.ts";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";

const OPTIONS = { timeout: 30_000 };
const BRIEF = "Remove the Workspace sidebar and its new-workspace dialog from the console";
const CARD: PlanWriteInput = {
  title: "Remove the Workspace sidebar",
  goal: "Remove the Workspace sidebar from the console",
  inputs: ["the brief"],
  deliverables: [{ path: "packages/console/src/app.tsx", kind: "file" }],
  stop: "no Workspace entry is left in the console",
  criteria: [{ id: "C1", statement: "true passes", kind: "command", check: { cmd: ["true"] } }],
};
const STRONGER: PlanWriteInput = {
  ...CARD,
  criteria: [...CARD.criteria, { id: "C2", statement: "the file is gone", kind: "artifact", check: { path: "packages/console/src/app.tsx" } }],
};
const WEAKER: PlanWriteInput = {
  ...CARD,
  criteria: [{ ...CARD.criteria[0]!, required: false }],
};
const SETTINGS_CARD: PlanWriteInput = {
  title: "Fix the dialog",
  goal: "Fix the dialog in the console",
  inputs: ["the follow-up"],
  deliverables: [{ path: "packages/console/src/dialog.tsx", kind: "file" }],
  stop: "the dialog is fixed",
  criteria: [{ id: "C1", statement: "true passes", kind: "command", check: { cmd: ["true"] } }],
};

// The gate's default is `required`; the tests that pin the recording mode pass `planGate: "off"` explicitly.
const GATED = { requirePlan: true, autoPlan: false } as const;
const builtinHome = () => ({ workRoot: mkdtempSync(join(tmpdir(), "pivot-plan-work-")), agentHome: mkdtempSync(join(tmpdir(), "pivot-plan-home-")) });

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
const planIdOf = (text: string): string | undefined => /^plan (plan-\S+) rev/.exec(text)?.[1];
const ticketIdAfter = async (core: ConsoleCore): Promise<string> => {
  const page = await core.read({ kind: "tickets" });
  return page.items[0]!.ticketId;
};

test("a plan card validates and fills the defaults the settle check reads", () => {
  assert.deepEqual(validatePlan(CARD, BRIEF), {
    title: CARD.title,
    goal: CARD.goal,
    inputs: ["the brief"],
    deliverables: [{ path: "packages/console/src/app.tsx", kind: "file", mustExist: true }],
    stop: CARD.stop,
    criteria: [{ id: "C1", statement: "true passes", kind: "command", check: { cmd: ["true"] }, required: true, status: "pending" }],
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
    reason(() => validatePlan(withCard({ criteria: [{ id: "C1", statement: "the file is gone", kind: "artifact", check: { path: "../../etc/passwd" } }] }), BRIEF)),
    /leaves the Ticket's working directory/,
  );
});

test("a criterion without its check is refused: no command, no artifact path or PR, no owner evidence", () => {
  assert.match(reason(() => validatePlan(withCard({ criteria: [{ id: "C1", statement: "the checks pass", kind: "command", check: {} }] }), BRIEF)), /needs check\.cmd/);
  assert.match(
    reason(() => validatePlan(withCard({ criteria: [{ id: "C1", statement: "the file exists", kind: "artifact", check: {} }] }), BRIEF)),
    /an artifact criterion needs check\.path or check\.pr/,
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
});

test("the create gate: no approved plan, no Ticket (approval off)", OPTIONS, async () => {
  const refused: string[] = [];
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    if (last.role === "toolResult") refused.push(last.text);
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.equal(refused.length, 1);
    assert.match(refused[0]!, /planId: missing|create_ticket needs the planId/);
    assert.equal(await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) }), undefined);
  });
});

test("the create gate holds with approval on too", OPTIONS, async () => {
  const refused: string[] = [];
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    if (last.role === "toolResult") refused.push(last.text);
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), planApproval: "on", ...GATED }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.match(refused[0]!, /planId: missing|create_ticket needs the planId/);
    assert.equal(await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) }), undefined);
  });
});

test("approval off: Main's plan is approved as written and the Ticket opens from it", OPTIONS, async () => {
  let ref = "";
  let planId = "";
  let expectCreate = false;
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      ref = trigger.ref;
      expectCreate = true;
      return call("plan", CARD);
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
  await withPivot({ main, executor: createFakeExecutor(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.notEqual(planId, "");
    const view = await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) });
    assert.equal(view?.plan?.rev, 1);
    assert.equal(view?.plan?.state, "approved");
    assert.equal(view?.plan?.approval, "off");
    assert.equal(view?.plan?.approvedBy, "auto");
    assert.deepEqual(await core.read({ kind: "plans" }), []);
  });
});

test("approval on: the plan waits, create refuses it, and a person's approval lets the next create through", OPTIONS, async () => {
  let ref = "";
  let planId = "";
  let expectCreate = false;
  let created = false;
  let refusals = 0;
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      ref = trigger.ref;
      if (planId !== "") return call("create_ticket", { triggerRef: ref, brief: BRIEF, planId });
      expectCreate = true;
      return call("plan", CARD);
    }
    if (last.role === "toolResult") {
      const found = planIdOf(last.text);
      if (found !== undefined && expectCreate) {
        planId = found;
        expectCreate = false;
        return call("create_ticket", { triggerRef: ref, brief: BRIEF, planId });
      }
      if (last.text.startsWith("invalid_input") && last.text.includes("must approve")) refusals += 1;
    }
    if ((last.role === "toolResult" && last.text.startsWith("ticket ")) || (last.role === "user" && last.text.includes(" created from "))) created = true;
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), planApproval: "on", ...GATED }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.notEqual(planId, "");
    assert.equal(created, false);
    assert.equal(refusals, 1, "the unapproved plan cannot open a ticket");
    assert.equal(await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, first.triggerId, 0) }), undefined);
    const pending = await core.read({ kind: "plans" });
    assert.equal(pending.length, 1);
    assert.equal(pending[0]!.state, "proposed");
    assert.equal(pending[0]!.planId, planId);
    assert.deepEqual(await core.planDecision({ source: "plan", id: planId, rev: pending[0]!.rev, decision: "approve" }), { planId, rev: pending[0]!.rev, state: "approved" });
    assert.deepEqual(await core.read({ kind: "plans" }), []);

    const second = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.equal(created, true);
    const view = await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, second.triggerId, 0) });
    assert.equal(view?.plan?.state, "approved");
    assert.equal(view?.plan?.approvedBy, "owner");
  });
});

test("a waiting card leaves the read as plain JSON, so the route that answers it can serialize it", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("plan", CARD);
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), planApproval: "on" }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const pending = await core.read({ kind: "plans" });
    assert.equal(pending.length, 1);
    assert.equal(pending[0]!.state, "proposed");
    // Every HTTP route answers with `JSON.stringify`, after this read returned. A card node that still points into the
    // read's commit throws `Cannot use a settled overlay` there: the console's approval panel then gets a 500 instead of
    // the card it waits on.
    const wire = JSON.stringify(pending);
    const parsed = JSON.parse(wire) as PlanView[];
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]!.planId, pending[0]!.planId);
    assert.equal(parsed[0]!.goal, CARD.goal);
    assert.deepEqual(parsed[0]!.criteria, [{ id: "C1", statement: "true passes", kind: "command", check: { cmd: ["true"] }, required: true, status: "pending" }]);
  });
});

test("a weakening revision on a running Ticket waits for a person even with approval off", OPTIONS, async () => {
  let ref = "";
  let planId = "";
  let refusal = "";
  let openedId = "";
  let phase: "plan" | "create" | "noRev" | "weaken" = "plan";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      ref = trigger.ref;
      return call("plan", CARD);
    }
    if (last.role === "toolResult") {
      const found = planIdOf(last.text);
      if (found !== undefined && phase === "plan") {
        planId = found;
        phase = "create";
        return call("create_ticket", { triggerRef: ref, brief: BRIEF, planId });
      }
    }
    const opened = openedIn(last);
    if (opened !== undefined && phase === "create") {
      openedId = opened.displayId;
      phase = "noRev";
      return call("plan", { ticketId: openedId, ...WEAKER });
    }
    if (last.role === "toolResult" && last.text.startsWith("invalid_input") && phase === "noRev") {
      refusal = last.text;
      phase = "weaken";
      return call("plan", { ticketId: openedId, rev: 1, ...WEAKER });
    }
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.equal(phase, "weaken");
    assert.match(refusal, /plan: the card is at rev 1; pass rev 1 to replace it/, "a ticket card replacement names its rev");
    const id = await ticketIdAfter(core);
    const before = await core.read({ kind: "ticket", ticketId: id });
    assert.equal(before?.plan?.rev, 1);
    assert.equal(before?.plan?.state, "approved");
    const pending = await core.read({ kind: "plans" });
    assert.equal(pending.length, 1);
    assert.equal(pending[0]!.source, "ticket");
    assert.equal(pending[0]!.rev, 2);
    assert.equal(pending[0]!.state, "proposed");
    // A Ticket's proposal leaves the read as plain JSON too, so the route can serialize it. This one trips the same
    // failure as a standalone card: its criteria now belong to the commit that read them.
    assert.doesNotThrow(() => JSON.stringify(pending));

    assert.equal((await core.planDecision({ source: "ticket", id, rev: 2, decision: "reject" })).state, "rejected");
    assert.equal((await core.read({ kind: "ticket", ticketId: id }))?.plan?.rev, 1, "a rejected weakening change leaves the card");
    assert.deepEqual(await core.read({ kind: "plans" }), []);
  });
});

test("a person's approval puts a weakening revision in force", OPTIONS, async () => {
  let ref = "";
  let planId = "";
  let phase: "plan" | "create" | "weaken" = "plan";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      ref = trigger.ref;
      return call("plan", CARD);
    }
    if (last.role === "toolResult") {
      const found = planIdOf(last.text);
      if (found !== undefined && phase === "plan") {
        planId = found;
        phase = "create";
        return call("create_ticket", { triggerRef: ref, brief: BRIEF, planId });
      }
    }
    const opened = openedIn(last);
    if (opened !== undefined && phase === "create") {
      phase = "weaken";
      return call("plan", { ticketId: opened.displayId, rev: 1, ...WEAKER });
    }
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const id = await ticketIdAfter(core);
    assert.equal((await core.planDecision({ source: "ticket", id, rev: 2, decision: "approve" })).state, "approved");
    const after = await core.read({ kind: "ticket", ticketId: id });
    assert.equal(after?.plan?.rev, 2);
    assert.equal(after?.plan?.approvedBy, "owner");
    assert.equal(after?.plan?.criteria[0]?.required, false);
  });
});

test("attaching a stronger plan to a running Ticket with approval off applies the new revision", OPTIONS, async () => {
  let ref = "";
  let planId = "";
  let phase: "plan" | "create" | "attach" = "plan";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      ref = trigger.ref;
      return call("plan", CARD);
    }
    if (last.role === "toolResult") {
      const found = planIdOf(last.text);
      if (found !== undefined && phase === "plan") {
        planId = found;
        phase = "create";
        return call("create_ticket", { triggerRef: ref, brief: BRIEF, planId });
      }
    }
    const opened = openedIn(last);
    if (opened !== undefined && phase === "create") {
      phase = "attach";
      return call("plan", { ticketId: opened.displayId, rev: 1, ...STRONGER });
    }
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.equal(phase, "attach");
    const id = await ticketIdAfter(core);
    const after = await core.read({ kind: "ticket", ticketId: id });
    assert.equal(after?.plan?.rev, 2);
    assert.equal(after?.plan?.state, "approved");
    assert.equal(after?.plan?.approvedBy, "auto");
    assert.equal(after?.plan?.criteria.length, 2);
  });
});

test("an Executor's plan is a proposal to Main: the card stays, Main sees the message and writes the revision", OPTIONS, async () => {
  let ref = "";
  let planId = "";
  let expectCreate = false;
  let proposed = false;
  let ticket = "";
  const exec = scripted((last) => {
    if (last.role === "toolResult" && last.text.startsWith("plan ")) return call("report", { state: "ready", text: "did the work", evidence: "checked" });
    if (last.role === "toolResult") return say("done");
    return call("plan", STRONGER);
  });
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      ref = trigger.ref;
      expectCreate = true;
      return call("plan", CARD);
    }
    if (last.role === "user" && last.text.startsWith("[plan proposal]")) {
      proposed = true;
      const named = /^\[plan proposal\] ticket (\S+) rev/.exec(last.text)?.[1] ?? "";
      return call("plan", { ticketId: named, rev: 1, ...STRONGER });
    }
    if (last.role === "toolResult" && expectCreate) {
      const found = planIdOf(last.text);
      if (found !== undefined) {
        planId = found;
        expectCreate = false;
        return call("create_ticket", { triggerRef: ref, brief: BRIEF, planId });
      }
    }
    const parsed = openedIn(last);
    if (parsed !== undefined && ticket === "") ticket = parsed.displayId;
    return say("done");
  });
  await withPivot({ main, exec, builtin: builtinHome(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    await waitForValue(async () => (proposed ? true : undefined), "Main to read the Executor's proposal");
    assert.ok(exec.calls.some((seen) => seen.role === "toolResult" && seen.text.includes("proposed to Main")));
    await waitForValue(async () => {
      const view = (await core.read({ kind: "tickets", limit: 1 })).items[0];
      return view === undefined ? undefined : view;
    }, "the ticket");
    assert.equal(planId !== "" && ticket !== "", true);
    const id = await ticketIdAfter(core);
    const view = await core.read({ kind: "ticket", ticketId: id });
    assert.equal(view?.plan?.rev, 2, "Main's own revision is what the card holds");
    assert.equal(view?.plan?.state, "approved");
    assert.equal(view?.plan?.criteria.length, 2);
  });
});

test("a Resume the card's goal does not promise is held as attention until an approved revision", OPTIONS, async () => {
  let ref = "";
  let planId = "";
  let expectCreate = false;
  let ticket = "";
  let firstTrigger = true;
  const exec = scripted((last) => (last.role === "toolResult" ? say("done") : call("report", { state: "ready", text: "done", evidence: "checked" })));
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      if (firstTrigger) {
        firstTrigger = false;
        ref = trigger.ref;
        expectCreate = true;
        return call("plan", CARD);
      }
      if (last.text.includes("write the plan")) return call("plan", { ticketId: ticket, rev: 1, ...SETTINGS_CARD });
      return say("done");
    }
    if (last.role === "toolResult" && expectCreate) {
      const found = planIdOf(last.text);
      if (found !== undefined) {
        planId = found;
        expectCreate = false;
        return call("create_ticket", { triggerRef: ref, brief: BRIEF, planId });
      }
    }
    const parsed = openedIn(last);
    if (parsed !== undefined && ticket === "") ticket = parsed.displayId;
    return say("done");
  });
  await withPivot({ main, exec, builtin: builtinHome(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.notEqual(planId, "");
    const id = ticketIdOf(SOURCE, first.triggerId, 0);
    const completed = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.status === "completed" ? view : undefined;
    }, "the ticket to complete");
    assert.equal(completed.assignments, 1);

    const follow = await messenger.emit({ text: "Fix the dialog", inThread: completed.startThread });
    await probe.mainIdle();
    assert.deepEqual(await core.deliver({ ticketId: id, source: SOURCE, triggerId: follow.triggerId }), { result: "held", ticketId: id, attached: false });
    const held = await core.read({ kind: "ticket", ticketId: id });
    assert.equal(held?.status, "attention");
    assert.equal(held?.assignments, 1);

    // Main writes the revision that promises the held message; approval off applies it, and the Resume opens Assignment 2.
    await messenger.emit({ text: "Please write the plan for the dialog fix", inThread: completed.startThread });
    await probe.mainIdle();
    await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.assignments === 2 ? view : undefined;
    }, "the resumed Assignment");
    await waitForValue(async () => (exec.calls.some((seen) => seen.text.includes("Your plan (rev 2 approved")) ? true : undefined), "the resumed Assignment to read rev 2");
    assert.equal((await core.read({ kind: "ticket", ticketId: id }))?.plan?.rev, 2);
  });
});

test("a Resume whose message shares the card's goal opens the next Assignment at once", OPTIONS, async () => {
  let ref = "";
  let planId = "";
  let expectCreate = false;
  const exec = scripted((last) => (last.role === "toolResult" ? say("done") : call("report", { state: "ready", text: "done", evidence: "checked" })));
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      ref = trigger.ref;
      expectCreate = true;
      return call("plan", CARD);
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
  await withPivot({ main, exec, builtin: builtinHome(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.notEqual(planId, "");
    const id = ticketIdOf(SOURCE, first.triggerId, 0);
    const completed = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.status === "completed" ? view : undefined;
    }, "the ticket to complete");
    const follow = await messenger.emit({ text: "Remove the Workspace sidebar now", inThread: completed.startThread });
    await probe.mainIdle();
    assert.deepEqual(await core.deliver({ ticketId: id, source: SOURCE, triggerId: follow.triggerId }), { result: "resumed", ticketId: id, attached: false });
    await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.assignments === 2 ? view : undefined;
    }, "the resumed Assignment");
  });
});

test("an Executor's proposal never becomes the card on its own", OPTIONS, async () => {
  let ref = "";
  let planId = "";
  let expectCreate = false;
  const exec = scripted((last) => {
    if (last.role === "toolResult" && last.text.startsWith("plan ")) return call("report", { state: "ready", text: "proposed", evidence: "checked" });
    if (last.role === "toolResult") return say("done");
    return call("plan", STRONGER);
  });
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      ref = trigger.ref;
      expectCreate = true;
      return call("plan", CARD);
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
  await withPivot({ main, exec, builtin: builtinHome(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    await waitForValue(async () => (exec.calls.some((seen) => seen.role === "toolResult" && seen.text.includes("proposed to Main")) ? true : undefined), "the proposal");
    const id = (await core.read({ kind: "tickets", limit: 1 })).items[0]!.ticketId;
    const view = await core.read({ kind: "ticket", ticketId: id });
    assert.equal(view?.plan?.rev, 1, "the creation card is still the only one");
    assert.equal(view?.plan?.state, "approved");
    assert.equal(view?.planProposal, undefined, "an Executor's proposal is not Main's pending revision");
  });
});


test("a standalone plan replacement names the rev it read; the same card needs none", OPTIONS, async () => {
  let planId = "";
  let phase: "first" | "noRev" | "withRev" | "same" = "first";
  const errors: string[] = [];
  const results: string[] = [];
  const changed: PlanWriteInput = { ...CARD, title: "Remove the sidebar and its dialog" };
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("plan", CARD);
    if (last.role === "toolResult") {
      results.push(last.text);
      const found = planIdOf(last.text);
      if (found !== undefined && planId === "" && phase === "first") {
        planId = found;
        phase = "noRev";
        return call("plan", { planId, ...changed });
      }
      if (last.text.startsWith("invalid_input")) {
        errors.push(last.text);
        if (phase === "noRev") {
          phase = "withRev";
          return call("plan", { planId, rev: 1, ...changed });
        }
      }
      if (phase === "withRev" && last.text.includes("rev 2")) {
        phase = "same";
        return call("plan", { planId, ...changed });
      }
    }
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), planApproval: "off", ...GATED }, async ({ messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.equal(errors.length, 1, "a changing replacement without its rev is refused");
    assert.match(errors[0]!, /plan: the card is at rev 1; pass rev 1 to replace it/);
    assert.ok(results.some((text) => text.startsWith(`plan ${planId} rev 2 approved`)), "the named revision replaces it");
    assert.ok(results.some((text) => text === `plan ${planId} rev 2 unchanged; the card already says this`), "the same card needs no rev");
  });
});

test("held deliveries are queued: a second unrelated follow-up is kept, and the oldest match resumes first", OPTIONS, async () => {
  const DIALOG: PlanWriteInput = {
    title: "Fix the dialog",
    goal: "Fix the dialog color",
    inputs: ["the follow-up"],
    deliverables: [{ path: "packages/console/src/dialog.tsx", kind: "file" }],
    stop: "the dialog is fixed",
    criteria: [{ id: "C1", statement: "true passes", kind: "command", check: { cmd: ["true"] } }],
  };
  const DIALOG2: PlanWriteInput = { ...DIALOG, stop: "the dialog is fixed and reviewed" };
  let ref = "";
  let planId = "";
  let expectCreate = false;
  let ticket = "";
  let firstTrigger = true;
  let revision = 0;
  const exec = scripted((last) => (last.role === "toolResult" ? say("done") : call("report", { state: "ready", text: "done", evidence: "checked" })));
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      if (firstTrigger) {
        firstTrigger = false;
        ref = trigger.ref;
        expectCreate = true;
        return call("plan", CARD);
      }
      if (last.text.includes("write the plan")) {
        revision += 1;
        return call("plan", { ticketId: ticket, rev: revision, ...(revision === 1 ? DIALOG : DIALOG2) });
      }
      return say("done");
    }
    if (last.role === "toolResult" && expectCreate) {
      const found = planIdOf(last.text);
      if (found !== undefined) {
        planId = found;
        expectCreate = false;
        return call("create_ticket", { triggerRef: ref, brief: BRIEF, planId });
      }
    }
    const parsed = openedIn(last);
    if (parsed !== undefined && ticket === "") ticket = parsed.displayId;
    return say("done");
  });
  await withPivot({ main, exec, builtin: builtinHome(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.notEqual(planId, "");
    const id = ticketIdOf(SOURCE, first.triggerId, 0);
    const completed = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.status === "completed" ? view : undefined;
    }, "the ticket to complete");

    const a = await messenger.emit({ text: "Fix the dialog layout", inThread: completed.startThread });
    await probe.mainIdle();
    assert.deepEqual(await core.deliver({ ticketId: id, source: SOURCE, triggerId: a.triggerId }), { result: "held", ticketId: id, attached: false });
    const b = await messenger.emit({ text: "Fix the dialog color scheme", inThread: completed.startThread });
    await probe.mainIdle();
    assert.deepEqual(await core.deliver({ ticketId: id, source: SOURCE, triggerId: b.triggerId }), { result: "held", ticketId: id, attached: false });
    assert.equal((await core.read({ kind: "ticket", ticketId: id }))?.status, "attention");

    // One revision promises both messages; the oldest held one (layout) resumes, the newer (color) keeps its place.
    await messenger.emit({ text: "Please write the plan for the dialog", inThread: completed.startThread });
    await probe.mainIdle();
    await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.assignments === 2 ? view : undefined;
    }, "the first held Resume");
    await waitForValue(async () => (exec.calls.some((seen) => seen.text.includes("Fix the dialog layout")) ? true : undefined), "the oldest held message to be delivered");

    // The second Assignment ends; the newer held message is still waiting, so the Ticket reads attention.
    await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.status === "attention" && view.assignments === 2 ? view : undefined;
    }, "the second held message to keep the Ticket on attention");
    assert.ok(exec.calls.every((seen) => !seen.text.includes("color scheme")), "the newer message did not run yet");

    // A changed revision with the same goal resumes the message that is left.
    await messenger.emit({ text: "Please write the plan for the dialog again", inThread: completed.startThread });
    await probe.mainIdle();
    await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.assignments === 3 ? view : undefined;
    }, "the second held Resume");
    await waitForValue(async () => (exec.calls.some((seen) => seen.text.includes("color scheme")) ? true : undefined), "the newer held message to be delivered");
  });
});

test("an approval while the Assignment is open keeps the held message until that Assignment ends", OPTIONS, async () => {
  const DIALOG: PlanWriteInput = {
    title: "Fix the dialog",
    goal: "Fix the dialog",
    inputs: ["the follow-ups"],
    deliverables: [{ path: "packages/console/src/dialog.tsx", kind: "file" }],
    stop: "the dialog is fixed",
    criteria: [{ id: "C1", statement: "true passes", kind: "command", check: { cmd: ["true"] } }],
  };
  const second: PlanWriteInput = { ...DIALOG, stop: "the dialog is fixed and reviewed" };
  const third: PlanWriteInput = { ...DIALOG, stop: "the dialog is fixed, reviewed and merged" };
  let ref = "";
  let planId = "";
  let expectCreate = false;
  let ticket = "";
  let revision = 0;
  const hold = deferred();
  const exec = scripted(async (last) => {
    if (last.role === "toolResult") return say("done");
    // The first resumed Assignment stays open until the test releases it; the second held message must not preempt it.
    if (last.text.includes("Fix the dialog layout")) await hold.promise;
    return call("report", { state: "ready", text: "done", evidence: "checked" });
  });
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      if (last.text.includes("write the plan")) {
        revision += 1;
        return call("plan", { ticketId: ticket, rev: revision, ...(revision === 1 ? DIALOG : revision === 2 ? second : third) });
      }
      ref = trigger.ref;
      expectCreate = true;
      return call("plan", CARD);
    }
    if (last.role === "toolResult" && expectCreate) {
      const found = planIdOf(last.text);
      if (found !== undefined) {
        planId = found;
        expectCreate = false;
        return call("create_ticket", { triggerRef: ref, brief: BRIEF, planId });
      }
    }
    const parsed = openedIn(last);
    if (parsed !== undefined && ticket === "") ticket = parsed.displayId;
    return say("done");
  });
  await withPivot({ main, exec, builtin: builtinHome(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.notEqual(planId, "");
    const id = ticketIdOf(SOURCE, first.triggerId, 0);
    const completed = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.status === "completed" ? view : undefined;
    }, "the ticket to complete");

    const a = await messenger.emit({ text: "Fix the dialog layout", inThread: completed.startThread });
    await probe.mainIdle();
    assert.deepEqual(await core.deliver({ ticketId: id, source: SOURCE, triggerId: a.triggerId }), { result: "held", ticketId: id, attached: false });
    const b = await messenger.emit({ text: "Fix the dialog color scheme", inThread: completed.startThread });
    await probe.mainIdle();
    assert.deepEqual(await core.deliver({ ticketId: id, source: SOURCE, triggerId: b.triggerId }), { result: "held", ticketId: id, attached: false });

    // One revision promises both messages and opens Assignment 2; the Executor keeps it open.
    await messenger.emit({ text: "Please write the plan", inThread: completed.startThread });
    await probe.mainIdle();
    await waitForValue(async () => ((await core.read({ kind: "ticket", ticketId: id }))?.assignments === 2 ? true : undefined), "the resumed Assignment");
    await waitForValue(async () => (exec.calls.some((seen) => seen.text.includes("Fix the dialog layout")) ? true : undefined), "the held message to reach the open Assignment");

    // A second approval while that Assignment is open must not start a third period; the color message keeps its place.
    await messenger.emit({ text: "Please write the plan again", inThread: completed.startThread });
    await probe.mainIdle();
    await waitForValue(async () => ((await core.read({ kind: "ticket", ticketId: id }))?.plan?.rev === 3 ? true : undefined), "the revision to apply");
    assert.equal((await core.read({ kind: "ticket", ticketId: id }))?.assignments, 2, "no period was opened over the open Assignment");
    assert.ok(exec.calls.every((seen) => !seen.text.includes("color scheme")), "the held message did not preempt the open Assignment");

    // That Assignment ends; the held color message still waits for a revision that changes the card.
    hold.resolve();
    await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.status === "attention" && view.assignments === 2 ? view : undefined;
    }, "the Ticket to settle back to attention with the message held");
    await messenger.emit({ text: "Please write the plan once more", inThread: completed.startThread });
    await probe.mainIdle();
    await waitForValue(async () => ((await core.read({ kind: "ticket", ticketId: id }))?.assignments === 3 ? true : undefined), "the held message to resume after the Assignment ended");
    await waitForValue(async () => (exec.calls.some((seen) => seen.text.includes("color scheme")) ? true : undefined), "the second held message to be delivered");
  });
});

test("the approval and the held Resume it opens are one commit: a kill right after it leaves Assignment 2 started", OPTIONS, async () => {
  let ref = "";
  let planId = "";
  let expectCreate = false;
  let ticket = "";
  let firstTrigger = true;
  const exec = scripted((last) => (last.role === "toolResult" ? say("done") : call("report", { state: "ready", text: "done", evidence: "checked" })));
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      if (last.text.includes("write the plan")) return call("plan", { ticketId: ticket, rev: 1, ...SETTINGS_CARD });
      if (firstTrigger) {
        firstTrigger = false;
        ref = trigger.ref;
        expectCreate = true;
        return call("plan", CARD);
      }
      return say("done");
    }
    if (last.role === "toolResult" && expectCreate) {
      const found = planIdOf(last.text);
      if (found !== undefined) {
        planId = found;
        expectCreate = false;
        return call("create_ticket", { triggerRef: ref, brief: BRIEF, planId });
      }
    }
    const parsed = openedIn(last);
    if (parsed !== undefined && ticket === "") ticket = parsed.displayId;
    return say("done");
  });
  const config = { main, exec, builtin: builtinHome(), planApproval: "off", ...GATED } as const;
  const base = new MemoryStorage();
  const crash = crashAt("plan.after-commit", 1);
  await withPivot({ ...config, storage: crash.wrap(base), testHooks: crash.hooks }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.notEqual(planId, "");
    const id = ticketIdOf(SOURCE, first.triggerId, 0);
    const completed = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.status === "completed" ? view : undefined;
    }, "the ticket to complete");
    const follow = await messenger.emit({ text: "Fix the dialog", inThread: completed.startThread });
    await probe.mainIdle();
    assert.deepEqual(await core.deliver({ ticketId: id, source: SOURCE, triggerId: follow.triggerId }), { result: "held", ticketId: id, attached: false });
    // Main's revision is approved by the mode itself; the kill lands right after that commit.
    await messenger.emit({ text: "Please write the plan", inThread: completed.startThread });
    await probe.mainIdle().catch(() => undefined);
    await crash.hit;
  });
  await withPivot({ ...config, storage: shield(base) }, async ({ core }) => {
    const id = await ticketIdAfter(core);
    const view = await waitForValue(async () => {
      const seen = await core.read({ kind: "ticket", ticketId: id });
      return seen?.assignments === 2 ? seen : undefined;
    }, "Assignment 2 committed with the approval");
    assert.equal(view.plan?.rev, 2);
    await waitForValue(async () => (exec.calls.some((seen) => seen.text.includes("Fix the dialog")) ? true : undefined), "the held message to run after the restart");
  });
});

test("a person's approval consumes the held Resume in its commit: a kill right after it leaves Assignment 2 started", OPTIONS, async () => {
  let planId = "";
  let ticketId = "";
  const exec = scripted((last) => (last.role === "toolResult" ? say("done") : call("report", { state: "ready", text: "done", evidence: "checked" })));
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      const write = /write the plan for (\S+)/.exec(last.text);
      if (write) return call("plan", { ticketId: write[1]!, rev: 1, ...SETTINGS_CARD });
      return call("plan", CARD);
    }
    if (last.role === "toolResult") {
      const found = planIdOf(last.text);
      if (found !== undefined && planId === "") planId = found;
    }
    return say("done");
  });
  const config = { main, exec, builtin: builtinHome(), planApproval: "on", ...GATED } as const;
  const base = new MemoryStorage();
  const crash = crashAt("planDecision.after-commit", 2);
  await withPivot({ ...config, storage: crash.wrap(base), testHooks: crash.hooks }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.notEqual(planId, "");
    // A person approves the standalone plan at the create gate, then the Ticket opens from it.
    await core.planDecision({ source: "plan", id: planId, rev: 1, decision: "approve" });
    const created = await core.createTicket({ source: SOURCE, triggerId: first.triggerId, brief: BRIEF, planId });
    ticketId = created.ticketId;
    const completed = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId });
      return view?.status === "completed" ? view : undefined;
    }, "the ticket to complete");
    const follow = await messenger.emit({ text: "Fix the dialog", inThread: completed.startThread });
    await probe.mainIdle();
    assert.deepEqual(await core.deliver({ ticketId, source: SOURCE, triggerId: follow.triggerId }), { result: "held", ticketId, attached: false });
    // Main proposes the revision; approval is on, so a person decides it, and the kill lands right after that commit.
    await messenger.emit({ text: `Please write the plan for ${ticketId}`, inThread: completed.startThread });
    await probe.mainIdle();
    await waitForValue(async () => ((await core.read({ kind: "ticket", ticketId }))?.planProposal?.rev === 2 ? true : undefined), "the revision to wait for a person");
    await core.planDecision({ source: "ticket", id: ticketId, rev: 2, decision: "approve" }).catch(() => undefined);
    await crash.hit;
  });
  await withPivot({ ...config, storage: shield(base) }, async ({ core }) => {
    const view = await waitForValue(async () => {
      const seen = await core.read({ kind: "ticket", ticketId });
      return seen?.assignments === 2 ? seen : undefined;
    }, "Assignment 2 committed with the person's approval");
    assert.equal(view.plan?.rev, 2);
    assert.equal(view.planProposal, undefined);
    await waitForValue(async () => (exec.calls.some((seen) => seen.text.includes("Fix the dialog")) ? true : undefined), "the held message to run after the restart");
  });
});

test("the Executor reads the effective card at its Assignment start, checks included", OPTIONS, async () => {
  let ref = "";
  let planId = "";
  let expectCreate = false;
  // The card the Executor reads carries the check arguments verbatim; the default card passes its judgement, so this
  // one keeps the pnpm command for the rendering assertion.
  const rendered = withCard({ criteria: [{ id: "C1", statement: "the static checks pass", kind: "command", check: { cmd: ["pnpm", "run", "check:static"] } }] });
  const exec = scripted((last) => (last.role === "toolResult" ? say("done") : say("started")));
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      ref = trigger.ref;
      expectCreate = true;
      return call("plan", rendered);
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
  await withPivot({ main, exec, builtin: builtinHome(), planApproval: "off", ...GATED }, async ({ messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.notEqual(planId, "");
    await waitForValue(async () => (exec.calls.length > 0 ? true : undefined), "the Assignment to reach the Executor");
    const input = exec.calls[0]!.text;
    assert.match(input, /Your plan \(rev 1 approved; what completion is measured against\):/);
    assert.ok(input.includes("goal: Remove the Workspace sidebar from the console"));
    assert.ok(input.includes('check: {"cmd":["pnpm","run","check:static"]}'), "the criterion's check arguments reach the Executor");
  });
});

test("a person's decision names the revision the screen showed; a moved or decided card refuses it", OPTIONS, async () => {
  let planId = "";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      const weaken = /weaken (\S+)/.exec(last.text);
      if (weaken) return call("plan", { ticketId: weaken[1]!, rev: 1, ...WEAKER });
      return call("plan", CARD);
    }
    if (last.role === "toolResult") {
      const found = planIdOf(last.text);
      if (found !== undefined && planId === "") planId = found;
    }
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), planApproval: "on", ...GATED }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const pending = await core.read({ kind: "plans" });
    assert.equal(pending.length, 1);
    const shown = pending[0]!.rev;
    // A card that moved past the revision on screen is not the one the person decided.
    await assert.rejects(
      core.planDecision({ source: "plan", id: planId, rev: shown + 1, decision: "approve" }),
      (error: unknown) => error instanceof CoreError && /the plan is at rev/.test(error.message),
    );
    assert.deepEqual(await core.planDecision({ source: "plan", id: planId, rev: shown, decision: "approve" }), { planId, rev: shown, state: "approved" });
    // The same request again is about a card that is already decided.
    await assert.rejects(
      core.planDecision({ source: "plan", id: planId, rev: shown, decision: "approve" }),
      (error: unknown) => error instanceof CoreError && /only a proposed card can be decided/.test(error.message),
    );

    const created = await core.createTicket({ source: SOURCE, triggerId: first.triggerId, brief: BRIEF, planId });
    const id = created.ticketId;
    await messenger.emit({ text: `weaken ${id}` });
    await probe.mainIdle();
    await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.planProposal?.rev === 2 ? view : undefined;
    }, "the weakening proposal");
    await assert.rejects(
      core.planDecision({ source: "ticket", id, rev: 3, decision: "approve" }),
      (error: unknown) => error instanceof CoreError && /the proposal is at rev 2; the decision named rev 3/.test(error.message),
    );
    assert.deepEqual(await core.planDecision({ source: "ticket", id, rev: 2, decision: "approve" }), { planId: id, rev: 2, state: "approved" });
    await assert.rejects(
      core.planDecision({ source: "ticket", id, rev: 2, decision: "approve" }),
      (error: unknown) => error instanceof CoreError && /has no proposed card/.test(error.message),
    );
    assert.equal((await core.read({ kind: "ticket", ticketId: id }))?.plan?.rev, 2);
  });
});

test("a rejected revision's number is never reused: the next revision is allocated after the ledger", OPTIONS, async () => {
  let ref = "";
  let planId = "";
  let expectCreate = false;
  let ticket = "";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      if (last.text.includes("weaken it")) return call("plan", { ticketId: ticket, rev: 1, ...WEAKER });
      ref = trigger.ref;
      expectCreate = true;
      return call("plan", CARD);
    }
    if (last.role === "toolResult" && expectCreate) {
      const found = planIdOf(last.text);
      if (found !== undefined) {
        planId = found;
        expectCreate = false;
        return call("create_ticket", { triggerRef: ref, brief: BRIEF, planId });
      }
    }
    const parsed = openedIn(last);
    if (parsed !== undefined && ticket === "") ticket = parsed.displayId;
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const id = await ticketIdAfter(core);
    const thread = (await core.read({ kind: "ticket", ticketId: id }))!.startThread;
    await messenger.emit({ text: "weaken it", inThread: thread });
    await probe.mainIdle();
    await waitForValue(async () => ((await core.read({ kind: "ticket", ticketId: id }))?.planProposal?.rev === 2 ? true : undefined), "the first proposal");
    assert.equal((await core.planDecision({ source: "ticket", id, rev: 2, decision: "reject" })).state, "rejected");
    assert.equal((await core.read({ kind: "ticket", ticketId: id }))?.planProposal, undefined);
    // The rejected revision 2 is gone from the record; the next write is revision 3, not 2 again.
    await messenger.emit({ text: "weaken it again", inThread: thread });
    await probe.mainIdle();
    await waitForValue(async () => ((await core.read({ kind: "ticket", ticketId: id }))?.planProposal?.rev === 3 ? true : undefined), "the second proposal to take a fresh revision");
    await assert.rejects(core.planDecision({ source: "ticket", id, rev: 2, decision: "approve" }), (error: unknown) => error instanceof CoreError && /the proposal is at rev 3; the decision named rev 2/.test(error.message));
    assert.equal((await core.planDecision({ source: "ticket", id, rev: 3, decision: "approve" })).state, "approved");
    assert.equal((await core.read({ kind: "ticket", ticketId: id }))?.plan?.rev, 3);
  });
});

test("an unmet required criterion rejects the ready Report and returns its id and reason to the Executor", OPTIONS, async () => {
  const workRoot = mkdtempSync(join(tmpdir(), "pivot-plan-judge-"));
  const home = { workRoot, agentHome: mkdtempSync(join(tmpdir(), "pivot-plan-judge-home-")) };
  let ticket = "";
  // The command fails on the first run (no attempts file yet) and passes on the second: the same Assignment's card, judged
  // again after the Executor was told why.
  const exec = scripted((last) => {
    if (last.role === "toolResult") {
      // The same summary and evidence as the rejected attempt: a rejected Ready is not an accepted Report, so this must
      // be judged again rather than ignored as a repeat.
      if (last.text.includes("report rejected")) return call("report", { state: "ready", text: "done", evidence: "checked" });
      return say("done");
    }
    return call("report", { state: "ready", text: "done", evidence: "checked" });
  });
  const card: PlanWriteInput = {
    ...CARD,
    criteria: [
      { id: "C1", statement: "true passes", kind: "command", check: { cmd: ["true"] } },
      { id: "C2", statement: "the second run passes", kind: "command", check: { cmd: ["sh", "-c", "n=$(cat attempts 2>/dev/null || echo 0); echo $((n+1)) > attempts; test $n -ge 1"] } },
      { id: "C3", statement: "a person checks", kind: "owner", check: { evidence: "a screenshot" }, required: false },
    ],
  };
  let ref = "";
  let planId = "";
  let expectCreate = false;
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
    const parsed = openedIn(last);
    if (parsed !== undefined && ticket === "") ticket = parsed.displayId;
    return say("done");
  });
  await withPivot({ main, exec, builtin: home, planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const id = ticketIdOf(SOURCE, first.triggerId, 0);
    await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.assignments === 1 ? view : undefined;
    }, "the Assignment to start");
    const told = await waitForValue(async () => exec.calls.map((message) => message.text).find((text) => text.includes("report rejected")), "the rejection to reach the Executor");
    assert.match(told, /C2 \(the second run passes\): exit 1, expected 0/);
    assert.match(told, /report ready again/);
    const completed = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.outcome !== undefined ? view : undefined;
    }, "the ticket to complete");
    assert.deepEqual(completed.outcome?.unchecked, [{ id: "C3", text: "a person checks", detail: "an owner criterion waits for a person" }]);
    assert.deepEqual(completed.planJudgements?.["1"]?.results?.C2, { status: "met" });
  });
});

test("a rejected Ready leaves a person's open question open", OPTIONS, async () => {
  const home = { workRoot: mkdtempSync(join(tmpdir(), "pivot-plan-open-question-")), agentHome: mkdtempSync(join(tmpdir(), "pivot-plan-open-question-home-")) };
  const card: PlanWriteInput = {
    ...CARD,
    criteria: [{ id: "C1", statement: "false fails", kind: "command", check: { cmd: ["false"] } }],
  };
  // A blocking question first; the Ready that fails must not withdraw it (only an accepted ending Report closes the
  // period's questions).
  const exec = scripted((last) => {
    if (last.role === "toolResult") {
      if (last.text.includes("report rejected")) return say("done");
      return call("report", { state: "ready", text: "done", evidence: "checked" });
    }
    return call("report", { state: "blocked", text: "which color?", question: "Which color should the dialog be?" });
  });
  const main = sideScripts(card).main;
  await withPivot({ main, exec, builtin: home, planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const id = ticketIdOf(SOURCE, first.triggerId, 0);
    const refused = await waitForValue(async () => exec.calls.map((message) => message.text).find((text) => text.includes("report rejected")), "the rejection to reach the Executor");
    assert.match(refused, /C1 \(false fails\): exit 1, expected 0/);
    const view = await core.read({ kind: "ticket", ticketId: id });
    assert.equal(view?.stage, "open");
    assert.equal(view?.questions.length, 1, "the person's unanswered question stayed open");
    assert.equal(view?.questions[0]?.text, "Which color should the dialog be?");
  });
});

test("a pending criterion marks the completion unchecked and does not block it", OPTIONS, async () => {
  const home = { workRoot: mkdtempSync(join(tmpdir(), "pivot-plan-pending-")), agentHome: mkdtempSync(join(tmpdir(), "pivot-plan-pending-home-")) };
  const card: PlanWriteInput = {
    ...CARD,
    criteria: [
      { id: "C1", statement: "true passes", kind: "command", check: { cmd: ["true"] } },
      // A command the core cannot start stays pending: the completion records it as unchecked rather than failing it.
      { id: "C2", statement: "the tool runs", kind: "command", check: { cmd: ["definitely-not-a-command-pivot-xyz"] } },
    ],
  };
  const { main, exec } = sideScripts(card);
  await withPivot({ main, exec, builtin: home, planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const id = ticketIdOf(SOURCE, first.triggerId, 0);
    const completed = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.outcome !== undefined ? view : undefined;
    }, "the ticket to complete");
    assert.equal(completed.outcome?.unchecked?.[0]?.id, "C2");
    assert.match(completed.outcome?.unchecked?.[0]?.detail ?? "", /ENOENT|not found|spawn/);
  });
});

test("a ready Report that fails again after its one return goes to the Inbox", OPTIONS, async () => {
  const home = { workRoot: mkdtempSync(join(tmpdir(), "pivot-plan-cap-")), agentHome: mkdtempSync(join(tmpdir(), "pivot-plan-cap-home-")) };
  const card: PlanWriteInput = {
    ...CARD,
    criteria: [{ id: "C1", statement: "false fails", kind: "command", check: { cmd: ["false"] } }],
  };
  // The Executor reports ready again after each return: with the default planRetryLimit 2 the third failing attempt
  // opens the blocking Inbox question.
  const exec = scripted((last) => {
    if (last.role !== "toolResult") return call("report", { state: "ready", text: "done", evidence: "checked" });
    if (last.text.includes("Inbox")) return say("done");
    if (last.text.includes("report rejected")) return call("report", { state: "ready", text: "done again", evidence: "checked" });
    return say("done");
  });
  const main = sideScripts(card).main;
  await withPivot({ main, exec, builtin: home, planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const id = ticketIdOf(SOURCE, first.triggerId, 0);
    const blocked = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.status === "blocked" ? view : undefined;
    }, "the Inbox question");
    assert.match(blocked.questions[0]?.text ?? "", /C1 \(false fails\): exit 1, expected 0/);
    assert.equal(blocked.stage, "open");
    assert.equal(blocked.outcome, undefined);
  });
});

test("the gate off completes a Ready with an unmet criterion and marks it unverified", OPTIONS, async () => {
  const home = builtinHome();
  const card: PlanWriteInput = {
    ...CARD,
    criteria: [
      { id: "C1", statement: "true passes", kind: "command", check: { cmd: ["true"] } },
      { id: "C2", statement: "false fails", kind: "command", check: { cmd: ["false"] } },
      { id: "C3", statement: "a person checks", kind: "owner", check: { evidence: "a screenshot" }, required: false },
    ],
  };
  const { main, exec } = sideScripts(card);
  await withPivot({ main, exec, builtin: home, planApproval: "off", ...GATED, planGate: "off" }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    const id = ticketIdOf(SOURCE, first.triggerId, 0);
    await probe.mainIdle();
    const done = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.outcome !== undefined ? view : undefined;
    }, "the ticket to complete in recording mode");
    assert.equal(done.stage, "completed");
    // The judgement ran and is recorded: the card, the ledger and the result all keep the verdict.
    assert.deepEqual(done.plan?.criteria.map((criterion) => [criterion.id, criterion.status]), [["C1", "met"], ["C2", "unmet"], ["C3", "pending"]]);
    assert.equal(done.planJudgements?.["1"]?.status, "done");
    assert.deepEqual(done.outcome?.unverified, [{ id: "C2", text: "false fails", detail: "exit 1, expected 0" }]);
    assert.deepEqual(done.outcome?.unchecked, [{ id: "C3", text: "a person checks", detail: "an owner criterion waits for a person" }]);
    // The completion relay names what failed, so neither Main nor a person reads it as verified.
    const relayed = await waitForValue(async () => main.calls.map((message) => message.text).find((text) => text.includes("unverified (failed criteria: C2 — exit 1, expected 0)")), "the unverified line in the completion relay");
    assert.match(relayed, /state: ready/);
  });
});

test("a reopen does not apply the same rejection twice", OPTIONS, async () => {
  const home = builtinHome();
  const card: PlanWriteInput = {
    ...CARD,
    criteria: [{ id: "C1", statement: "false fails", kind: "command", check: { cmd: ["false"] } }],
  };
  const { main, exec } = sideScripts(card);
  const config = { main, exec, builtin: home, planApproval: "off", ...GATED } as const;
  const base = new MemoryStorage();
  let id = "";
  await withPivot({ ...config, storage: shield(base) }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    id = ticketIdOf(SOURCE, first.triggerId, 0);
    await probe.mainIdle();
    await waitForValue(async () => exec.calls.map((message) => message.text).find((text) => text.includes("report rejected")), "the first rejection");
    const open = await core.read({ kind: "ticket", ticketId: id });
    assert.equal(open?.stage, "open");
    assert.deepEqual(open?.questions, []);
  });
  // The reopen reschedules the settled verdict's continuation. The rejection this attempt already has must stand: no
  // second return consumed, no Inbox question opened.
  await withPivot({ ...config, storage: shield(base) }, async ({ core }) => {
    // The reconcile's continuation is a background pass; give its commit time to land before reading.
    await new Promise((resolve) => setTimeout(resolve, 250));
    const reopened = await core.read({ kind: "ticket", ticketId: id });
    assert.equal(reopened?.stage, "open");
    assert.deepEqual(reopened?.questions, [], "the reopen opened no Inbox question");
    assert.notEqual(reopened?.status, "blocked");
    // The reopen consumed nothing: the first fresh attempt is still a return, the second (past the limit) escalates.
    const returned = await core.report({ ticketId: id, state: "ready", text: "done again", evidence: "checked" });
    assert.equal(returned.result, "rejected");
    assert.equal((returned as { retry?: string }).retry, "returned");
    const escalated = await core.report({ ticketId: id, state: "ready", text: "done once more", evidence: "checked" });
    assert.equal(escalated.result, "rejected");
    assert.equal((escalated as { retry?: string }).retry, "escalated");
    const blocked = await core.read({ kind: "ticket", ticketId: id });
    assert.equal(blocked?.status, "blocked");
    assert.equal(blocked?.questions.length, 1);
  });
});

test("a Stop decided while the checks run wins over the completion", OPTIONS, async () => {
  const home = builtinHome();
  const slow: PlanWriteInput = {
    ...CARD,
    criteria: [{ id: "C1", statement: "records after a pause", kind: "command", check: { cmd: ["sh", "-c", "sleep 0.4"] } }],
  };
  const { main } = sideScripts(slow);
  // The Executor's run ends on an idle Report (a reported state), so the built-in self-check finds nothing to fail; the
  // test's own Ready is what the Stop races.
  const exec = scripted((last) => (last.role === "toolResult" ? say("done") : call("report", { state: "idle", text: "waiting" })));
  await withPivot({ main, exec, builtin: home, planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    const id = ticketIdOf(SOURCE, first.triggerId, 0);
    await probe.mainIdle();
    await waitForValue(async () => (exec.calls.length > 0 ? true : undefined), "the Assignment to reach the Executor");
    const reported = core.report({ ticketId: id, state: "ready", text: "done", evidence: "checked" });
    // The criterion is still sleeping when the Stop is recorded: its accept commit must see `stopping` and record nothing.
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal((await core.stop({ ticketId: id })).result, "stopped");
    const verdict = await reported;
    assert.equal(verdict.result, "ignored");
    const view = await core.read({ kind: "ticket", ticketId: id });
    assert.equal(view?.status, "stopped");
    assert.deepEqual(view?.questions, []);
    assert.equal(main.calls.filter((message) => message.text.includes("[report ticket") && message.text.includes("state: ready")).length, 0, "nothing reached Main for the stopped period");
  });
});

test("a waived criterion never blocks the completion", () => {
  const results = { C1: { status: "waived" as const }, C2: { status: "met" as const } };
  const { unmet, unchecked } = verdictOf(
    [
      { id: "C1", statement: "a person waived it", kind: "owner", check: { evidence: "words" }, required: true, status: "pending" },
      { id: "C2", statement: "true passes", kind: "command", check: { cmd: ["true"] }, required: true, status: "pending" },
    ],
    results,
  );
  assert.deepEqual(unmet, []);
  assert.deepEqual(unchecked, []);
});

test("a ready Report is judged against the card its Assignment started with, not a revision approved while it ran", OPTIONS, async () => {
  const workRoot = mkdtempSync(join(tmpdir(), "pivot-plan-binding-"));
  const home = { workRoot, agentHome: mkdtempSync(join(tmpdir(), "pivot-plan-binding-home-")) };
  const reportGate = deferred();
  const exec = scripted(async (last) => {
    if (last.role === "toolResult") return say("done");
    await reportGate.promise;
    return call("report", { state: "ready", text: "done", evidence: "checked" });
  });
  const first: PlanWriteInput = {
    ...CARD,
    criteria: [{ id: "C1", statement: "true passes", kind: "command", check: { cmd: ["true"] } }],
  };
  const second: PlanWriteInput = {
    ...CARD,
    criteria: [...first.criteria, { id: "C2", statement: "false fails", kind: "command", check: { cmd: ["false"] } }],
  };
  let ref = "";
  let planId = "";
  let expectCreate = false;
  let ticket = "";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      if (last.text.includes("add a criterion")) return call("plan", { ticketId: ticket, rev: 1, ...second });
      ref = trigger.ref;
      expectCreate = true;
      return call("plan", first);
    }
    if (last.role === "toolResult" && expectCreate) {
      const found = planIdOf(last.text);
      if (found !== undefined) {
        planId = found;
        expectCreate = false;
        return call("create_ticket", { triggerRef: ref, brief: BRIEF, planId });
      }
    }
    const parsed = openedIn(last);
    if (parsed !== undefined && ticket === "") ticket = parsed.displayId;
    return say("done");
  });
  await withPivot({ main, exec, builtin: home, planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    const started = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const id = ticketIdOf(SOURCE, started.triggerId, 0);
    await waitForValue(async () => ((await core.read({ kind: "ticket", ticketId: id }))?.assignments === 1 ? true : undefined), "the Assignment to start");
    // A stronger revision lands while the Assignment runs; it reaches the next Assignment, not this one's judgement.
    await messenger.emit({ text: "add a criterion while the Assignment runs", inThread: (await core.read({ kind: "ticket", ticketId: id }))!.startThread });
    await probe.mainIdle();
    await waitForValue(async () => ((await core.read({ kind: "ticket", ticketId: id }))?.plan?.rev === 2 ? true : undefined), "the revision to apply");
    reportGate.resolve();
    const judged = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.planJudgements?.["1"]?.status === "done" ? view : undefined;
    }, "the Assignment's own judgement");
    assert.equal(judged.plan?.rev, 2);
    assert.deepEqual(judged.plan?.criteria.map((criterion) => criterion.status), ["pending", "pending"], "the newer card was not judged by the old Assignment");
    assert.equal(judged.planJudgements?.["1"]?.rev, 1);
    assert.deepEqual(judged.planJudgements?.["1"]?.results, { C1: { status: "met" } });
  });
});

test("a command criterion that cannot run stays pending with its reason, never failed", async () => {
  const noDir = await judgeCheck({ cmd: ["true"] }, undefined);
  assert.equal(noDir.status, "pending");
  assert.match(noDir.detail ?? "", /working directory/);
  const missing = await judgeCheck({ cmd: ["pivot-command-that-does-not-exist"] }, tmpdir());
  assert.equal(missing.status, "pending");
  assert.notEqual(missing.detail, undefined);
  const savedPath = process.env.PATH;
  process.env.PATH = "/pivot-no-tools-here";
  try {
    const noGh = await judgeCheck({ pr: 1 } as PlanCheck, tmpdir());
    assert.equal(noGh.status, "pending");
    assert.notEqual(noGh.detail, undefined);
  } finally {
    process.env.PATH = savedPath;
  }
  const killed = await judgeCheck({ cmd: ["sleep", "5"] }, tmpdir(), 50);
  assert.equal(killed.status, "pending");
  assert.match(killed.detail ?? "", /killed/);
});

test("a proposed card change does not affect the ready Report's judgement", OPTIONS, async () => {
  const workRoot = mkdtempSync(join(tmpdir(), "pivot-plan-proposal-"));
  const home = { workRoot, agentHome: mkdtempSync(join(tmpdir(), "pivot-plan-proposal-home-")) };
  const reportGate = deferred();
  const exec = scripted(async (last) => {
    if (last.role === "toolResult") return say("done");
    await reportGate.promise;
    return call("report", { state: "ready", text: "done", evidence: "checked" });
  });
  const effective: PlanWriteInput = {
    ...CARD,
    criteria: [{ id: "C1", statement: "true passes", kind: "command", check: { cmd: ["true"] } }],
  };
  // A changed command is a weakening, so approval off still only proposes it.
  const weaker: PlanWriteInput = {
    ...CARD,
    criteria: [{ id: "C1", statement: "false fails", kind: "command", check: { cmd: ["false"] } }],
  };
  let ref = "";
  let planId = "";
  let expectCreate = false;
  let ticket = "";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      if (last.text.includes("weaken it")) return call("plan", { ticketId: ticket, rev: 1, ...weaker });
      ref = trigger.ref;
      expectCreate = true;
      return call("plan", effective);
    }
    if (last.role === "toolResult" && expectCreate) {
      const found = planIdOf(last.text);
      if (found !== undefined) {
        planId = found;
        expectCreate = false;
        return call("create_ticket", { triggerRef: ref, brief: BRIEF, planId });
      }
    }
    const parsed = openedIn(last);
    if (parsed !== undefined && ticket === "") ticket = parsed.displayId;
    return say("done");
  });
  await withPivot({ main, exec, builtin: home, planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    const started = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const id = ticketIdOf(SOURCE, started.triggerId, 0);
    await waitForValue(async () => ((await core.read({ kind: "ticket", ticketId: id }))?.assignments === 1 ? true : undefined), "the Assignment to start");
    await messenger.emit({ text: "weaken it while the Assignment runs", inThread: (await core.read({ kind: "ticket", ticketId: id }))!.startThread });
    await probe.mainIdle();
    await waitForValue(async () => ((await core.read({ kind: "ticket", ticketId: id }))?.planProposal?.rev === 2 ? true : undefined), "the weaker revision to wait for a person");
    reportGate.resolve();
    const judged = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.planJudgements?.["1"]?.status === "done" ? view : undefined;
    }, "the judgement of the effective card");
    assert.equal(judged.plan?.rev, 1, "the proposal never became the card");
    assert.deepEqual(judged.plan?.criteria.map((criterion) => [criterion.id, criterion.status]), [["C1", "met"]], "the effective card was judged");
    assert.equal(judged.planProposal?.state, "proposed");
    assert.deepEqual(judged.planProposal?.criteria.map((criterion) => criterion.status), ["pending"], "the proposal took no status");
  });
});

test("an artifact criterion evaluates every declared condition and a pending one is not a pass", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-judge-conditions-"));
  writeFileSync(join(dir, "note.txt"), "the note\n");
  const hash = createHash("sha256").update("the note\n").digest("hex");
  assert.equal((await judgeCheck({ path: "note.txt" }, dir)).status, "met");
  assert.equal((await judgeCheck({ path: "missing.txt" }, dir)).status, "unmet");
  assert.equal((await judgeCheck({ path: "note.txt", sha256: hash }, dir)).status, "met");
  assert.equal((await judgeCheck({ path: "note.txt", sha256: "0".repeat(64) }, dir)).status, "unmet");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const stand = (state: string): void => writeFileSync(join(bin, "gh"), `#!/bin/sh\nprintf ${state}\n`, { mode: 0o755 });
  const saved = process.env.PATH;
  try {
    stand("OPEN");
    process.env.PATH = bin;
    assert.equal((await judgeCheck({ pr: 7 }, dir)).status, "met");
    assert.equal((await judgeCheck({ path: "note.txt", pr: 7 }, dir)).status, "met", "both conditions met");
    // A failing condition is not excused by one that meets.
    assert.equal((await judgeCheck({ path: "missing.txt", pr: 7 }, dir)).status, "unmet");
    stand("CLOSED");
    assert.equal((await judgeCheck({ path: "note.txt", pr: 7 }, dir)).status, "unmet");
    // A condition that cannot be checked keeps the whole criterion pending, never a pass.
    process.env.PATH = join(dir, "no-tools");
    assert.equal((await judgeCheck({ path: "note.txt", pr: 7 }, dir)).status, "pending");
    assert.equal((await judgeCheck({ pr: 7 }, dir)).status, "pending");
  } finally {
    process.env.PATH = saved;
  }
});

test("a command criterion matches the pattern over the stream, not the truncated preview", async () => {
  const matcher = streamMatcher("NEEDLE");
  matcher.push("xxNEED");
  assert.equal(matcher.matched(), false);
  matcher.push("LExx");
  assert.equal(matcher.matched(), true, "a marker split across chunks is found");
  const verbose = await judgeCheck({ cmd: ["node", "-e", "process.stdout.write('x'.repeat(5000) + 'MARK')"], pattern: "MARK" }, tmpdir());
  assert.equal(verbose.status, "met", "a marker printed after the preview still counts");
});

const SIDE_EFFECT = (): PlanWriteInput => ({
  ...CARD,
  criteria: [{ id: "C1", statement: "records the run", kind: "command", check: { cmd: ["sh", "-c", "printf x >> ran.txt"] } }],
});

function sideScripts(card: PlanWriteInput) {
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

test("a judgement request a crash left unclaimed runs once after the restart", OPTIONS, async () => {
  const home = builtinHome();
  const { main, exec } = sideScripts(SIDE_EFFECT());
  const config = { main, exec, builtin: home, planApproval: "off", ...GATED } as const;
  const base = new MemoryStorage();
  const crash = crashAt("report.after-request", 1);
  await withPivot({ ...config, storage: crash.wrap(base), testHooks: crash.hooks }, async ({ messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle().catch(() => undefined);
    await crash.hit;
  });
  await withPivot({ ...config, storage: shield(base) }, async ({ core }) => {
    const id = await ticketIdAfter(core);
    const view = await waitForValue(async () => {
      const seen = await core.read({ kind: "ticket", ticketId: id });
      return seen?.planJudgements?.["1"]?.status === "done" ? seen : undefined;
    }, "the recovered judgement");
    assert.deepEqual(view.planJudgements?.["1"]?.results, { C1: { status: "met" } });
    assert.equal(readFileSync(join(home.workRoot, id, "ran.txt"), "utf8"), "x", "the command ran exactly once");
  });
});

test("a completion a crash left unfinished finishes once, with its relay, on reopen", OPTIONS, async () => {
  const home = builtinHome();
  const passing: PlanWriteInput = { ...CARD, criteria: [{ id: "C1", statement: "records the run", kind: "command", check: { cmd: ["sh", "-c", "printf x >> ran.txt"] } }] };
  const { main, exec } = sideScripts(passing);
  const config = { main, exec, builtin: home, planApproval: "off", ...GATED } as const;
  const base = new MemoryStorage();
  const crash = crashAt("report.after-request", 1);
  await withPivot({ ...config, storage: crash.wrap(base), testHooks: crash.hooks }, async ({ messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle().catch(() => undefined);
    await crash.hit;
  });
  const callsBefore = exec.calls.length;
  await withPivot({ ...config, storage: shield(base) }, async ({ core }) => {
    const id = await ticketIdAfter(core);
    // The crash left the request recorded and the Report stored, with no result: the boot reconcile runs the request and
    // the completion continuation records the result and relays it, from storage, exactly once.
    const done = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId: id });
      return view?.outcome !== undefined ? view : undefined;
    }, "the recovered completion");
    assert.equal(done.stage, "completed");
    assert.deepEqual(done.planJudgements?.["1"]?.results, { C1: { status: "met" } });
    const relayed = await waitForValue(async () => {
      const seen = main.calls.filter((message) => message.text.includes("[report ticket") && message.text.includes("state: ready"));
      return seen.length === 1 ? seen : undefined;
    }, "the completion relay to reach Main once");
    assert.equal(relayed.length, 1);
    assert.equal(readFileSync(join(home.workRoot, id, "ran.txt"), "utf8"), "x", "the criterion ran exactly once");
  });
  // The cut-off Executor turn may be resubmitted once (exec.after-submit's rule); the completion is what must not repeat.
  assert.ok(exec.calls.length - callsBefore <= 1, `the Executor ran ${exec.calls.length - callsBefore} extra calls`);
});

test("a judgement a crash interrupted is recorded with its reason and never re-runs its command", OPTIONS, async () => {
  const home = builtinHome();
  const { main, exec } = sideScripts(SIDE_EFFECT());
  const config = { main, exec, builtin: home, planApproval: "off", ...GATED } as const;
  const base = new MemoryStorage();
  const crash = crashAt("judge.after-run", 1);
  await withPivot({ ...config, storage: crash.wrap(base), testHooks: crash.hooks }, async ({ messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle().catch(() => undefined);
    await crash.hit;
  });
  await withPivot({ ...config, storage: shield(base) }, async ({ core }) => {
    const id = await ticketIdAfter(core);
    const view = await waitForValue(async () => {
      const seen = await core.read({ kind: "ticket", ticketId: id });
      return seen?.planJudgements?.["1"]?.status === "interrupted" ? seen : undefined;
    }, "the interrupted judgement");
    assert.match(view.planJudgements?.["1"]?.detail ?? "", /not repeated/);
    assert.equal(readFileSync(join(home.workRoot, id, "ran.txt"), "utf8"), "x", "the side-effecting command did not run again");
  });
});

test("contract: a claim keeps the request's own working directory and never takes the record's later one", () => {
  const older: PlanJudgement = { assignment: 1, rev: 1, taskId: 1, at: 0, criteria: [], status: "requested", workingDir: "/work/assignment-1" };
  const newer: PlanJudgement = { ...older, assignment: 2, workingDir: "/work/assignment-2" };
  const claimed = claimOf({ planJudgements: { "1": older, "2": newer } });
  assert.equal(claimed?.assignment, 1);
  assert.equal(claimed?.workingDir, "/work/assignment-1", "the oldest request keeps its own directory");
  assert.equal(claimed?.status, "running");
});

test("a judgement whose working directory is gone stays pending and is not run elsewhere", async () => {
  const gone = join(tmpdir(), "pivot-judge-directory-that-is-not-there");
  const command = await judgeCheck({ cmd: ["true"] }, gone);
  assert.equal(command.status, "pending");
  assert.equal(command.detail, "the working directory is gone");
  const artifact = await judgeCheck({ path: "note.txt" }, gone);
  assert.equal(artifact.status, "pending", "a missing evidence directory is not an unmet path");
  const pull = await judgeCheck({ pr: 7 }, gone);
  assert.equal(pull.status, "pending", "a PR check never falls back to the host's directory");
});

test("contract: a PR check is scoped to the Assignment's directory and never inherits the host's", async () => {
  const gone = join(tmpdir(), "pivot-judge-pr-without-a-directory");
  const pull = await judgeCheck({ pr: 7 }, gone);
  assert.equal(pull.status, "pending");
  assert.equal(pull.detail, "the working directory is gone");
});

test("a marker split across UTF-8 chunks is still found", async () => {
  const split = await judgeCheck(
    { cmd: ["node", "-e", "const b=Buffer.from('마커');process.stdout.write(b.subarray(0,1));setTimeout(()=>process.stdout.write(b.subarray(1)),10)"], pattern: "마커" },
    tmpdir(),
  );
  assert.equal(split.status, "met");
});

test("a slow judgement started at boot does not hold the open", OPTIONS, async () => {
  const home = builtinHome();
  const slow: PlanWriteInput = {
    ...CARD,
    criteria: [{ id: "C1", statement: "records after a pause", kind: "command", check: { cmd: ["sh", "-c", "sleep 1.5; printf x >> ran.txt"] } }],
  };
  const { main, exec } = sideScripts(slow);
  const config = { main, exec, builtin: home, planApproval: "off", ...GATED } as const;
  const base = new MemoryStorage();
  const crash = crashAt("report.after-request", 1);
  await withPivot({ ...config, storage: crash.wrap(base), testHooks: crash.hooks }, async ({ messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle().catch(() => undefined);
    await crash.hit;
  });
  await withPivot({ ...config, storage: shield(base) }, async ({ core }) => {
    const id = await ticketIdAfter(core);
    // The boot reconcile starts the runner and returns; the open is not waiting for the 1.5 s command.
    const atOpen = await core.read({ kind: "ticket", ticketId: id });
    assert.notEqual(atOpen?.planJudgements?.["1"]?.status, "done", "the open did not wait for the judgement");
    await waitForValue(async () => {
      const seen = await core.read({ kind: "ticket", ticketId: id });
      return seen?.planJudgements?.["1"]?.status === "done" ? seen : undefined;
    }, "the background judgement to finish");
    assert.equal(readFileSync(join(home.workRoot, id, "ran.txt"), "utf8"), "x");
  });
});

test("contract: a graceful close settles a judgement it started, so the next boot does not read it interrupted", OPTIONS, async () => {
  const home = builtinHome();
  const slow: PlanWriteInput = {
    ...CARD,
    criteria: [{ id: "C1", statement: "records after a pause", kind: "command", check: { cmd: ["sh", "-c", "sleep 1.5; printf x >> ran.txt"] } }],
  };
  const { main, exec } = sideScripts(slow);
  const config = { main, exec, builtin: home, planApproval: "off", ...GATED } as const;
  const base = new MemoryStorage();
  const crash = crashAt("report.after-request", 1);
  await withPivot({ ...config, storage: crash.wrap(base), testHooks: crash.hooks }, async ({ messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle().catch(() => undefined);
    await crash.hit;
  });
  // The open starts the judgement and returns; this body closes the session while the 1.5 s command still runs.
  await withPivot({ ...config, storage: shield(base) }, async ({ core }) => {
    const id = await ticketIdAfter(core);
    assert.notEqual((await core.read({ kind: "ticket", ticketId: id }))?.planJudgements?.["1"]?.status, "done");
  });
  // The close waited for it: the verdict is done, not interrupted by the next boot's reconcile.
  await withPivot({ ...config, storage: shield(base) }, async ({ core }) => {
    const id = await ticketIdAfter(core);
    const view = await waitForValue(async () => {
      const seen = await core.read({ kind: "ticket", ticketId: id });
      return seen?.planJudgements?.["1"] === undefined ? undefined : seen;
    }, "the judgement");
    assert.equal(view.planJudgements?.["1"]?.status, "done");
    assert.equal(readFileSync(join(home.workRoot, id, "ran.txt"), "utf8"), "x");
  });
});
