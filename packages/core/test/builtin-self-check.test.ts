import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { makeAssignment } from "@pivot/extension-api/testing";
import { profilePrompt, type ExecutorConversation, type Report, type RunOutcome } from "@pivot/extension-api";
import { BUILTIN_EXTENSION_NAME, createBuiltinExecutor } from "../src/builtin-executor.ts";
import { CONTINUE_TEXT, MAX_CONTINUES, MAX_MODEL_ERROR_CONTINUES, MAX_MODEL_ERRORS, MODEL_ERROR_BACKOFF_MS, NUDGE_TEXT } from "../src/builtin-self-check.ts";
import { makeBuiltinAdapter } from "./builtin-adapter.ts";

function harness() {
  const adapter = makeBuiltinAdapter();
  const reports: Report[] = [];
  const base = adapter.contextFor({ async report(r) { reports.push(r); }, async progress() { return "relayed" as const; } });
  return { adapter, reports, base };
}

test("a session that never reports is nudged twice, then the extension reports failed", async () => {
  const { adapter, reports, base } = harness();
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  const submissions = adapter.conversationFor("t1").submissions;
  assert.deepEqual(submissions.map((s) => s.submissionKey), ["assign:1", "nudge:1:1", "nudge:1:2"]);
  assert.equal(submissions[1]!.input, NUDGE_TEXT);
  assert.equal(reports.length, 1);
  assert.equal(reports[0]!.state, "failed");
  assert.equal(reports[0]!.ticketId, "t1");
});

test("a session that reports after one nudge is not failed", async () => {
  const { adapter, reports, base } = harness();
  adapter.driver.script("t1", []);
  adapter.driver.script("t1", [{ state: "ready", text: "done", evidence: "cat ok" }]);
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions.map((s) => s.submissionKey), ["assign:1", "nudge:1:1"]);
  assert.deepEqual(reports.map((r) => r.state), ["ready"]);
});

test("stop ends the nudge loop: no nudge and no failed report after it", async () => {
  const { adapter, reports, base } = harness();
  let release!: () => void;
  adapter.driver.script("t1", [], { gate: new Promise<void>((r) => (release = r)) });
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.extension.stop("t1", base);
  release();
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions.map((s) => s.submissionKey), ["assign:1"]);
  assert.deepEqual(reports, []);
});

test("agentProfile names the extension, the Ticket's work directory and maxTurns", async () => {
  const executor = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h", maxTurns: 7 });
  const profile = executor.agentProfile!(makeAssignment({ ticketId: "abc" }));
  assert.deepEqual(profile.extensions, [BUILTIN_EXTENSION_NAME]);
  assert.equal(profile.workDir, "/w/abc");
  assert.equal(profile.maxTurns, 7);
  assert.match(profilePrompt(profile), /report/);
});

test("start without a conversation handle rejects", async () => {
  const executor = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h" });
  await assert.rejects(
    executor.start(makeAssignment(), { core: { async report() {}, async progress() { return "relayed" as const; } }, workDir: "/w/t1", ticketId: "t1", claim: { read: async () => undefined, put: async () => {} } }),
  );
});

// Durable's side of a Ticket's conversation: one run per submission key whatever handle submits (the fixed request id).
// Each handle() is a fresh object, as the core hands out after a reopen.
function durableBacking(play: (key: string) => Promise<RunOutcome>) {
  const runs = new Map<string, { readonly outcome: Promise<RunOutcome> }>();
  const keys: string[] = [];
  return {
    keys,
    handle(): ExecutorConversation {
      return {
        async submit(_input, key) {
          let run = runs.get(key);
          if (!run) {
            keys.push(key);
            run = { outcome: play(key) };
            runs.set(key, run);
          }
          return run;
        },
      };
    },
  };
}

function execCtx(core: { report(r: Report): Promise<void>; progress(): Promise<"relayed"> }, conversation: ExecutorConversation) {
  return { core, workDir: "/w/t1", ticketId: "t1", claim: { read: async () => undefined, put: async () => {} }, conversation };
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((r) => (open = r));
  return { promise, open };
}

