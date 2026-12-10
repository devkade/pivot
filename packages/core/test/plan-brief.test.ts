import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { Assignment, ExecutorExtension } from "@pivot/extension-api";
import { createFakeExecutor, waitForValue } from "@pivot/extension-api/testing";
import type { PlanInput } from "../src/api.ts";
import { CONSOLE_SOURCE, consoleTrigger, say, scripted, startPivot, withPivot } from "./kit.ts";
import { shield } from "./recovery-kit.ts";

const OPTIONS = { timeout: 30_000 };
const BRIEF = "Keep this original brief verbatim.\n  Including its spacing.\n";
const PLAN: PlanInput = {
  goal: "Write the approved note",
  deliverables: [{ path: "note.txt", kind: "file" }],
  nonGoals: ["Do not publish the note"],
  assumptions: ["The note is local"],
  criteria: [
    { id: "C1", statement: "The complete requested note exists", kind: "artifact", check: { path: "note.txt" }, required: true, source: { kind: "request", quote: "Write the entire note, keeping every original condition." } },
    { id: "C2", statement: "The related context is acknowledged", kind: "owner", check: { reason: "The owner reviews context coverage" }, required: false, source: { kind: "context", ref: "related thread", reason: "The note must explain the existing decision" } },
    { id: "C3", statement: "The note passes its check", kind: "command", check: { cmd: ["node", "--version"], expect: 0 }, required: true },
  ],
  stop: "Stop when the note and all required checks are complete",
};

function observer(profile = true) {
  const fake = createFakeExecutor();
  const starts: Assignment[] = [];
  const profiles: Assignment[] = [];
  const executor: ExecutorExtension = {
    ...fake,
    ...(profile ? { agentProfile(assignment: Assignment) {
      profiles.push(assignment);
      return { prompt: "Observe the Assignment", workDir: "/tmp", extensions: [] };
    } } : {}),
    async start(assignment, context) {
      starts.push(assignment);
      await fake.start(assignment, context);
    },
  };
  return { executor, starts, profiles };
}

function planIn(assignment: Assignment, expected: PlanInput) {
  const marker = "\n\nApproved plan:\n";
  const index = assignment.brief.indexOf(marker);
  assert.ok(index >= 0, "the Executor receives the approved plan in its brief");
  const rendered = JSON.parse(assignment.brief.slice(index + marker.length));
  assert.deepEqual(rendered, {
    goal: expected.goal,
    deliverables: expected.deliverables,
    nonGoals: expected.nonGoals ?? [],
    criteria: expected.criteria.map((criterion) => ({ ...criterion, required: criterion.required ?? true })),
    stop: expected.stop,
    assumptions: expected.assumptions ?? [],
  });
  assert.equal("rev" in rendered, false);
  assert.equal("state" in rendered, false);
  return assignment.brief.slice(0, index);
}

for (const approval of [undefined, "on", "off"] as const) {
  test(`Executor start and agentProfile receive the approved plan (approval ${approval ?? "default"})`, OPTIONS, async () => {
    const observed = observer();
    await withPivot({ main: scripted(() => say("ok")), executor: observed.executor, messengerless: true, ...(approval === undefined ? {} : { planApproval: approval }) }, async ({ core }) => {
      await core.receive(consoleTrigger("planned", PLAN.goal));
      const { ticketId } = await core.createTicket({ source: CONSOLE_SOURCE, triggerId: "planned", brief: BRIEF, plan: PLAN });
      if (approval !== "off") {
        assert.equal((await core.read({ kind: "ticket", ticketId }))?.plan?.state, "pending");
        assert.deepEqual(observed.starts, []);
        assert.deepEqual(observed.profiles, []);
        await core.planDecision({ ticketId, rev: 1, decision: "approve" });
      }
      const started = await waitForValue(() => observed.starts[0], "the approved Assignment");
      assert.equal(planIn(started, PLAN), BRIEF);
      assert.equal(started.reason, "start");
      assert.equal(started.number, 1);
      assert.deepEqual(observed.profiles, [started]);
    });
  });
}

