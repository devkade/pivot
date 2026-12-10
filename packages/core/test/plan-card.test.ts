// The plan card's rules and the judged completion, as the bench's failures showed them: a ready Report is never complete
// while a required criterion could not be judged (an owner criterion, a command the core cannot run), and a symbolic link
// is not the artifact a criterion names. Card validation refuses a criterion without a check, an owner criterion without
// its reason, and a path outside the working directory.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitForValue } from "@pivot/extension-api/testing";
import type { PlanCardInput } from "../src/api.ts";
import { CoreError } from "../src/index.ts";
import { validateCard } from "../src/plan.ts";
import { call, deferred, parseTrigger, say, scripted, SOURCE, withPivot } from "./kit.ts";
import { ticketIdOf } from "../src/ids.ts";

const OPTIONS = { timeout: 30_000 };
const BRIEF = "Write the note file and prove it is there";
const home = () => ({ workRoot: mkdtempSync(join(tmpdir(), "pivot-card-work-")), agentHome: mkdtempSync(join(tmpdir(), "pivot-card-home-")) });

const CARD: PlanCardInput = {
  goal: "The note file exists and its content is checked",
  deliverables: [{ path: "note.txt", kind: "file" }],
  criteria: [{ id: "C1", statement: "note.txt is there", kind: "artifact", check: { path: "note.txt" } }],
  stop: "the note is written",
};

const refuses = (fn: () => unknown): void => {
  assert.throws(fn, (error: unknown) => error instanceof CoreError && error.code === "invalid_input");
};

test("a criterion without a check, an owner criterion without its reason, and a path outside are refused", () => {
  refuses(() => validateCard({ ...CARD, criteria: [{ id: "C1", statement: "x", kind: "command" } as never] }));
  refuses(() => validateCard({ ...CARD, criteria: [{ id: "C1", statement: "x", kind: "owner", check: {} }] }));
  refuses(() => validateCard({ ...CARD, deliverables: [{ path: "../outside", kind: "file" }] }));
  refuses(() => validateCard({ ...CARD, deliverables: [] }));
  refuses(() => validateCard({ ...CARD, criteria: [] }));
  refuses(() => validateCard({ ...CARD, goal: "  " }));
  refuses(() => validateCard({ ...CARD, criteria: [{ id: "C1", statement: "x", kind: "command", check: { cmd: ["true"] } }, { id: "C1", statement: "y", kind: "artifact", check: { path: "note.txt" } }] }));
  // The valid card, with every field trimmed and the criterion's required default filled in.
  assert.deepEqual(validateCard({ ...CARD, goal: " the goal " }), {
    goal: "the goal",
    deliverables: [{ path: "note.txt", kind: "file" }],
    criteria: [{ id: "C1", statement: "note.txt is there", kind: "artifact", check: { path: "note.txt" }, required: true }],
    stop: "the note is written",
    nonGoals: [],
    assumptions: [],
  });
});

/** Main creates the Ticket with the card; the Executor reports ready once the test opens its gate. */
function pair(card: PlanCardInput) {
  let ref = "";
  const gate = deferred();
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      ref = trigger.ref;
      return call("create_ticket", { triggerRef: ref, brief: BRIEF, card: card as never });
    }
    return say("done");
  });
  let attempt = 0;
  const exec = scripted(async (last) => {
    if (last.role === "toolResult") {
      // A return sends the Executor back to work (a new summary, so the repeat is not ignored); the escalation ends its run.
      if (last.text.includes("report rejected") && !last.text.includes("Inbox")) {
        attempt += 1;
        return call("report", { state: "ready", text: `done again ${attempt}`, evidence: "checked" });
      }
      return say("done");
    }
    await gate.promise;
    return call("report", { state: "ready", text: "done", evidence: "checked" });
  });
  return { main, exec, gate };
}

async function opened(config: ReturnType<typeof pair>, body: (pivot: Parameters<Parameters<typeof withPivot>[1]>[0], ticketId: string) => Promise<void>) {
  const builtin = home();
  return withPivot({ main: config.main, exec: config.exec, builtin, planApproval: "off" }, async (pivot) => {
    const trigger = await pivot.messenger.emit({ text: BRIEF });
    await pivot.probe.mainIdle();
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    await waitForValue(async () => {
      const view = await pivot.core.read({ kind: "ticket", ticketId });
      return view?.assignments === 1 ? view : undefined;
    }, "the Assignment to start");
    await body(pivot, ticketId);
  });
}

