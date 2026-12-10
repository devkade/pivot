// The standalone plan's origin: the request a plan answers (triggerRef, brief, threadKey) and the workspace Main named are
// saved with the card, and the approval admission hands them back as one JSON line of create_ticket arguments. A Main with
// nothing but that message — a fresh context after compaction, or a restart — opens the Ticket the person approved.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "@earendil-works/pi-durable";
import { createFakeExecutor, waitForValue } from "@pivot/extension-api/testing";
import { triggerRefOf } from "../src/ids.ts";
import type { PlanWriteInput } from "../src/plan.ts";
import { call, parseTrigger, say, scripted, SOURCE, withPivot } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const BRIEF = "Remove the Workspace sidebar and its new-workspace dialog from the console";
const GATED = { requirePlan: true, autoPlan: false } as const;
const builtinHome = () => ({ workRoot: mkdtempSync(join(tmpdir(), "pivot-plan-work-")), agentHome: mkdtempSync(join(tmpdir(), "pivot-plan-home-")) });
const CARD: PlanWriteInput = {
  title: "Remove the Workspace sidebar",
  goal: "Remove the Workspace sidebar from the console",
  inputs: ["the brief"],
  deliverables: [{ path: "packages/console/src/app.tsx", kind: "file" }],
  stop: "no Workspace entry is left in the console",
  criteria: [{ id: "C1", statement: "true passes", kind: "command", check: { cmd: ["true"] } }],
};

test("a standalone plan saves its request, and a Main with no memory opens the Ticket from the approval alone", OPTIONS, async () => {
  // This Main keeps no reference: everything it needs for create_ticket is parsed from the approval message itself.
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("plan", CARD);
    if (last.role === "user" && last.text.includes("approved this plan")) {
      const line = /saved with the plan: (\{.*\})/.exec(last.text)?.[1];
      assert.ok(line !== undefined, "the approval names the create_ticket arguments");
      return call("create_ticket", JSON.parse(line) as JsonObject);
    }
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), builtin: builtinHome(), planApproval: "on", ...GATED }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const pending = await core.read({ kind: "plans" });
    assert.equal(pending.length, 1);
    const card = pending[0]!;
    assert.equal(card.source, "plan");
    assert.deepEqual(card.origin, { triggerRef: triggerRefOf(SOURCE, trigger.triggerId), brief: BRIEF, threadKey: trigger.threadKeys[0] });

    // The person approves later; Main's only input is the admission, which carries the saved arguments.
    assert.equal((await core.planDecision({ source: "plan", id: card.planId!, rev: card.rev, decision: "approve" })).state, "approved");
    const opened = await waitForValue(async () => (await core.read({ kind: "tickets", limit: 5 })).items[0], "the Ticket to open from the saved arguments");
    const view = await core.read({ kind: "ticket", ticketId: opened.ticketId });
    assert.equal(view?.plan?.state, "approved");
    assert.equal(view?.plan?.approvedBy, "owner");
  });
});

test("the workspace Main names is saved with the plan and handed back at approval", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("plan", { ...CARD, workspace: { path: "/tmp/pivot-plan-origin-repo", branch: "pivot/plan-origin" } });
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), builtin: builtinHome(), planApproval: "on", ...GATED }, async ({ core, messenger, probe }) => {
    await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const card = (await core.read({ kind: "plans" }))[0]!;
    assert.deepEqual(card.origin?.workspace, { path: "/tmp/pivot-plan-origin-repo", branch: "pivot/plan-origin" });
  });
});

test("a rev's origin is fixed: an unchanged write cannot swap it, and a new request needs a new rev", OPTIONS, async () => {
  const results: string[] = [];
  let planId = "";
  let phase: "first" | "noRev" | "withRev" | "same" = "first";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      if (phase === "first") {
        phase = "noRev";
        return call("plan", CARD);
      }
      if (phase === "noRev") return call("plan", { planId, ...CARD });
      if (phase === "withRev") return call("plan", { planId, rev: 1, ...CARD });
      return call("plan", { planId, rev: 2, ...CARD });
    }
    if (last.role === "toolResult") {
      results.push(last.text);
      const found = /^plan (plan-\S+) rev/.exec(last.text)?.[1];
      if (found !== undefined && planId === "") {
        planId = found;
        phase = "noRev";
      }
    }
    return say("done");
  });
  await withPivot({ main, executor: createFakeExecutor(), builtin: builtinHome(), planApproval: "on", ...GATED }, async ({ core, messenger, probe }) => {
    const first = await messenger.emit({ text: BRIEF });
    await probe.mainIdle();
    const card = (await core.read({ kind: "plans" }))[0]!;
    assert.deepEqual(card.origin, { triggerRef: triggerRefOf(SOURCE, first.triggerId), brief: BRIEF, threadKey: first.threadKeys[0] });
    // A new request writes the same card: the origin would change, so it is a change and needs the rev.
    const second = await messenger.emit({ text: `${BRIEF}, again` });
    await probe.mainIdle();
    assert.ok(results.some((text) => text.startsWith("invalid_input") && text.includes("plan: the card is at rev 1; pass rev 1 to replace it")), "an origin change without its rev is refused");
    assert.deepEqual((await core.read({ kind: "plans" }))[0]?.origin, card.origin, "the first rev's origin is untouched");
    // With the rev it becomes a new revision, bound to the new request.
    phase = "withRev";
    const third = await messenger.emit({ text: `${BRIEF}, once more` });
    await probe.mainIdle();
    const revised = (await core.read({ kind: "plans" }))[0]!;
    assert.equal(revised.rev, 2);
    assert.equal(revised.origin?.triggerRef, triggerRefOf(SOURCE, third.triggerId), "the new revision carries the new request");
    assert.notEqual(revised.origin?.triggerRef, triggerRefOf(SOURCE, second.triggerId));
  });
});
