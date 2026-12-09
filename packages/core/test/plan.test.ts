import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor, waitForValue } from "@pivot/extension-api/testing";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { CoreError } from "../src/index.ts";
import { ticketIdOf } from "../src/ids.ts";
import { planMove, validatePlan, type PlanWriteInput } from "../src/plan.ts";
import { call, openedIn, parseTrigger, say, scripted, SOURCE, startPivot, withPivot } from "./kit.ts";
import { crashAt, fell, shield } from "./recovery-kit.ts";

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

test("a criterion without its check is refused: no command, no artifact path or PR, no owner evidence", () => {
  assert.match(reason(() => validatePlan(withCard({ criteria: [{ id: "C1", statement: "the checks pass", kind: "command", check: {} }] }), BRIEF)), /needs check\.cmd/);
  assert.match(
    reason(() => validatePlan(withCard({ criteria: [{ id: "C1", statement: "the file exists", kind: "artifact", check: {} }] }), BRIEF)),
    /an artifact criterion needs check\.path or check\.pr/,
  );
  assert.match(reason(() => validatePlan(withCard({ criteria: [{ id: "C1", statement: "it looks right", kind: "owner", check: {} }] }), BRIEF)), /check\.evidence is empty/);
});

test("an artifact criterion names a path or a pull request; a hash needs the path", () => {
  const artifact = (check: PlanWriteInput["criteria"][number]["check"]): PlanWriteInput["criteria"] => [{ id: "C1", statement: "the file or PR is there", kind: "artifact", check }];
  assert.deepEqual(validatePlan(withCard({ criteria: artifact({ pr: 42 }) }), BRIEF).criteria[0]?.check, { pr: 42 });
  assert.deepEqual(validatePlan(withCard({ criteria: artifact({ path: "notes.txt", sha256: "A".repeat(64), pr: 42 }) }), BRIEF).criteria[0]?.check, {
    path: "notes.txt",
    sha256: "a".repeat(64),
    pr: 42,
  });
  assert.match(reason(() => validatePlan(withCard({ criteria: artifact({ pr: 42, sha256: "a".repeat(64) }) }), BRIEF)), /check\.sha256 needs check\.path/);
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

test("the same write again changes no revision: a retried call after a lost answer is the same card", OPTIONS, async () => {
  const answers: string[] = [];
  let ticketId = "";
  let phase = 0;
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      phase = 1;
      return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    }
    if (phase === 1) {
      const opened = openedIn(last);
      assert.ok(opened !== undefined);
      ticketId = opened.displayId;
      phase = 2;
      return call("plan", { ticketId, ...CARD });
    }
    if (phase === 2) {
      answers.push(last.text);
      phase = 3;
      return call("plan", { ticketId, ...CARD });
    }
    if (last.role === "toolResult") answers.push(last.text);
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor() }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const plan = (await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) }))?.plan;
    assert.equal(plan?.rev, 1, "the second identical write stored no new revision");
    assert.match(answers[1] ?? "", /^plan rev 1 unchanged/);
  });
});

test("a provider failure after the write keeps the card, and the model writing it again is still rev 1", OPTIONS, async () => {
  let ticketId = "";
  let failures = 0;
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened !== undefined) {
      ticketId = opened.displayId;
      return call("plan", { ticketId, ...CARD });
    }
    if (last.role === "toolResult" && last.text.startsWith("plan rev")) {
      if (failures === 0) {
        failures = 1;
        return fauxAssistantMessage([], { stopReason: "error", errorMessage: "429 Too Many Requests" });
      }
      if (failures === 1) {
        failures = 2;
        // The request Durable retries comes back with the same plan result; the model writes the same card again.
        return call("plan", { ticketId, ...CARD });
      }
    }
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor() }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const plan = (await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) }))?.plan;
    assert.equal(plan?.rev, 1, "the committed card survived the failure and the repeat");
    assert.equal(plan?.state, "proposed");
  });
});
test("a provider failure before the write leaves no card", OPTIONS, async () => {
  let phase = 0;
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      phase = 1;
      return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    }
    if (phase === 1) {
      phase = 2;
      return fauxAssistantMessage([], { stopReason: "error", errorMessage: "429 Too Many Requests" });
    }
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor() }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.equal((await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) }))?.plan, undefined);
  });
});