test("after a crash a new extension object re-walks the fixed keys and continues where the loop was", async () => {
  const reports: Report[] = [];
  const core = { async report(r: Report) { reports.push(r); }, async progress() { return "relayed" as const; } };
  const nudge1 = gate();
  const backing = durableBacking(async (key) => {
    if (key === "assign:1") return { status: "answered", reported: false };
    if (key === "nudge:1:1") {
      await nudge1.promise;
      return { status: "answered", reported: true };
    }
    throw new Error(`unexpected ${key}`);
  });
  const before = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h" });
  await before.start(makeAssignment({ ticketId: "t1" }), execCtx(core, backing.handle()));
  // The old process dies here: its loop waits on nudge:1 and is never heard from again.
  void before;
  const after = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h" });
  await after.start(makeAssignment({ ticketId: "t1" }), execCtx(core, backing.handle()));
  nudge1.open();
  await after.whenIdle();
  await before.whenIdle();
  assert.deepEqual(backing.keys, ["assign:1", "nudge:1:1"]);
  assert.deepEqual(reports, []);
});

test("an in-process reopen hands a new conversation handle: the old loop is cancelled, the new one carries on", async () => {
  const reports: Report[] = [];
  const core = { async report(r: Report) { reports.push(r); }, async progress() { return "relayed" as const; } };
  const first = gate();
  const backing = durableBacking(async (key) => {
    if (key === "assign:1") await first.promise;
    return { status: "answered", reported: false };
  });
  const executor = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h" });
  const assignment = makeAssignment({ ticketId: "t1" });
  await executor.start(assignment, execCtx(core, backing.handle()));
  await executor.start(assignment, execCtx(core, backing.handle()));
  first.open();
  await executor.whenIdle();
  assert.deepEqual(backing.keys, ["assign:1", "nudge:1:1", "nudge:1:2"]);
  // Two live loops would have reported failed twice.
  assert.deepEqual(reports.map((r) => r.state), ["failed"]);
});

test("the same conversation handle twice starts one loop", async () => {
  const reports: Report[] = [];
  const core = { async report(r: Report) { reports.push(r); }, async progress() { return "relayed" as const; } };
  const backing = durableBacking(async () => ({ status: "answered", reported: false }));
  const executor = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h" });
  const conversation = backing.handle();
  const assignment = makeAssignment({ ticketId: "t1" });
  await executor.start(assignment, execCtx(core, conversation));
  await executor.start(assignment, execCtx(core, conversation));
  await executor.whenIdle();
  assert.equal(reports.length, 1);
});

test("an unanswered run (a fault) counts as a nudge and ends in a failed Report instead of hanging", async () => {
  const reports: Report[] = [];
  const core = { async report(r: Report) { reports.push(r); }, async progress() { return "relayed" as const; } };
  const backing = durableBacking(async () => ({ status: "unanswered", reported: false }));
  const executor = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h" });
  await executor.start(makeAssignment({ ticketId: "t1" }), execCtx(core, backing.handle()));
  await executor.whenIdle();
  assert.deepEqual(backing.keys, ["assign:1", "nudge:1:1", "nudge:1:2"]);
  assert.deepEqual(reports.map((r) => [r.ticketId, r.state]), [["t1", "failed"]]);
});

test("a run that ended after a blocked or question Report is not nudged", async () => {
  const reports: Report[] = [];
  const core = { async report(r: Report) { reports.push(r); }, async progress() { return "relayed" as const; } };
  const backing = durableBacking(async () => ({ status: "answered", reported: true }));
  const executor = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h" });
  await executor.start(makeAssignment({ ticketId: "t1" }), execCtx(core, backing.handle()));
  await executor.whenIdle();
  assert.deepEqual(backing.keys, ["assign:1"]);
  assert.deepEqual(reports, []);
});

test("an aborted run ends the loop with no nudge", async () => {
  const reports: Report[] = [];
  const core = { async report(r: Report) { reports.push(r); }, async progress() { return "relayed" as const; } };
  const backing = durableBacking(async () => ({ status: "aborted", reported: false }));
  const executor = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h" });
  await executor.start(makeAssignment({ ticketId: "t1" }), execCtx(core, backing.handle()));
  await executor.whenIdle();
  assert.deepEqual(backing.keys, ["assign:1"]);
  assert.deepEqual(reports, []);
});

