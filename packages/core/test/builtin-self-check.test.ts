import assert from "node:assert/strict";
import { test } from "node:test";
import { makeAssignment, waitForValue } from "@pivot/extension-api/testing";
import { inputText, profilePrompt, type ExecutorConversation, type Report, type RunOutcome } from "@pivot/extension-api";
import fc from "fast-check";
import { BUILTIN_EXTENSION_NAME, createBuiltinExecutor } from "../src/builtin-executor.ts";
import { CONTINUE_TEXT, MAX_CONTINUES, NUDGE_TEXT, RESUME_AFTER_MINUTES } from "../src/builtin-self-check.ts";
import { modelFailure } from "../src/overflow.ts";
import { makeBuiltinAdapter } from "./builtin-adapter.ts";

function harness(options: { readonly jobRunning?: boolean; readonly waits?: number[]; readonly holdSleep?: boolean } = {}) {
  const adapter = makeBuiltinAdapter(options);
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

// A run that ends with work of its own still going is waiting, not unfinished: a run that ends with
// its own command still running is waiting, and the job's end is what starts the next run.
test("a run that ends with a job of the Ticket running ends the loop with no nudge and no failed Report", async () => {
  const { adapter, reports, base } = harness({ jobRunning: true });
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions.map((s) => s.submissionKey), ["assign:1"]);
  assert.deepEqual(reports, []);
});

test("the job's end starts the next run, which reports ready", async () => {
  const { adapter, reports, base } = harness({ jobRunning: true });
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  assert.deepEqual(reports, [], "the loop ended instead of nudging");

  // The delivery a job's end makes, on an Executor whose Ticket has no job left to wait on.
  const after = harness({ jobRunning: false });
  after.adapter.driver.script("t1", [{ state: "ready", text: "the command finished", evidence: "exit 0" }]);
  await after.adapter.extension.deliver?.("t1", "[job j1 finished] exit 0", after.base, { key: "job:j1" });
  await after.adapter.driver.settle();
  assert.deepEqual(after.reports.map((r) => r.state), ["ready"]);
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
        async reads() {
          return true;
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
  adapter.driver.script("t1", [{ state: "progress", text: "testing" }], { end: { status: "unanswered", reason: "turn_limit" } });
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

const OVERFLOW = "The request exceeds the model's context window.";
test("a request too large for the provider needs compaction even when the relay suggests a retry", () => {
  assert.equal(modelFailure("400 decoded body exceeds 50331648 bytes"), "overflow");
  assert.equal(modelFailure("upstream_error: upstream SSE stream failed"), "transient");
  assert.equal(modelFailure("503 Service Unavailable: The request exceeds the model's context window."), "overflow");
  assert.equal(modelFailure("invalid API key"), "other");
});

const RATE_LIMIT = "429 Too many requests, please retry later";

// #341: a provider refusing a conversation that no longer fits got the same prompt again 25 times in two minutes. A
// refusal that cannot pass is not resumed; one that may pass is, after the waits of RESUME_AFTER_MINUTES.
test("a model_error that cannot pass is not resumed: one failed Report names the provider's words", async () => {
  const waits: number[] = [];
  const { adapter, reports, base } = harness({ waits });
  adapter.driver.script("t1", [], { end: { status: "unanswered", reason: "model_error", detail: "400 invalid request: prompt exceeds max length" } });
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions.map((s) => s.submissionKey), ["assign:1"]);
  assert.deepEqual(waits, []);
  assert.deepEqual(reports.map((r) => r.state), ["failed"]);
  assert.match(reports[0]!.text, /prompt exceeds max length/);
});

test("the refusal text of #341 is not resumed either", async () => {
  const waits: number[] = [];
  const { adapter, reports, base } = harness({ waits });
  adapter.driver.script("t1", [], { end: { status: "unanswered", reason: "model_error", detail: OVERFLOW } });
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions.map((s) => s.submissionKey), ["assign:1"]);
  assert.deepEqual(waits, []);
  assert.deepEqual(reports.map((r) => r.state), ["failed"]);
});

test("a model_error with no error text is not resumed", async () => {
  const { adapter, reports, base } = harness();
  adapter.driver.script("t1", [], { end: { status: "unanswered", reason: "model_error" } });
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions.map((s) => s.submissionKey), ["assign:1"]);
  assert.deepEqual(reports.map((r) => r.state), ["failed"]);
});