test("a write against a stale revision is refused and leaves the card alone", OPTIONS, async () => {
  const errors: string[] = [];
  let stale = false;
  let ticketId = "";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened !== undefined) {
      ticketId = opened.displayId;
      return call("plan", { ticketId, ...CARD });
    }
    if (!stale && last.role === "toolResult" && last.text.startsWith("plan rev 1")) {
      stale = true;
      return call("plan", { ticketId, rev: 0, ...CARD, goal: "Remove the Workspace dialog" });
    }
    if (last.role === "toolResult") errors.push(last.text);
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor() }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.match(errors.at(-1) ?? "", /the card is at rev 1; pass rev 1 to replace it/);
    assert.equal((await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) }))?.plan?.rev, 1);
  });
});
test("the card survives stopping the Ticket and opening the same storage again", OPTIONS, async () => {
  const storage = shield(new MemoryStorage());
  let ticketId = "";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened !== undefined) {
      ticketId = opened.displayId;
      return call("plan", { ticketId, ...CARD });
    }
    return say("done");
  });
  const first = await startPivot({ main, executor: createFakeExecutor(), storage });
  let stored = "";
  try {
    const trigger = await first.messenger.emit({ text: BRIEF });
    stored = ticketIdOf(SOURCE, trigger.triggerId, 0);
    await first.probe.mainIdle();
    await first.core.stop({ ticketId: stored });
  } finally {
    await first.stop();
  }
  assert.notEqual(ticketId, "");
  assert.notEqual(stored, "");
  const second = await startPivot({ main: scripted(() => say("awake")), executor: createFakeExecutor(), storage });
  try {
    assert.equal((await second.core.read({ kind: "ticket", ticketId: stored }))?.status, "stopped");
    const plan = (await second.core.read({ kind: "ticket", ticketId: stored }))?.plan;
    assert.equal(plan?.rev, 1);
    assert.equal(plan?.state, "proposed");
  } finally {
    await second.stop();
  }
});

test("retrying a failed Ticket keeps its card", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened !== undefined) return call("plan", { ticketId: opened.displayId, ...CARD });
    return say("done");
  });
  const executor = createFakeExecutor();
  const ticketId = ticketIdOf(SOURCE, "msg-1", 0);
  executor.script(ticketId, [{ state: "failed", text: "could not remove it" }]);
  await withPivot({ main, executor }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    await waitForValue(async () => ((await core.read({ kind: "ticket", ticketId }))?.status === "failed" ? true : undefined), "the Ticket to fail");
    assert.equal((await core.read({ kind: "ticket", ticketId }))?.plan?.rev, 1);
    const retried = await core.retry({ ticketId });
    assert.equal(retried.result, "retried");
    const after = await core.read({ kind: "ticket", ticketId });
    assert.equal(after?.plan?.rev, 1, "the retried Assignment works on the same card");
  });
});

test("a replacement that differs but names no revision is refused: two first proposals cannot overwrite each other", OPTIONS, async () => {
  const errors: string[] = [];
  let ticketId = "";
  let replaced = false;
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened !== undefined) {
      ticketId = opened.displayId;
      return call("plan", { ticketId, ...CARD });
    }
    if (!replaced && last.role === "toolResult" && last.text.startsWith("plan rev 1")) {
      replaced = true;
      return call("plan", { ticketId, ...CARD, goal: "Remove the Workspace dialog instead" });
    }
    if (last.role === "toolResult") errors.push(last.text);
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor() }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    assert.match(errors.at(-1) ?? "", /the card is at rev 1; pass rev 1 to replace it/);
    const plan = (await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) }))?.plan;
    assert.equal(plan?.rev, 1);
    assert.equal(plan?.goal, CARD.goal);
  });
});

test("a pr-only artifact criterion is stored as a criterion the settle check can judge", OPTIONS, async () => {
  const PR_CARD: PlanWriteInput = { ...CARD, criteria: [{ id: "C1", statement: "the pull request is open", kind: "artifact", check: { pr: 42 } }] };
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened !== undefined) return call("plan", { ticketId: opened.displayId, ...PR_CARD });
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor() }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const plan = (await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) }))?.plan;
    assert.deepEqual(plan?.criteria[0]?.check, { pr: 42 });
    assert.equal(plan?.criteria[0]?.status, "pending");
  });
});