test("a rejected plan is replaced by the final approved plan in every Executor consumer", OPTIONS, async () => {
  const observed = observer();
  const replacement: PlanInput = {
    ...PLAN,
    goal: "Write the revised approved note",
    deliverables: [{ path: "revised.txt", kind: "file" }],
    criteria: [{ id: "R1", statement: "The revised note exists", kind: "artifact", check: { path: "revised.txt" }, source: { kind: "request", quote: "Use revised.txt instead of note.txt." } }],
    stop: "Stop after writing revised.txt",
  };
  await withPivot({ main: scripted(() => say("ok")), executor: observed.executor, messengerless: true }, async ({ core }) => {
    await core.receive(consoleTrigger("replacement", BRIEF));
    const { ticketId } = await core.createTicket({ source: CONSOLE_SOURCE, triggerId: "replacement", brief: BRIEF, plan: PLAN });
    await core.planDecision({ ticketId, rev: 1, decision: "reject", reason: "Use the revised file" });
    assert.deepEqual(observed.starts, []);
    const { rev } = await core.plan({ ticketId, plan: replacement });
    await core.planDecision({ ticketId, rev, decision: "approve" });
    const started = await waitForValue(() => observed.starts[0], "the replacement Assignment");
    assert.equal(planIn(started, replacement), BRIEF);
    assert.deepEqual(observed.profiles, [started]);
    assert.equal(started.brief.includes('"id": "C1"'), false);
  });
});

test("a Ticket without a plan preserves its exact Assignment brief and shape", OPTIONS, async () => {
  const observed = observer();
  await withPivot({ main: scripted(() => say("ok")), executor: observed.executor, messengerless: true }, async ({ core }) => {
    await core.receive(consoleTrigger("unplanned", BRIEF));
    const { ticketId } = await core.createTicket({ source: CONSOLE_SOURCE, triggerId: "unplanned", brief: BRIEF });
    const started = await waitForValue(() => observed.starts[0], "the unchanged Assignment");
    assert.deepEqual(started, { ticketId, number: 1, reason: "start", brief: BRIEF });
    assert.deepEqual(observed.profiles, [started]);
  });
});

test("retry and Resume carry the immutable approved plan alongside the new period's brief", OPTIONS, async () => {
  const observed = observer();
  await withPivot({ main: scripted(() => say("ok")), executor: observed.executor, messengerless: true, planApproval: "off" }, async ({ core }) => {
    await core.receive(consoleTrigger("periods", BRIEF));
    const { ticketId } = await core.createTicket({ source: CONSOLE_SOURCE, triggerId: "periods", brief: BRIEF, plan: PLAN });
    await waitForValue(() => observed.starts[0], "the initial Assignment");
    await core.report({ ticketId, state: "failed", text: "The write failed; repair the file permissions" });
    assert.equal((await core.retry({ ticketId })).result, "retried");
    const retried = await waitForValue(() => observed.starts.find((assignment) => assignment.number === 2), "the retry Assignment");
    assert.equal(retried.reason, "retry");
    assert.equal(retried.firstBrief, BRIEF);
    assert.ok(planIn(retried, PLAN).includes("repair the file permissions"));

    await core.report({ ticketId, state: "dropped", text: "The work was dropped" });
    await core.receive(consoleTrigger("resume", "Continue writing the approved note"));
    assert.equal((await core.deliver({ ticketId, source: CONSOLE_SOURCE, triggerId: "resume" })).result, "resumed");
    const resumed = await waitForValue(() => observed.starts.find((assignment) => assignment.number === 3), "the resumed Assignment");
    assert.equal(resumed.reason, "resume");
    assert.equal(resumed.firstBrief, BRIEF);
    assert.ok(planIn(resumed, PLAN).includes("Continue writing the approved note"));
    assert.deepEqual(observed.profiles, observed.starts);
  });
});

test("Recovery rebuilds an external Executor's Assignment from the stored approved plan", OPTIONS, async () => {
  const storage = new MemoryStorage();
  const observed = observer(false);
  const config = { main: scripted(() => say("ok")), executor: observed.executor, messengerless: true, storage: shield(storage), planApproval: "off" as const };
  const first = await startPivot(config);
  let ticketId: string;
  try {
    await first.core.receive(consoleTrigger("recovery", BRIEF));
    ({ ticketId } = await first.core.createTicket({ source: CONSOLE_SOURCE, triggerId: "recovery", brief: BRIEF, plan: PLAN }));
    await waitForValue(() => observed.starts[0], "the initial external Assignment");
  } finally {
    await first.stop();
  }
  const recovered = await startPivot(config);
  try {
    const assignment = await waitForValue(() => observed.starts[1], "the recovered external Assignment");
    assert.equal(assignment.ticketId, ticketId!);
    assert.equal(planIn(assignment, PLAN), BRIEF);
    assert.deepEqual(assignment, observed.starts[0]);
  } finally {
    await recovered.stop();
  }
});