// The turn-cap fix (ticket 4d1a98966bb7e16e): a run the Host cut off is continued, not left to the nudge budget.
test("a run cut off at the turn limit after a progress Report is continued, not nudged or left hanging", async () => {
  const { adapter, reports, base } = harness();
  // Run 1 ends at the cap with a hand-sent `progress` Report in it: the exact shape that left a Ticket in `settle` for
  // ever before the fix. The ledger below (builtin-adapter) says `reported: false` for it, as the core now does.
  adapter.driver.script("t1", [{ state: "progress", text: "halfway" }], { end: { status: "unanswered", reason: "turn_limit" } });
  adapter.driver.script("t1", [{ state: "ready", text: "done" }]);
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  const submissions = adapter.conversationFor("t1").submissions;
  assert.deepEqual(submissions.map((s) => s.submissionKey), ["assign:1", "continue:1:1"]);
  assert.equal(submissions[1]!.input, CONTINUE_TEXT, "a cut-off run is told to continue, not asked to report");
  assert.deepEqual(reports.map((r) => r.state), ["progress", "ready"]);
});

test("a heartbeat-only run cut off at the turn limit is continued with the continue key", async () => {
  const { adapter, reports, base } = harness();
  adapter.driver.script("t1", [{ state: "progress", text: "testing" }], { end: { status: "unanswered", reason: "model_error" } });
  adapter.driver.script("t1", [{ state: "ready", text: "done" }]);
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions.map((s) => s.submissionKey), ["assign:1", "continue:1:1"]);
  assert.deepEqual(reports.map((r) => r.state), ["progress", "ready"]);
});

test("the continue budget is bounded: after MAX_CONTINUES cut-off runs the Ticket ends with a failed Report naming the reason", async () => {
  const { adapter, reports, base } = harness();
  for (let i = 0; i <= MAX_CONTINUES; i++) {
    adapter.driver.script("t1", [], { end: { status: "unanswered", reason: "turn_limit" } });
  }
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  const keys = adapter.conversationFor("t1").submissions.map((s) => s.submissionKey);
  assert.deepEqual(keys, ["assign:1", "continue:1:1", "continue:1:2", "continue:1:3"]);
  assert.deepEqual(reports.map((r) => r.state), ["failed"]);
  assert.match(reports[0]!.text, /turn_limit/);
  assert.match(reports[0]!.text, /cut off/);
});

test("provider failures in a row are continued with a doubling backoff, and the Ticket fails after MAX_MODEL_ERRORS of them", async () => {
  const { adapter, reports, base } = harness();
  for (let i = 0; i <= MAX_MODEL_ERRORS; i++) {
    adapter.driver.script("t1", [], { end: { status: "unanswered", reason: "model_error", progressed: false } });
  }
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions.map((s) => s.submissionKey), ["assign:1", "continue:1:1", "continue:1:2", "continue:1:3"]);
  assert.deepEqual(adapter.sleeps, [MODEL_ERROR_BACKOFF_MS, 2 * MODEL_ERROR_BACKOFF_MS, 4 * MODEL_ERROR_BACKOFF_MS]);
  assert.deepEqual(reports.map((r) => r.state), ["failed"]);
  assert.match(reports[0]!.text, /model_error/);
});

// allow-comment: fixenv-r trial 13 (2026-11-26): a continue that worked a while then failed again must not use up the count
test("a provider failure after a run that got working answers starts the count over instead of failing a working Ticket", async () => {
  const { adapter, reports, base } = harness();
  const failed = (progressed: boolean) => ({ end: { status: "unanswered" as const, reason: "model_error", progressed } });
  adapter.driver.script("t1", [], failed(true));
  adapter.driver.script("t1", [], failed(false));
  adapter.driver.script("t1", [], failed(false));
  adapter.driver.script("t1", [], failed(true));
  adapter.driver.script("t1", [], failed(false));
  adapter.driver.script("t1", [{ state: "ready", text: "done", evidence: "npm test ok" }]);
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  assert.equal(adapter.conversationFor("t1").submissions.length, 6);
  assert.deepEqual(adapter.sleeps, [1, 2, 4, 1, 2].map((n) => n * MODEL_ERROR_BACKOFF_MS));
  assert.deepEqual(reports.map((r) => r.state), ["ready"]);
});