test("a crash after the plan commit keeps the card, and the next identical write adds no revision", OPTIONS, async () => {
  const storage = shield(new MemoryStorage());
  const crash = crashAt("plan.after-commit");
  let display = "";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened !== undefined) {
      display = opened.displayId;
      return call("plan", { ticketId: opened.displayId, ...CARD });
    }
    return say("done");
  });
  const first = await startPivot({ main, executor: createFakeExecutor(), storage: crash.wrap(storage), testHooks: crash.hooks });
  let stored = "";
  try {
    const trigger = await first.messenger.emit({ text: BRIEF });
    stored = ticketIdOf(SOURCE, trigger.triggerId, 0);
    await fell(first, crash);
  } finally {
    await first.stop();
  }
  // Reopen as after a kill: the committed card is there; the interrupted tool call did not run again.
  const answers: string[] = [];
  const again = scripted((last) => {
    if (parseTrigger(last.text) !== undefined) return call("plan", { ticketId: display, ...CARD });
    if (last.role === "toolResult" && last.text.startsWith("plan rev")) answers.push(last.text);
    return say("done");
  });
  const second = await startPivot({ main: again, executor: createFakeExecutor(), messenger: first.messenger, storage });
  try {
    assert.equal((await second.core.read({ kind: "ticket", ticketId: stored }))?.plan?.rev, 1, "the card committed before the crash");
    await second.messenger.emit({ text: "recheck the plan" });
    await second.probe.mainIdle();
    assert.equal((await second.core.read({ kind: "ticket", ticketId: stored }))?.plan?.rev, 1, "the repeated identical write is a no-op");
    assert.match(answers.at(-1) ?? "", /^plan rev 1 unchanged/);
  } finally {
    await second.stop();
  }
});

test("two first proposals on one Ticket cannot both land", OPTIONS, async () => {
  const firstGoal = "Remove the Workspace sidebar from the console";
  const secondGoal = "Remove the Workspace dialog from the console";
  let ticketId = "";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened !== undefined) {
      ticketId = opened.displayId;
      return fauxAssistantMessage(
        [fauxToolCall("plan", { ticketId, ...CARD, goal: firstGoal }), fauxToolCall("plan", { ticketId, ...CARD, goal: secondGoal })],
        { stopReason: "toolUse" },
      );
    }
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor() }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const plan = (await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, trigger.triggerId, 0) }))?.plan;
    assert.equal(plan?.rev, 1, "the two proposals did not both become revisions");
    assert.ok(plan?.goal === firstGoal || plan?.goal === secondGoal, "one proposal is the card");
    const texts = (await probe.mainMessages()).map((message) => message.text);
    assert.equal(texts.filter((text) => text.startsWith("plan rev 1")).length, 1, "one card landed");
    assert.equal(texts.filter((text) => /pass rev 1 to replace it/.test(text)).length, 1, "the other proposal was refused");
  });
});

test("approval switched off by reopening is read on the next write, not applied to the stored card", OPTIONS, async () => {
  const storage = shield(new MemoryStorage());
  let display = "";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened !== undefined) {
      display = opened.displayId;
      return call("plan", { ticketId: opened.displayId, ...CARD });
    }
    return say("done");
  });
  const first = await startPivot({ main, executor: createFakeExecutor(), storage });
  let stored = "";
  try {
    const trigger = await first.messenger.emit({ text: BRIEF });
    stored = ticketIdOf(SOURCE, trigger.triggerId, 0);
    await first.probe.mainIdle();
    assert.equal((await first.core.read({ kind: "ticket", ticketId: stored }))?.plan?.state, "proposed");
  } finally {
    await first.stop();
  }
  const second = await startPivot({
    main: scripted((last) => {
      if (parseTrigger(last.text) !== undefined) return call("plan", { ticketId: display, rev: 1, ...CARD, goal: `${CARD.goal} again` });
      return say("done");
    }),
    executor: createFakeExecutor(),
    messenger: first.messenger,
    planApproval: "off",
    storage,
  });
  try {
    assert.equal((await second.core.read({ kind: "ticket", ticketId: stored }))?.plan?.state, "proposed", "the mode change does not retro-approve");
    await second.messenger.emit({ text: "rework the plan" });
    await second.probe.mainIdle();
    const plan = (await second.core.read({ kind: "ticket", ticketId: stored }))?.plan;
    assert.equal(plan?.rev, 2);
    assert.equal(plan?.state, "approved");
    assert.equal(plan?.approval, "off");
  } finally {
    await second.stop();
  }
});

