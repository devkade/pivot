import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExecutorConversation, ExecutorExtension } from "@pivot/extension-api";
import { ticketIdOf } from "../src/ids.ts";
import { call, observedTelemetry, parseReport, parseTrigger, relayNames, say, scripted, SOURCE, withPivot } from "./kit.ts";

// S10: an Executor Session's heartbeat. What these tests hold: a step reaches the Main Session as a `progress` Report,
// the throttle drops a step that repeats or arrives too soon, and a heartbeat never counts as the run having reported.

const OPTIONS = { timeout: 30_000 };
const MIN = 60_000;

function profileExecutor() {
  const conversations: ExecutorConversation[] = [];
  const extension: ExecutorExtension = {
    kind: "executor",
    name: "profile-executor",
    description: "A test executor.",
    agentProfile: () => ({ extensions: [], instructions: "Do the work, check it, report ready.", workDir: "/tmp/pivot-core-test" }),
    async start(assignment, context) {
      const conversation = context.conversation;
      assert.ok(conversation, "an executor with an agentProfile gets a conversation");
      conversations.push(conversation);
      await conversation.submit(assignment.brief, "assign:1");
    },
    async deliver() {},
    async stop() {},
  };
  return { extension, conversations };
}

// The nudge rule the durable extensions run (extension-api's SelfCheckInput), cut to the first nudge: a run that ended without
// answering the Ticket asks its session once more. The reported flag it reads is what a heartbeat must not set.
function selfCheckExecutor() {
  const base = profileExecutor();
  const nudges: string[] = [];
  const extension: ExecutorExtension = {
    ...base.extension,
    async start(assignment, context) {
      await base.extension.start(assignment, context);
      const conversation = context.conversation!;
      const first = await conversation.submit(assignment.brief, `assign:${assignment.number}`);
      void (async () => {
        try {
          let run = first;
          for (let nudge = 1; ; nudge++) {
            const outcome = await run.outcome;
            if (outcome.reported || outcome.status === "aborted" || nudge > 2) return;
            nudges.push(`nudge:${assignment.number}:${nudge}`);
            run = await conversation.submit("You ended without reporting; check your work and call report.", `nudge:${assignment.number}:${nudge}`);
          }
        } catch {
          // The session was closed under the loop (the test ending): the real extension ends its loop the same way.
        }
      })();
    },
  };
  return { ...base, extension, nudges };
}

// Main answers a trigger with a Ticket and every Report (a heartbeat included) in the Thread the report names.
function mainThatRelays() {
  return scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" });
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
    return say("ok");
  });
}

test("S10-progress: a step is relayed, a repeating or too-soon step is dropped, and the ticket still ends on its report", OPTIONS, async () => {
  const main = mainThatRelays();
  // The Assignment starts at T0. The heartbeat script walks the three cases in order.
  const clock = { t: Date.now() };
  let call_ = 0;
  const exec = scripted((last) => {
    // The report tool's own answer means the run is over: a tool call from here would start the loop again.
    if (last.role === "toolResult" && last.text.startsWith("report ")) return say("finished");
    call_ += 1;
    if (call_ === 1) return call("progress", { step: "reading the brief" });
    if (call_ === 2) {
      clock.t += MIN;
      return call("progress", { step: "running the checks", detail: "npm test" });
    }
    if (call_ === 3) {
      clock.t += 5 * MIN;
      return call("progress", { step: "running the checks", detail: "npm test" });
    }
    if (call_ === 4) {
      clock.t += MIN;
      return call("progress", { step: "running the checks", detail: "npm test" });
    }
    return call("report", { state: "ready", text: "checks pass", evidence: "npm test printed ok" });
  });
  const { extension } = profileExecutor();
  const telemetry = observedTelemetry();
  await withPivot({ main, exec, executor: extension, telemetry, now: () => clock.t }, async ({ core, messenger, execFaux }) => {
    const trigger = await messenger.emit({ text: "please write hello.txt" });
    await telemetry.waitEnded("pivot.ticket");
    await telemetry.waitEnded("pivot.outbox.send", 4);

    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    const thread = messenger.openedThreads[0]!.threadKey;
    const [ack, first, second, result] = messenger.posts(thread);
    assert.ok(ack?.messageId?.startsWith("ack:"), "the ack opens the new thread");
    assert.equal(first?.text, "reading the brief", "the first heartbeat is relayed at once");
    assert.equal(second?.text, "running the checks — npm test (for 6m)", "the next relayed step carries the Assignment's elapsed time");
    assert.equal(result?.text, "checks pass", "the result still arrives, exactly once");
    assert.equal(messenger.posts(thread).length, 4, "two heartbeats were relayed: the too-soon and the unchanged ones were dropped");

    // What the Main Session received: a `progress` Report, never a result.
    const heartbeats = main.calls.map((entry) => entry.text).filter((text) => relayNames(text, ticketId) && text.includes("] state: progress"));
    assert.equal(heartbeats.length, 2);
    assert.ok(heartbeats[0]!.includes("\nreading the brief\n"), "the heartbeat's own words reach Main");
    assert.ok(heartbeats[1]!.includes("\nrunning the checks — npm test (for 6m)\n"));

    // What the Executor Session was told, so a model learns the throttle instead of hammering it.
    const skipped = exec.calls.filter((entry) => entry.text.includes("progress not relayed"));
    assert.equal(skipped.length, 2);
    assert.ok(skipped[0]!.text.includes("a heartbeat went out less than a few minutes ago"));
    assert.ok(skipped[1]!.text.includes("that is the step the last heartbeat gave"));

    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.stage, "completed");
    assert.equal(view?.outcome?.text, "checks pass");
    assert.equal(execFaux.state.callCount, 6, "five turns (three heartbeats, two dropped, one report) and the closing answer");
  });
});

test("S10-nudge: a run that heartbeats and then ends without a report is still nudged", OPTIONS, async () => {
  const main = mainThatRelays();
  const clock = { t: Date.now() };
  const exec = scripted((last) => {
    if (last.role === "toolResult") return say("finished");
    if (last.text.startsWith("You ended without reporting")) return call("report", { state: "ready", text: "done after the nudge" });
    return call("progress", { step: "starting" });
  });
  const { extension, nudges } = selfCheckExecutor();
  const telemetry = observedTelemetry();
  await withPivot({ main, exec, executor: extension, telemetry, now: () => clock.t }, async ({ messenger }) => {
    await messenger.emit({ text: "please write hello.txt" });
    await telemetry.waitEnded("pivot.ticket");

    const thread = messenger.openedThreads[0]!.threadKey;
    const texts = messenger.posts(thread).map((post) => post.text);
    assert.ok(texts.includes("starting"), "the heartbeat reached the thread");
    assert.equal(texts.at(-1), "done after the nudge", "the nudge brought the result a heartbeat alone would have hidden");
    assert.deepEqual(nudges, ["nudge:1:1"], "the heartbeat did not count as the run having reported");
  });
});

test("S10-input: a heartbeat needs a ticket and a step", OPTIONS, async () => {
  const { extension } = profileExecutor();
  await withPivot({ main: mainThatRelays(), exec: scripted(() => say("ok")), executor: extension }, async ({ core }) => {
    await assert.rejects(() => core.progress({ ticketId: "", step: "x" }), /ticketId and a non-empty step/);
    await assert.rejects(() => core.progress({ ticketId: "abc", step: "   " }), /ticketId and a non-empty step/);
    await assert.rejects(() => core.progress({ ticketId: "abc", step: "x" }), /no Ticket abc/);
  });
});
