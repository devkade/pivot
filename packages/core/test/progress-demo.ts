// A scripted relay demonstration, not a real-model verification: node packages/core/test/progress-demo.ts.
// The core, tool, Report commit and outbox are real; the models and messenger are test doubles.
import type { ExecutorExtension } from "@pivot/extension-api";
import { waitUntil } from "@pivot/extension-api/testing";
import { call, observedTelemetry, parseReport, parseTrigger, say, scripted, withPivot } from "./kit.ts";

const executor: ExecutorExtension = {
  kind: "executor", name: "demo-executor", description: "A demo executor.",
  agentProfile: () => ({ extensions: [], prompt: "Do the work and report.", workDir: "/tmp/pivot-progress-demo" }),
  async start(assignment, context) { await context.conversation!.submit(assignment.brief, "assign:1"); },
  async deliver() {}, async stop() {},
};
const main = scripted((last) => {
  const trigger = parseTrigger(last.text);
  if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "make the nightly index job idempotent" });
  const report = parseReport(last.text);
  if (report) return call("reply", { threadKey: report.thread, text: report.body });
  return say("ok");
});
const clock = { t: Date.now() };
let turn = 0;
const exec = scripted(() => {
  turn += 1;
  if (turn === 1) return call("progress", { text: "The retry path duplicates writes. Regression tests now reproduce it; the fix will retain the old reader." });
  if (turn === 2) {
    clock.t += 180_000;
    return call("progress", { text: "The fix is pushed. Running the job twice produces one index; CI passed and the pull request is open." });
  }
  if (turn === 3) return call("report", { state: "ready", text: "The job is idempotent; the pull request awaits review." });
  return say("finished");
});
const telemetry = observedTelemetry();
await withPivot({ main, exec, executor, telemetry, now: () => clock.t }, async ({ core, messenger }) => {
  await messenger.emit({ text: "make the nightly index job idempotent" });
  await telemetry.waitEnded("pivot.ticket");
  await waitUntil(() => messenger.openedThreads.length > 0 && messenger.posts(messenger.openedThreads[0]!.threadKey).length >= 3, "the relayed reports");
  const entries = (await core.entries({ conversation: "main", limit: 30 })).items.filter((entry) => entry.report !== undefined);
  console.log("== interim reports Main receives ==");
  for (const entry of entries.filter((entry) => entry.report?.state === "progress").reverse()) console.log(entry.report?.text);
  console.log("== thread ==");
  for (const post of messenger.posts(messenger.openedThreads[0]!.threadKey)) console.log(post.text);
});