test("approval switched on by reopening proposes the next write, not the stored approved card", OPTIONS, async () => {
  const storage = shield(new MemoryStorage());
  let display = "";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened !== undefined) {
      display = opened.displayId;
      return call("plan", { ticketId: opened.displayId, ...CARD });
    }
    return say("done");
  });
  const first = await startPivot({ main, executor: createFakeExecutor(), planApproval: "off", storage });
  let stored = "";
  try {
    const trigger = await first.messenger.emit({ text: BRIEF });
    stored = ticketIdOf(SOURCE, trigger.triggerId, 0);
    await first.probe.mainIdle();
    assert.equal((await first.core.read({ kind: "ticket", ticketId: stored }))?.plan?.state, "approved");
  } finally {
    await first.stop();
  }
  const second = await startPivot({
    main: scripted((last) => {
      if (parseTrigger(last.text) !== undefined) return call("plan", { ticketId: display, rev: 1, ...CARD, goal: `${CARD.goal} again` });
      return say("done");
    }),
    executor: createFakeExecutor(),
    messenger: first.messenger,
    storage,
  });
  try {
    assert.equal((await second.core.read({ kind: "ticket", ticketId: stored }))?.plan?.state, "approved", "the mode change does not revoke the stored approval");
    await second.messenger.emit({ text: "rework the plan" });
    await second.probe.mainIdle();
    const plan = (await second.core.read({ kind: "ticket", ticketId: stored }))?.plan;
    assert.equal(plan?.rev, 2);
    assert.equal(plan?.state, "proposed");
    assert.equal(plan?.approval, "on");
  } finally {
    await second.stop();
  }
});

test("stopping an approved Ticket keeps its card", OPTIONS, async () => {
  const storage = shield(new MemoryStorage());
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened !== undefined) return call("plan", { ticketId: opened.displayId, ...CARD });
    return say("done");
  });
  const first = await startPivot({ main, executor: createFakeExecutor(), planApproval: "off", storage });
  let stored = "";
  try {
    const trigger = await first.messenger.emit({ text: BRIEF });
    stored = ticketIdOf(SOURCE, trigger.triggerId, 0);
    await first.probe.mainIdle();
    await first.core.stop({ ticketId: stored });
  } finally {
    await first.stop();
  }
  const second = await startPivot({ main: scripted(() => say("awake")), executor: createFakeExecutor(), planApproval: "off", storage });
  try {
    const view = await second.core.read({ kind: "ticket", ticketId: stored });
    assert.equal(view?.status, "stopped");
    assert.equal(view?.plan?.rev, 1);
    assert.equal(view?.plan?.state, "approved");
  } finally {
    await second.stop();
  }
});

test("retrying an approved Ticket keeps its card", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened !== undefined) return call("plan", { ticketId: opened.displayId, ...CARD });
    return say("done");
  });
  const executor = createFakeExecutor();
  const ticketId = ticketIdOf(SOURCE, "msg-1", 0);
  executor.script(ticketId, [{ state: "failed", text: "could not remove it" }]);
  await withPivot({ main, executor, planApproval: "off" }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    await waitForValue(async () => ((await core.read({ kind: "ticket", ticketId }))?.status === "failed" ? true : undefined), "the Ticket to fail");
    assert.equal((await core.read({ kind: "ticket", ticketId }))?.plan?.state, "approved");
    const retried = await core.retry({ ticketId });
    assert.equal(retried.result, "retried");
    assert.equal((await core.read({ kind: "ticket", ticketId }))?.plan?.state, "approved");
  });
});

test("a crash before the plan commit leaves no card, and the next call stores rev 1", OPTIONS, async () => {
  const storage = shield(new MemoryStorage());
  const crash = crashAt("plan.before-commit");
  let display = "";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    const opened = openedIn(last);
    if (opened !== undefined) {
      display = opened.displayId;
      return call("plan", { ticketId: opened.displayId, ...CARD });
    }
    return say("done");
  });
  const first = await startPivot({ main, executor: createFakeExecutor(), storage: crash.wrap(storage), testHooks: crash.hooks });
  let stored = "";
  try {
    const trigger = await first.messenger.emit({ text: BRIEF });
    stored = ticketIdOf(SOURCE, trigger.triggerId, 0);
    await fell(first, crash);
  } finally {
    await first.stop();
  }
  const answers: string[] = [];
  const again = scripted((last) => {
    if (parseTrigger(last.text) !== undefined) return call("plan", { ticketId: display, ...CARD });
    if (last.role === "toolResult" && last.text.startsWith("plan rev")) answers.push(last.text);
    return say("done");
  });
  const second = await startPivot({ main: again, executor: createFakeExecutor(), messenger: first.messenger, storage });
  try {
    assert.equal((await second.core.read({ kind: "ticket", ticketId: stored }))?.plan, undefined, "the interrupted write stored nothing");
    await second.messenger.emit({ text: "write the plan" });
    await second.probe.mainIdle();
    const plan = (await second.core.read({ kind: "ticket", ticketId: stored }))?.plan;
    assert.equal(plan?.rev, 1);
    assert.equal(plan?.state, "proposed");
    assert.match(answers.at(-1) ?? "", /^plan rev 1 proposed/);
  } finally {
    await second.stop();
  }
});
