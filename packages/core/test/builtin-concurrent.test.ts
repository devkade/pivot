import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { createFakeExecutorConversation, makeAssignment } from "@pivot/extension-api/testing";
import type { ExecutorContext, ExecutorCore, Report } from "@pivot/extension-api";
import { BUILTIN_EXTENSION_NAME, createBuiltinExecutor } from "../src/builtin-executor.ts";

const WAIT_MS = 2000;

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

function within<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), WAIT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const NO_CLAIMS = { read: async () => undefined, put: async () => {} };

function makeCore(onReport?: (report: Report) => void) {
  const reports: Report[] = [];
  const core: ExecutorCore = {
    async report(report: Report) {
      reports.push(report);
      onReport?.(report);
    },
    async progress() {
      return "relayed";
    },
  };
  return { core, reports };
}

function contextOf(core: ExecutorCore, ticketId: string, conversation: ExecutorContext["conversation"]): ExecutorContext {
  return { core, workDir: `/w/${ticketId}`, ticketId, claim: { read: async () => undefined, put: async () => {} }, conversation };
}

function readyReport(ticketId: string): Report {
  return { ticketId, state: "ready", text: "done", evidence: "cat ok" };
}

test("PE1: two Tickets on one executor keep their nudges, reports, work directories and stops apart", async () => {
  const executor = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h" });
  const aFailed = gate();
  const bRelease = gate();
  const { core, reports } = makeCore((report) => {
    if (report.ticketId === "a" && report.state === "failed") aFailed.open();
  });
  const convA = createFakeExecutorConversation(async () => ({ status: "answered", reported: false }));
  const convB = createFakeExecutorConversation(async () => {
    await bRelease.promise;
    await core.report(readyReport("b"));
    return { status: "answered", reported: true };
  });
  await executor.start(makeAssignment({ ticketId: "a" }), contextOf(core, "a", convA));
  await executor.start(makeAssignment({ ticketId: "b" }), contextOf(core, "b", convB));
  await within(aFailed.promise, "a's failed Report");
  await executor.stop("a", contextOf(core, "a", undefined));
  bRelease.open();
  await executor.whenIdle();

  assert.deepEqual(convA.submissions.map((s) => s.submissionKey), ["assign:1", "nudge:1:1", "nudge:1:2"]);
  assert.deepEqual(convB.submissions.map((s) => s.submissionKey), ["assign:1"]);
  assert.deepEqual(reports.map((r) => [r.ticketId, r.state]), [
    ["a", "failed"],
    ["b", "ready"],
  ]);

  const profileA = executor.agentProfile!(makeAssignment({ ticketId: "a" }));
  const profileB = executor.agentProfile!(makeAssignment({ ticketId: "b" }));
  assert.equal(profileA.workDir, join("/w", "a"));
  assert.equal(profileB.workDir, join("/w", "b"));
  assert.notEqual(profileA.workDir, profileB.workDir);
  assert.deepEqual(profileA.extensions, [BUILTIN_EXTENSION_NAME]);
  assert.deepEqual(profileB.extensions, profileA.extensions);
});

test("PE2: an aborted run ends its loop with no nudge and no Report while another Ticket runs", async () => {
  const executor = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h" });
  const bRelease = gate();
  const { core, reports } = makeCore();
  const convA = createFakeExecutorConversation(async () => ({ status: "aborted", reported: false }));
  const convB = createFakeExecutorConversation(async () => {
    await bRelease.promise;
    await core.report(readyReport("b"));
    return { status: "answered", reported: true };
  });

  await executor.start(makeAssignment({ ticketId: "b" }), { core, workDir: "/w/b", ticketId: "b", claim: NO_CLAIMS, conversation: convB });
  await executor.start(makeAssignment({ ticketId: "a" }), { core, workDir: "/w/a", ticketId: "a", claim: NO_CLAIMS, conversation: convA });
  bRelease.open();
  await within(executor.whenIdle(), "both loops to settle");

  assert.deepEqual(convA.submissions.map((s) => s.submissionKey), ["assign:1"]);
  assert.deepEqual(convB.submissions.map((s) => s.submissionKey), ["assign:1"]);
  assert.deepEqual(reports.map((r) => [r.ticketId, r.state]), [["b", "ready"]]);
});

test("PE3: concurrent starts run both loops; a repeat start is a no-op and a new handle cancels only the old loop", async () => {
  const executor = createBuiltinExecutor({ workRoot: "/w", agentHome: "/h" });
  const oldA = gate();
  const { core, reports } = makeCore();
  const convA1 = createFakeExecutorConversation(async () => {
    await oldA.promise;
    return { status: "answered", reported: false };
  });
  const convA2 = createFakeExecutorConversation(async () => {
    await core.report(readyReport("a"));
    return { status: "answered", reported: true };
  });
  const convB = createFakeExecutorConversation(async () => {
    await core.report(readyReport("b"));
    return { status: "answered", reported: true };
  });

  await Promise.all([
    executor.start(makeAssignment({ ticketId: "a" }), { core, workDir: "/w/a", ticketId: "a", claim: NO_CLAIMS, conversation: convA1 }),
    executor.start(makeAssignment({ ticketId: "b" }), { core, workDir: "/w/b", ticketId: "b", claim: NO_CLAIMS, conversation: convB }),
  ]);
  assert.deepEqual(convA1.submissions.map((s) => s.submissionKey), ["assign:1"]);

  await executor.start(makeAssignment({ ticketId: "a" }), { core, workDir: "/w/a", ticketId: "a", claim: NO_CLAIMS, conversation: convA1 });
  assert.deepEqual(convA1.submissions.map((s) => s.submissionKey), ["assign:1"]);

  await executor.start(makeAssignment({ ticketId: "a" }), { core, workDir: "/w/a", ticketId: "a", claim: NO_CLAIMS, conversation: convA2 });
  assert.deepEqual(convA2.submissions.map((s) => s.submissionKey), ["assign:1"]);

  oldA.open();
  await within(executor.whenIdle(), "all loops to settle");

  assert.deepEqual(convA1.submissions.map((s) => s.submissionKey), ["assign:1"]);
  assert.deepEqual(reports.map((r) => [r.ticketId, r.state]).sort(), [
    ["a", "ready"],
    ["b", "ready"],
  ]);
});