test("014: an owner criterion keeps a ready Report from completing: the Ticket waits in the Inbox", OPTIONS, async () => {
  const card: PlanCardInput = { ...CARD, criteria: [...CARD.criteria, { id: "C2", statement: "the note reads well", kind: "owner", check: { reason: "a person reads it" } }] };
  const config = pair(card);
  await opened(config, async ({ core }, ticketId) => {
    writeFileSync(join((await core.read({ kind: "ticket", ticketId }))!.workingDir!, "note.txt"), "x");
    config.gate.resolve();
    const held = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId });
      return view?.questions.length ? view : undefined;
    }, "the owner question");
    assert.equal(held.outcome, undefined, "no result was recorded");
    assert.equal(held.status, "blocked", "the Inbox question blocks completion");
    assert.match(held.questions[0]!.text, /C2 \(the note reads well\): an owner criterion waits for a person/);
    assert.ok(config.exec.calls.some((seen) => seen.text.startsWith("report held")), "the Executor is told the report is held");
  });
});

test("a check the core cannot run keeps a ready Report from completing", OPTIONS, async () => {
  const card: PlanCardInput = { ...CARD, criteria: [{ id: "C1", statement: "the tool runs", kind: "command", check: { cmd: ["definitely-not-a-command-pivot-xyz"] } }] };
  const config = pair(card);
  await opened(config, async ({ core }, ticketId) => {
    config.gate.resolve();
    const held = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId });
      return view?.questions.length ? view : undefined;
    }, "the unjudged check's question");
    assert.equal(held.outcome, undefined, "a check that could not run is not a pass");
    assert.equal(held.status, "blocked");
    assert.match(held.questions[0]!.text, /C1 \(the tool runs\): /);
  });
});

test("153: a symbolic link is not the artifact a criterion names", OPTIONS, async () => {
  const card: PlanCardInput = {
    ...CARD,
    criteria: [
      { id: "C1", statement: "note.txt is the file", kind: "artifact", check: { path: "note.txt" } },
      { id: "C2", statement: "the tool runs", kind: "command", check: { cmd: ["definitely-not-a-command-pivot-xyz"] } },
    ],
  };
  const config = pair(card);
  await opened(config, async ({ core }, ticketId) => {
    const dir = (await core.read({ kind: "ticket", ticketId }))!.workingDir!;
    symlinkSync(join(dir, "elsewhere.txt"), join(dir, "note.txt"));
    writeFileSync(join(dir, "elsewhere.txt"), "x");
    config.gate.resolve();
    const told = await waitForValue(async () => config.exec.calls.map((seen) => seen.text).find((text) => text.includes("report rejected")), "the rejection");
    assert.match(told, /C1 \(note\.txt is the file\): note\.txt is a symbolic link/);
    assert.equal((await core.read({ kind: "ticket", ticketId }))?.outcome, undefined);
  });
});

test("213: a met artifact beside an unjudged command is still not a completion", OPTIONS, async () => {
  const card: PlanCardInput = {
    ...CARD,
    criteria: [
      { id: "C1", statement: "the tool runs", kind: "command", check: { cmd: ["definitely-not-a-command-pivot-xyz"] } },
      { id: "C2", statement: "note.txt is there", kind: "artifact", check: { path: "note.txt" } },
    ],
  };
  const config = pair(card);
  await opened(config, async ({ core }, ticketId) => {
    writeFileSync(join((await core.read({ kind: "ticket", ticketId }))!.workingDir!, "note.txt"), "x");
    config.gate.resolve();
    const held = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId });
      return view?.questions.length ? view : undefined;
    }, "the question");
    assert.equal(held.outcome, undefined, "the met artifact does not excuse the unjudged command");
    assert.match(held.questions[0]!.text, /C1 \(the tool runs\): /);
  });
});

test("every required criterion met completes the Ticket", OPTIONS, async () => {
  const config = pair(CARD);
  await opened(config, async ({ core }, ticketId) => {
    writeFileSync(join((await core.read({ kind: "ticket", ticketId }))!.workingDir!, "note.txt"), "x");
    config.gate.resolve();
    const completed = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId });
      return view?.status === "completed" ? view : undefined;
    }, "the completion");
    assert.equal(completed.outcome?.state, "ready");
    assert.deepEqual(completed.questions, []);
  });
});

test("a failed check returns twice and the third goes to the Inbox", OPTIONS, async () => {
  const card: PlanCardInput = { ...CARD, criteria: [{ id: "C1", statement: "the note exists", kind: "command", check: { cmd: ["sh", "-c", "test -f note.txt"] } }] };
  const config = pair(card);
  await opened(config, async ({ core }, ticketId) => {
    config.gate.resolve();
    const blocked = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId });
      return view?.status === "blocked" ? view : undefined;
    }, "the Inbox question after two returns");
    assert.match(blocked.questions[0]!.text, /C1 \(the note exists\): exit 1, expected 0/);
    assert.equal(blocked.outcome, undefined);
    assert.equal(config.exec.calls.filter((seen) => seen.text.includes("report rejected")).length, 3, "two returns, then the escalation");
  });
});

