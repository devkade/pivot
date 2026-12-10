import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { waitForValue } from "@pivot/extension-api/testing";
import type { PlanInput } from "../src/api.ts";
import { ticketIdOf } from "../src/ids.ts";
import { judgeCheck } from "../src/plan-check-evaluate.ts";
import { runCommand } from "../src/plan-check-run.ts";
import { call, deferred, parseTrigger, say, scripted, SOURCE, withPivot, type Started } from "./kit.ts";

const PLAN: PlanInput = {
  goal: "Produce the checked artifact",
  deliverables: [{ path: "note.txt", kind: "file" }],
  criteria: [{ id: "C1", statement: "the note exists", kind: "artifact", check: { path: "note.txt" } }],
  stop: "the checks pass",
};

async function withPlan(plan: PlanInput, body: (pivot: Started, ticketId: string, dir: string) => Promise<void>) {
  const workRoot = mkdtempSync(join(tmpdir(), "pivot-judgement-work-"));
  const agentHome = mkdtempSync(join(tmpdir(), "pivot-judgement-home-"));
  const gate = deferred();
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    return trigger ? call("create_ticket", { triggerRef: trigger.ref, brief: "Check the artifact", plan: plan as never }) : say("done");
  });
  const exec = scripted(async () => {
    await gate.promise;
    return say("done");
  });
  try {
    await withPivot({ main, exec, builtin: { workRoot, agentHome }, planApproval: "off" }, async (pivot) => {
      try {
        const trigger = await pivot.messenger.emit({ text: "Check the artifact" });
        await pivot.probe.mainIdle();
        const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
        const view = await waitForValue(async () => {
          const ticket = await pivot.core.read({ kind: "ticket", ticketId });
          return ticket?.assignments === 1 && ticket.workingDir ? ticket : undefined;
        }, "the Assignment to start");
        await body(pivot, ticketId, view.workingDir!);
      } finally {
        gate.resolve();
      }
    });
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
    rmSync(agentHome, { recursive: true, force: true });
  }
}

