import assert from "node:assert/strict";
import { test } from "node:test";
import { readPrompt } from "../src/prompt-files.ts";
import { call, observedTelemetry, openedIn, parseReport, parseTrigger, say, scripted, withPivot } from "./kit.ts";
import type { ExecutorExtension } from "@pivot/extension-api";

const executor: ExecutorExtension = {
  kind: "executor", name: "interim-test", description: "An interim-report test executor.",
  agentProfile: () => ({ extensions: [], prompt: "Do the work and report.", workDir: "/tmp/pivot-interim-test" }),
  async start(assignment, context) { await context.conversation!.submit(assignment.brief, "assign:1"); },
  async deliver() {}, async stop() {},
};

test("interim reports batch findings, have one identity and never become an outcome", { timeout: 30_000 }, async () => {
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
    const interim = reports.filter((item) => item.report?.state === "progress");
    assert.equal(interim.length, 2, "only two distinct batches reach Main, with no fifteen-minute heartbeat window");
    assert.ok(interim.every((item) => item.report?.note !== true && item.report?.heartbeat !== true), "new reports have no legacy kind flags");
    assert.ok(interim.some((item) => item.report?.text === batch), "the full batch reaches Main without a note prefix");
    assert.ok(main.calls.every((item) => !item.text.includes("a note from the executor")), "Main reads one identity");
    assert.equal(reports.filter((item) => item.report?.state === "ready").length, 1);
    const posts = messenger.posts(messenger.openedThreads[0]!.threadKey).map((post) => post.text);
    assert.equal(posts.filter((text) => text === batch).length, 1, "a repeated batch is not relayed twice");
  });
});

test("interim guidance replaces timer-driven heartbeat and separate news instructions", () => {
  const tool = readPrompt("tools/progress.md");
  const executorPrompt = readPrompt("executor.md");
  const main = readPrompt("main.md");
  assert.match(tool, /batch/i);
  assert.match(tool, /never on a timer/i);
  assert.match(tool, /pull request/i);
  assert.match(executorPrompt, /meaningful/i);
  assert.doesNotMatch(tool, /fifteen-minute|Add note|when a run starts/);
  assert.doesNotMatch(main, /a note from the executor|progress is a heartbeat/);
});