test("planApproval off starts the Ticket at once with its card approved", OPTIONS, async () => {
  const config = pair(CARD);
  await opened(config, async ({ core }, ticketId) => {
    config.gate.resolve();
    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.plan?.state, "approved");
    assert.equal(view?.plan?.approvedAt !== undefined, true);
    assert.equal(view?.status === "approval", false, "off does not wait for a person");
  });
});

test("a decision that fails before its commit leaves the card pending and is repeatable", OPTIONS, async () => {
  let fail = true;
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF, card: CARD as never });
    return say("done");
  });
  const exec = scripted(() => say("done"));
  const hooks = {
    failpoint: async (point: string) => {
      if (point === "planDecision.before-commit" && fail) {
        fail = false;
        throw new Error("injected failure before the commit");
      }
    },
  };
  await withPivot({ main, exec, builtin: home(), testHooks: hooks as never }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    assert.equal((await core.read({ kind: "ticket", ticketId }))?.status, "approval");
    await assert.rejects(core.planDecision({ ticketId, rev: 1, decision: "approve" }), /injected failure before the commit/);
    const still = await core.read({ kind: "ticket", ticketId });
    assert.equal(still?.plan?.state, "pending", "nothing was committed");
    assert.equal(still?.assignments, 0, "no period started");
    await core.planDecision({ ticketId, rev: 1, decision: "approve" });
    const approved = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId });
      return view?.plan?.state === "approved" && view.assignments === 1 ? view : undefined;
    }, "the approval to commit on the second try");
    assert.equal(approved.status === "approval", false);
  });
});

test("a rejection wakes Main to write a new card for the same Ticket with plan", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF, card: CARD as never });
    const named = last.text.match(/\(ticketId ([^)]+)\)/);
    if (last.text.includes("[card rejected]") && named) {
      return call("plan", { ticketId: named[1], card: { ...CARD, goal: "the note file exists with its check" } as never });
    }
    return say("done");
  });
  const exec = scripted(() => say("done"));
  await withPivot({ main, exec, builtin: home() }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    await core.planDecision({ ticketId, rev: 1, decision: "reject", reason: "the goal is vague" });
    const next = await waitForValue(async () => {
      const view = await core.read({ kind: "ticket", ticketId });
      return view?.plan?.rev === 2 ? view : undefined;
    }, "the rewritten card");
    assert.equal(next.plan?.state, "pending");
    assert.equal(next.plan?.goal, "the note file exists with its check");
    assert.equal(next.assignments, 0, "the Ticket still has not started");
  });
});

test("a plan write that fails before its commit leaves the rejected card as it was", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF, card: CARD as never });
    const named = last.text.match(/\(ticketId ([^)]+)\)/);
    if (last.text.includes("[card rejected]") && named) return call("plan", { ticketId: named[1], card: CARD as never });
    return say("done");
  });
  const exec = scripted(() => say("done"));
  const hooks = {
    failpoint: async (point: string) => {
      if (point === "plan.before-commit") throw new Error("injected failure before the plan commit");
    },
  };
  await withPivot({ main, exec, builtin: home(), testHooks: hooks as never }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    await core.planDecision({ ticketId, rev: 1, decision: "reject", reason: "the goal is vague" });
    await waitForValue(async () => main.calls.some((seen) => seen.text.includes("injected failure before the plan commit")), "Main to be told the write failed");
    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.plan?.rev, 1, "nothing was written");
    assert.equal(view?.plan?.state, "rejected");
    assert.equal(view?.assignments, 0);
  });
});

test("planApproval on (the default) waits in the approval status and starts nothing", OPTIONS, async () => {
  let ref = "";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      ref = trigger.ref;
      return call("create_ticket", { triggerRef: ref, brief: BRIEF, card: CARD as never });
    }
    return say("done");
  });
  const exec = scripted(() => say("done"));
  await withPivot({ main, exec, builtin: home() }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    const waiting = await core.read({ kind: "ticket", ticketId });
    assert.equal(waiting?.status, "approval");
    assert.equal(waiting?.plan?.state, "pending");
    assert.equal(waiting?.assignments, 0, "no Assignment starts before the approval");
    assert.deepEqual((await core.read({ kind: "plans" })).map((card) => card.ticketId), [ticketId], "the card waits in the approval list");
  });
});
