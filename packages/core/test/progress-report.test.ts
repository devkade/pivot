import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPrompt } from "../src/prompt-files.ts";
import { call, observedTelemetry, openedIn, parseReport, parseTrigger, say, scripted, withPivot } from "./kit.ts";
import { newTicket } from "./follow-kit.ts";
import type { ExecutorExtension } from "@pivot/extension-api";

const executor: ExecutorExtension = {
  kind: "executor", name: "progress-report-test", description: "A progress-report test executor.",
  agentProfile: () => ({ extensions: [], prompt: "Do the work and report.", workDir: "/tmp/pivot-progress-report-test" }),
  async start(assignment, context) { await context.conversation!.submit(assignment.brief, "assign:1"); },
  async deliver() {}, async stop() {},
};

test("queued progress and passive idle both keep their acceptance time while Main is busy", { timeout: 30_000 }, async () => {
  const hold = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const main = scripted(async () => { await hold.promise; return say("ok"); });
  const quiet: ExecutorExtension = {
    kind: "executor", name: "quiet", description: "Reports on demand.",
    async start() { started.resolve(); }, async deliver() {}, async stop() {},
  };
  let now = Date.now() - 60_000;
  await withPivot({ main, executor: quiet, now: () => now }, async (pivot) => {
    const { ticketId } = await newTicket(pivot, () => started.promise);
    try {
      await pivot.messenger.emit({ text: "hold", addressed: true });
      await main.whenCalls(1);
      await pivot.core.report({ ticketId, state: "progress", text: "queued" });
      now += 1;
      await pivot.core.report({ ticketId, state: "idle", text: "passive" });
      const pending = await pivot.core.entries({ conversation: "main" });
      assert.deepEqual(pending.items.flatMap((item) => item.report ? [item.report.state] : []), ["idle"]);
    } finally {
      hold.resolve();
    }
    await main.whenCalls(2);
    const page = await pivot.core.entries({ conversation: "main" });
    const reports = page.items.filter((item) => item.report).sort((a, b) => a.at - b.at);
    assert.deepEqual(reports.map((item) => [item.report?.state, item.at]), [["progress", now - 1], ["idle", now]]);
    assert.deepEqual(reports.map((item) => item.report?.receivedAt), [now - 1, now]);
  });
});

test("progress reports batch findings, have one identity and never become an outcome", { timeout: 30_000 }, async () => {
  const main = scripted((last) => {
    const opened = openedIn(last);
    if (opened) return call("reply", { threadKey: opened.thread, text: "started" });
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "inspect compatibility" });
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
    return say("ok");
  });
  const clock = { t: Date.now() };
  const batch = "Found an old-format reader. Keep it for stored history. Regression tests now cover both formats.";
  let turn = 0;
  const exec = scripted(() => {
    turn += 1;
    if (turn === 1) return call("progress", { text: batch });
    if (turn === 2) { clock.t += 3 * 60_000; return call("progress", { text: batch }); }
    if (turn === 3) return call("progress", { text: "The fix is pushed and CI passed. The pull request is ready for review." });
    if (turn === 4) return call("report", { state: "ready", text: "done" });
    return say("finished");
  });
  const telemetry = observedTelemetry();
  await withPivot({ main, exec, executor, telemetry, now: () => clock.t }, async ({ core, messenger }) => {
    await messenger.emit({ text: "inspect compatibility" });
    await telemetry.waitEnded("pivot.ticket");
    await telemetry.waitEnded("pivot.outbox.send", 4);
    const reports = (await core.entries({ conversation: "main", limit: 30 })).items.filter((item) => item.report !== undefined);
    const progress = reports.filter((item) => item.report?.state === "progress");
    assert.equal(progress.length, 2, "only two distinct reports reach Main, with no fifteen-minute heartbeat window");
    assert.ok(progress.every((item) => item.report?.note !== true && item.report?.heartbeat !== true), "new reports have no legacy kind flags");
    assert.ok(progress.some((item) => item.report?.text === batch), "the full text reaches Main without a note prefix");
    assert.ok(main.calls.every((item) => !item.text.includes("a note from the executor")), "Main reads one identity");
    assert.equal(reports.filter((item) => item.report?.state === "ready").length, 1);
    const posts = messenger.posts(messenger.openedThreads[0]!.threadKey).map((post) => post.text);
    assert.equal(posts.filter((text) => text === batch).length, 1, "a repeated batch is not relayed twice");
  });
});

test("a progress-only run is continued by the built-in self-check, never mistaken for an outcome", { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-interim-"));
  let turn = 0;
  const exec = scripted(() => {
    turn += 1;
    return turn === 1
      ? call("progress", { text: "The old reader is still needed; compatibility tests now cover it." })
      : call("report", { state: "ready", text: "done after continuation" });
  });
  const main = scripted((last) => {
    const opened = openedIn(last);
    if (opened) return say("ok");
    const trigger = parseTrigger(last.text);
    return trigger ? call("create_ticket", { triggerRef: trigger.ref, brief: "inspect compatibility" }) : say("ok");
  });
  const telemetry = observedTelemetry();
  try {
    await withPivot({ main, exec, builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home"), maxTurns: 1 }, telemetry }, async ({ core, messenger }) => {
      await messenger.emit({ text: "inspect compatibility" });
      await telemetry.waitEnded("pivot.ticket");
      assert.ok(exec.calls.some((item) => item.text.includes("The run was cut off before you finished")), "a progress-only run still needs its outcome");
      const reports = (await core.entries({ conversation: "main", limit: 30 })).items.filter((item) => item.report !== undefined);
      assert.equal(reports.filter((item) => item.report?.state === "progress").length, 1);
      assert.equal(reports.filter((item) => item.report?.text === "done after continuation").length, 1);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("progress guidance replaces timer-driven heartbeat and separate news instructions", () => {
  const tool = readPrompt("tools/progress.md");
  const executorPrompt = readPrompt("executor.md");
  const main = readPrompt("main.md");
  assert.match(tool, /never on a timer/i);
  assert.match(tool, /pull request/i);
  assert.match(tool, /not a step or stage update/i, "progress means a meaningful report, not a change of step");
  assert.match(tool, /stage completions included/i, "stage completions fold into one report, not one report each");
  assert.match(executorPrompt, /meaningful/i);
  assert.doesNotMatch(tool, /fifteen-minute|Add note|when a run starts|interim/);
  assert.doesNotMatch(executorPrompt, /interim/);
  assert.doesNotMatch(main, /a note from the executor|progress is a heartbeat|interim report/);
});
