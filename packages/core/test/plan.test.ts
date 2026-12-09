import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor, waitForValue } from "@pivot/extension-api/testing";
import type { ConsoleCore } from "../src/api.ts";
import { CoreError } from "../src/index.ts";
import { ticketIdOf } from "../src/ids.ts";
import { planMove, validatePlan, type PlanWriteInput } from "../src/plan.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, openedIn, parseTrigger, say, scripted, SOURCE, withPivot } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const BRIEF = "Remove the Workspace sidebar and its new-workspace dialog from the console";
const CARD: PlanWriteInput = {
  title: "Remove the Workspace sidebar",
  goal: "Remove the Workspace sidebar from the console",
  inputs: ["the brief"],
  deliverables: [{ path: "packages/console/src/app.tsx", kind: "file" }],
  stop: "no Workspace entry is left in the console",
  criteria: [{ id: "C1", statement: "the static checks pass", kind: "command", check: { cmd: ["pnpm", "run", "check:static"] } }],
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
  criteria: [{ id: "C1", statement: "the static checks pass", kind: "command", check: { cmd: ["pnpm", "run", "check:static"] } }],
};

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
    assert.deepEqual(await core.planDecision({ source: "plan", id: planId, decision: "approve" }), { planId, state: "approved" });
    assert.deepEqual(await core.read({ kind: "plans" }), []);

    const second = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.equal(created, true);
    const view = await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, second.triggerId, 0) });
    assert.equal(view?.plan?.state, "approved");
    assert.equal(view?.plan?.approvedBy, "owner");
  });
});

test("a weakening revision on a running Ticket waits for a person even with approval off", OPTIONS, async () => {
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
      return call("plan", { ticketId: opened.displayId, ...WEAKER });
    }
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.equal(phase, "weaken");
    const id = await ticketIdAfter(core);
    const before = await core.read({ kind: "ticket", ticketId: id });
    assert.equal(before?.plan?.rev, 1);
    assert.equal(before?.plan?.state, "approved");
    const pending = await core.read({ kind: "plans" });
    assert.equal(pending.length, 1);
    assert.equal(pending[0]!.source, "ticket");
    assert.equal(pending[0]!.rev, 2);
    assert.equal(pending[0]!.state, "proposed");

    assert.equal((await core.planDecision({ source: "ticket", id, decision: "reject" })).state, "rejected");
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
      return call("plan", { ticketId: opened.displayId, ...WEAKER });
    }
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), planApproval: "off", ...GATED }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const id = await ticketIdAfter(core);
    assert.equal((await core.planDecision({ source: "ticket", id, decision: "approve" })).state, "approved");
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
      return call("plan", { ticketId: opened.displayId, ...STRONGER });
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
      return call("plan", { ticketId: named, ...STRONGER });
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
      if (last.text.includes("write the plan")) return call("plan", { ticketId: ticket, ...SETTINGS_CARD });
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