test("a failure that follows every working answer still ends the Ticket after MAX_MODEL_ERROR_CONTINUES continues", async () => {
  const { adapter, reports, base } = harness();
  for (let i = 0; i <= MAX_MODEL_ERROR_CONTINUES; i++) adapter.driver.script("t1", [], { end: { status: "unanswered", reason: "model_error", progressed: true } });
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  assert.equal(adapter.conversationFor("t1").submissions.length, MAX_MODEL_ERROR_CONTINUES + 1);
  assert.deepEqual(reports.map((r) => r.state), ["failed"]);
  assert.match(reports[0]!.text, /failed 10 times on this Assignment/);
});

test("a run that failed long ago is continued without waiting again, as a Recovery re-walk reaches it", async () => {
  const { adapter, reports, base } = harness();
  adapter.driver.script("t1", [], { end: { status: "unanswered", reason: "model_error", progressed: false, endedAt: Date.now() - 10 * MODEL_ERROR_BACKOFF_MS } });
  adapter.driver.script("t1", [{ state: "ready", text: "done", evidence: "npm test ok" }]);
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  assert.deepEqual(adapter.sleeps, [], "the backoff had already passed");
  assert.deepEqual(reports.map((r) => r.state), ["ready"]);
});

test("stop ends a loop that is waiting out a backoff at once, with no continue after it", async () => {
  const reports: Report[] = [];
  const core = { async report(r: Report) { reports.push(r); }, async progress() { return "relayed" as const; } };
  const backing = durableBacking(async () => ({ status: "unanswered", reported: false, reason: "model_error", progressed: false }));
  const waiting = gate();
  const executor = createBuiltinExecutor({
    workRoot: "/w",
    agentHome: "/h",
    sleep: async (_ms, signal) => {
      waiting.open();
      await once(signal!, "abort");
    },
  });
  await executor.start(makeAssignment({ ticketId: "t1" }), execCtx(core, backing.handle()));
  await waiting.promise;
  await executor.stop("t1", execCtx(core, backing.handle()));
  await executor.whenIdle();
  assert.deepEqual(backing.keys, ["assign:1"]);
  assert.deepEqual(reports, []);
});

test("a ready Report still ends the Ticket: no continue and no nudge follows", async () => {
  const { adapter, reports, base } = harness();
  adapter.driver.script("t1", [{ state: "ready", text: "done", evidence: "npm test ok" }]);
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions.map((s) => s.submissionKey), ["assign:1"]);
  assert.deepEqual(reports.map((r) => r.state), ["ready"]);
});

// The recovery half of the turn-cap fix: a Ticket whose last run ended at the cap and whose loop is gone (the process
// died, no run is queued) is revived by nothing more than the core starting the Assignment again on open.
test("a fresh Executor object over a ledger whose only run ended at the turn limit continues it", async () => {
  const reports: Report[] = [];
  const core = { async report(r: Report) { reports.push(r); }, async progress() { return "relayed" as const; } };
  const cut = gate();
  const backing = durableBacking(async (key) => {
    if (key === "assign:1") {
      await cut.promise;
      return { status: "unanswered", reported: false, reason: "turn_limit" };
    }
    if (key === "continue:1:1") return { status: "answered", reported: true };
    throw new Error(`unexpected ${key}`);
  });
  const before = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h" });
  await before.start(makeAssignment({ ticketId: "t1" }), execCtx(core, backing.handle()));
  // The old process dies here: its loop waits on assign:1 and is never heard from again.
  void before;
  const after = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h" });
  await after.start(makeAssignment({ ticketId: "t1" }), execCtx(core, backing.handle()));
  cut.open();
  await after.whenIdle();
  await before.whenIdle();
  assert.deepEqual(backing.keys, ["assign:1", "continue:1:1"], "the reopened loop continued the cut-off run");
  assert.deepEqual(reports, [], "a continued run that reports needs no failed Report");
});
