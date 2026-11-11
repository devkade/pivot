// A demonstration, not a test: `node packages/core/test/progress-demo.ts`.
//
// It is the S10 loop end to end, without Discord: a throwaway Ticket's Executor Session heartbeat a few steps, the core
// stores and relays them, the Main Session answers each relay in the Ticket's thread, and the script prints the thread and
// what the core has stored for the Ticket. The same scripted Main and Executor the tests use stand in for the models; the
// code on the path (the progress tool, the Report commit, the throttle, the outbox) is the product's.
import type { ExecutorConversation, ExecutorExtension } from "@pivot/extension-api";
import { ticketIdOf } from "../src/ids.ts";
import { call, parseReport, parseTrigger, say, scripted, SOURCE, withPivot } from "./kit.ts";

const MIN = 60_000;
const clock = { t: Date.now() };
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(what: string, done: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (done()) return;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function profileExecutor() {
  const extension: ExecutorExtension = {
    kind: "executor",
    name: "demo-executor",
    description: "A demo executor.",
    agentProfile: () => ({ extensions: [], instructions: "Do the work, check it, report ready.", workDir: "/tmp/pivot-progress-demo" }),
    async start(assignment, context) {
      const conversation = context.conversation as ExecutorConversation;
      await conversation.submit(assignment.brief, "assign:1");
    },
    async deliver() {},
    async stop() {},
  };
  return extension;
}

// Main: one Ticket per trigger, and every Report (a heartbeat included) is posted in the thread the report names.
const main = scripted((last) => {
  const trigger = parseTrigger(last.text);
  if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "make the nightly index job idempotent" });
  const report = parseReport(last.text);
  if (report) return call("reply", { threadKey: report.thread, text: report.body });
  return say("ok");
});

// The Executor Session's turns. Each heartbeat is the `progress` tool call a real session makes; the turns that end in a
// dropped heartbeat are the throttle at work, and the last turn ends the run without a report so the Ticket stays open and
// its stored heartbeat can be read.
let turn = 0;
const exec = scripted((last) => {
  // A tool result after the fifth heartbeat ends the run; earlier ones ask the session for its next step.
  if (last.role === "toolResult" && turn >= 5) return say("still working");
  turn += 1;
  if (turn === 1) return call("progress", { step: "reading the job and its tests" });
  if (turn === 2) {
    clock.t += MIN; // one minute after the first heartbeat: too soon, even though the step changed
    return call("progress", { step: "rewriting the retry path", detail: "sed -n '1,80p' jobs/nightly.ts" });
  }
  if (turn === 3) {
    clock.t += 5 * MIN; // six minutes in: the relay window has passed and the step is new
    return call("progress", { step: "running the job twice", detail: "npm test --workspace @pivot/jobs" });
  }
  if (turn === 4) {
    clock.t += MIN; // the same words: nothing to relay
    return call("progress", { step: "running the job twice", detail: "npm test --workspace @pivot/jobs" });
  }
  clock.t += 4 * MIN; // eleven minutes in: new words and the window has passed, so this one is relayed
  return call("progress", { step: "comparing the two manifests", detail: "diff out/a.json out/b.json" });
});

await withPivot({ main, exec, executor: profileExecutor(), now: () => clock.t }, async ({ core, messenger }) => {
  const trigger = await messenger.emit({ text: "make the nightly index job idempotent" });
  const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
  await waitFor("the Ticket's thread to open", () => messenger.openedThreads.length > 0);
  const thread = messenger.openedThreads[0]!.threadKey;
  // The ack, then one thread post per relayed heartbeat: three of the five turns above are relayed.
  await waitFor("the relayed heartbeats to reach the thread", () => messenger.posts(thread).length >= 4);

  console.log(`ticket ${ticketId}`);
  console.log(`thread ${thread}`);
  console.log("\n== the thread (what a person sees) ==");
  for (const post of messenger.posts(thread)) console.log(`  ${post.text}`);

  console.log("\n== what the core stored for the Ticket right now ==");
  const view = await core.read({ kind: "ticket", ticketId });
  console.log(`  stage ${view?.stage}; status ${view?.status}; assignments ${view?.assignments}`);
  console.log(`  latest report: ${view?.latestReport?.state} at ${new Date(view?.latestReport?.receivedAt ?? 0).toISOString()}: ${view?.latestReport?.text}`);

  console.log("\n== what each dropped heartbeat told the Executor Session ==");
  for (const entry of exec.calls) if (entry.text.includes("progress not relayed")) console.log(`  ${entry.text}`);

  console.log("\n== list_tickets, the Main Session's surface ==");
  const page = await core.read({ kind: "tickets" });
  for (const item of page.items) console.log(`  ${item.ticketId} (${item.status}) "${item.title}"\n    latest: ${item.latest}`);

  console.log("\n== the Ticket ends: only a report ends it ==");
  clock.t += MIN;
  const ended = await core.report({ ticketId, state: "ready", text: "the job runs twice without a second index", evidence: "npm test passed twice" });
  await waitFor("the result to reach the thread", () => messenger.posts(thread).length >= 5);
  console.log(`  report ${ended.result}; stage ${ended.stage}`);
  for (const post of messenger.posts(thread)) console.log(`  ${post.text}`);
});