test("a rate limit is resumed after 1, 5, 15 and 30 minutes, then the Ticket ends with a failed Report", async () => {
  const waits: number[] = [];
  const { adapter, reports, base } = harness({ waits });
  for (let i = 0; i <= RESUME_AFTER_MINUTES.length; i++) {
    adapter.driver.script("t1", [], { end: { status: "unanswered", reason: "model_error", detail: RATE_LIMIT } });
  }
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  const submissions = adapter.conversationFor("t1").submissions;
  assert.deepEqual(submissions.map((s) => s.submissionKey), ["assign:1", "resume:1:1", "resume:1:2", "resume:1:3", "resume:1:4"]);
  assert.equal(submissions[1]!.input, CONTINUE_TEXT);
  assert.deepEqual(waits, [60_000, 300_000, 900_000, 1_800_000]);
  assert.deepEqual(reports.map((r) => r.state), ["failed"]);
  assert.match(reports[0]!.text, /429/);
});

test("a rate limit that passes after one wait lets the session finish", async () => {
  const waits: number[] = [];
  const { adapter, reports, base } = harness({ waits });
  adapter.driver.script("t1", [], { end: { status: "unanswered", reason: "model_error", detail: RATE_LIMIT } });
  adapter.driver.script("t1", [{ state: "ready", text: "done", evidence: "ok" }]);
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await adapter.driver.settle();
  assert.deepEqual(waits, [60_000]);
  assert.deepEqual(reports.map((r) => r.state), ["ready"]);
});

test("a Ticket stopped while its resume waits ends the loop at once: no resume, no Report", async () => {
  const waits: number[] = [];
  const { adapter, reports, base } = harness({ waits, holdSleep: true });
  adapter.driver.script("t1", [], { end: { status: "unanswered", reason: "model_error", detail: RATE_LIMIT } });
  await adapter.extension.start(makeAssignment({ ticketId: "t1" }), base);
  await waitForValue(async () => (waits.length === 1 ? { value: true } : undefined), "the resume wait");
  await adapter.extension.stop?.("t1", base);
  await adapter.driver.settle();
  assert.deepEqual(adapter.conversationFor("t1").submissions.map((s) => s.submissionKey), ["assign:1"]);
  assert.deepEqual(reports, []);
});

test("98d98d1e: unanswered cutoffs continue within their own budget unless the run reported", async () => {
  const cutoff = fc.constant("turn_limit");
  const priorCutoffs = fc.array(cutoff, { maxLength: 3 });
  await fc.assert(fc.asyncProperty(priorCutoffs, cutoff, fc.boolean(), fc.boolean(), async (prior, reason, reported, nudgeFirst) => {
    const reports: Report[] = [];
    const core = { async report(report: Report) { reports.push(report); }, async progress() { return "relayed" as const; } };
    const cutoffOutcome = (reason: string, reported: boolean): RunOutcome => ({ status: "unanswered", reason, reported });
    const outcomes: RunOutcome[] = [
      ...(nudgeFirst ? [{ status: "answered", reported: false } as const] : []),
      ...prior.map((reason) => cutoffOutcome(reason, false)),
      cutoffOutcome(reason, reported),
      { status: "answered", reported: true },
    ];
    const inputs: string[] = [];
    const conversation: ExecutorConversation = {
      async submit(input) {
        const outcome = outcomes[inputs.length] ?? { status: "aborted", reported: false };
        inputs.push(inputText(input));
        return { outcome: Promise.resolve(outcome) };
      },
      async reads() {
        return true;
      },
    };
    const executor = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h" });
    await executor.start(makeAssignment({ ticketId: "t1", brief: "work" }), execCtx(core, conversation));
    await executor.whenIdle();

    const exhausted = !reported && prior.length === 3;
    const continuations = prior.length + Number(!reported && !exhausted);
    assert.match(inputs[0]!, /^work(?:\s|$)/);
    assert.deepEqual(inputs.slice(1), [...(nudgeFirst ? [NUDGE_TEXT] : []), ...Array.from({ length: continuations }, () => CONTINUE_TEXT)]);
    assert.deepEqual(reports.map(({ ticketId, state }) => [ticketId, state]), exhausted ? [["t1", "failed"]] : []);
    if (exhausted) assert.ok(reports[0]!.text.includes(reason), "the failure names the last cutoff reason");
  }), {
    seed: 98981,
    examples: [
      [["turn_limit", "turn_limit", "turn_limit"], "turn_limit", false, true],
      [["turn_limit", "turn_limit", "turn_limit"], "turn_limit", true, true],
    ],
  });
});

test("a ready Report still ends the Ticket: no continue and no nudge follows", async () => {
  const { adapter, reports, base } = harness();
  adapter.driver.script("t1", [{ state: "ready", text: "done", evidence: "pnpm test ok" }]);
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