test("an artifact cannot use a symbolic-link parent to count a file outside the Assignment", async () => {
  const root = mkdtempSync(join(tmpdir(), "pivot-judgement-link-"));
  const outside = mkdtempSync(join(tmpdir(), "pivot-judgement-outside-"));
  try {
    writeFileSync(join(outside, "note.txt"), "outside");
    symlinkSync(outside, join(root, "linked"));
    const result = await judgeCheck({ path: "linked/note.txt" }, root);
    assert.equal(result.status, "unmet");
    assert.match(result.detail!, /symbolic link/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("a command whose exited parent leaves a pipe open still times out instead of passing", { skip: process.platform === "win32" }, async () => {
  // The process-group timeout uses the platform clock because the child and inherited pipes live outside JS timers.
  const script = `require('node:child_process').spawn(process.execPath, ['-e', "require('node:fs').watch('.', () => {})"], { stdio: 'inherit' }); process.exit(0);`;
  const result = await runCommand([process.execPath, "-e", script], tmpdir(), 500, undefined);
  assert.ok("error" in result);
  assert.match(result.error, /timed out/);
});

test("a held ready replay remains held and a rejected attempt keeps its blocking question", { timeout: 30_000 }, async () => {
  await withPlan({ ...PLAN, criteria: [...PLAN.criteria, { id: "C2", statement: "the owner reads the note", kind: "owner", check: { reason: "requires a person" } }] }, async ({ core }, ticketId, dir) => {
    writeFileSync(join(dir, "note.txt"), "note");
    const input = { ticketId, state: "ready" as const, text: "done", evidence: "note.txt" };
    const held = await core.report(input);
    assert.equal(held.result, "held");
    if (held.result === "held") Object.assign(held.awaiting[0]!.check, { reason: "reader changed it" });
    assert.deepEqual((await core.read({ kind: "ticket", ticketId }))?.plan?.criteria[1]?.check, { reason: "requires a person" });
    const first = await core.read({ kind: "ticket", ticketId });
    assert.equal(first?.questions.length, 1);
    assert.equal((await core.report(input)).result, "held", "a replay must return the judgement, not silently ignore an unfinished Report");
    assert.deepEqual((await core.read({ kind: "ticket", ticketId }))?.questions, first?.questions);
    rmSync(join(dir, "note.txt"));
    const rejected = await core.report({ ...input, text: "try again" });
    assert.equal(rejected.result, "rejected");
    const after = await core.read({ kind: "ticket", ticketId });
    assert.equal(after?.status, "blocked", "an unsuccessful ready attempt does not withdraw the owner's question");
    assert.deepEqual(after?.questions, first?.questions);
    assert.equal(after?.outcome, undefined);
  });
});

test("replaying the third rejection preserves its Inbox escalation", { timeout: 30_000 }, async () => {
  await withPlan(PLAN, async ({ core }, ticketId) => {
    for (const text of ["first", "second"]) {
      const result = await core.report({ ticketId, state: "ready", text });
      assert.equal(result.result, "rejected");
      if (result.result === "rejected") assert.equal(result.retry, "returned");
    }
    const input = { ticketId, state: "ready" as const, text: "third" };
    const escalated = await core.report(input);
    assert.equal(escalated.result, "rejected");
    if (escalated.result === "rejected") assert.equal(escalated.retry, "escalated");
    assert.deepEqual(await core.report(input), escalated);
    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.questions.length, 1);
    assert.equal(view?.status, "blocked");
    assert.equal(view?.outcome, undefined);
  });
});

test("a newer progress Report supersedes a ready Report while its check runs", { timeout: 30_000 }, async () => {
  const script = `const fs = require('node:fs'); const watcher = fs.watch('.', () => { if (fs.existsSync('release')) watcher.close(); }); fs.writeFileSync('checking', '');`;
  const plan: PlanInput = { ...PLAN, criteria: [{ id: "C1", statement: "the check succeeds", kind: "command", check: { cmd: [process.execPath, "-e", script] } }] };
  await withPlan(plan, async ({ core }, ticketId, dir) => {
    const ready = core.report({ ticketId, state: "ready", text: "old result" });
    try {
      await waitForValue(() => existsSync(join(dir, "checking")) ? true : undefined, "the check to start");
      assert.equal((await core.report({ ticketId, state: "progress", text: "new work is in progress" })).result, "accepted");
    } finally {
      writeFileSync(join(dir, "release"), "");
    }
    assert.equal((await ready).result, "ignored");
    assert.equal((await core.read({ kind: "ticket", ticketId }))?.outcome, undefined);
  });
});

test("a failed output pattern returns the unchanged check and observed successful exit", { timeout: 30_000 }, async () => {
  const check = { cmd: [process.execPath, "-e", "console.log('actual: b,a')"], pattern: "expected: a,b" };
  const plan: PlanInput = { ...PLAN, criteria: [{ id: "C1", statement: "decisions are in stream order", kind: "command", check }] };
  await withPlan(plan, async ({ core }, ticketId) => {
    const result = await core.report({ ticketId, state: "ready", text: "done" });
    assert.equal(result.result, "rejected");
    if (result.result !== "rejected") return;
    assert.deepEqual(result.unmet[0]!.check, check);
    assert.equal(result.unmet[0]!.text, "decisions are in stream order");
    assert.match(result.unmet[0]!.detail, /exit 0, expected 0/);
    assert.match(result.unmet[0]!.detail, /output did not contain "expected: a,b"/);
    assert.ok(result.unmet[0]!.detail.includes(JSON.stringify("actual: b,a\n")));
    const returnedCheck = result.unmet[0]!.check;
    if ("cmd" in returnedCheck) returnedCheck.cmd[0] = "reader changed it";
    assert.deepEqual((await core.read({ kind: "ticket", ticketId }))?.plan?.criteria[0]?.check, check);
  });
});

test("a timeout retains partial output and stays unavailable rather than claiming an exit code", async () => {
  const cmd = [process.execPath, "-e", "console.log('checking receipt order'); require('node:fs').watch('.', () => {})"];
  const result = await judgeCheck({ cmd }, tmpdir(), 1_000);
  assert.equal(result.status, "pending");
  assert.match(result.detail!, /timed out after 1000ms/);
  assert.ok(result.detail!.includes(JSON.stringify("checking receipt order\n")));
  assert.doesNotMatch(result.detail!, /exit \d/);
});
