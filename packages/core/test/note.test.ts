import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExecutorConversation, ExecutorExtension } from "@pivot/extension-api";
import { NOTE_CAP, NOTE_MAX } from "../src/note.ts";
import { readPrompt } from "../src/prompt-files.ts";
import { createCoreExtensions } from "../src/tools.ts";
import { ticketIdOf } from "../src/ids.ts";
import { call, observedTelemetry, parseReport, parseTrigger, relayNames, say, scripted, SOURCE, withPivot } from "./kit.ts";

// S11: an Executor Session's mid-work note. What these tests hold: a note reaches the Main Session at once as a marked
// `progress` Report (no heartbeat window), the same note twice is refused, the cap bounds a chatty session, and a note
// never ends a Ticket and never counts as the run having reported.

const OPTIONS = { timeout: 30_000 };
const MIN = 60_000;

function profileExecutor() {
  const conversations: ExecutorConversation[] = [];
  const extension: ExecutorExtension = {
    kind: "executor",
    name: "profile-executor",
    description: "A test executor.",
    agentProfile: () => ({ extensions: [], prompt: "Do the work, check it, report ready.", workDir: "/tmp/pivot-core-test" }),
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

// The nudge rule the durable extensions run (extension-api's SelfCheckInput), cut to the first nudge: a run that ended
// without answering the Ticket asks its session once more. The reported flag it reads is what a note must not set.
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

// Main answers a trigger with a Ticket and every Report (a note included) in the Thread the report names.
function mainThatRelays() {
  return scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" });
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
    return say("ok");
  });
}

test("S11-note: a note is relayed at once, is refused when it repeats, and never becomes the result", OPTIONS, async () => {
  const main = mainThatRelays();
  // The Assignment starts at T0. The heartbeat window is three minutes; every note here comes well inside one, so a relay
  // that arrives proves the window does not apply to notes.
  const clock = { t: Date.now() };
  let call_ = 0;
  const exec = scripted((last) => {
    if (last.role === "toolResult" && last.text.startsWith("report ")) return say("finished");
    call_ += 1;
    if (call_ === 1) return call("note", { text: "the brief's premise is wrong: there is no config file to edit" });
    if (call_ === 2) {
      clock.t += 20_000;
      return call("note", { text: "the brief's premise is wrong: there is no config file to edit" });
    }
    if (call_ === 3) {
      clock.t += 20_000;
      return call("note", { text: "a partial result is ready: hello.txt exists and reads hi" });
    }
    return call("report", { state: "ready", text: "wrote hello.txt", evidence: "cat hello.txt printed hi" });
  });
  const { extension } = profileExecutor();
  const telemetry = observedTelemetry();
  await withPivot({ main, exec, executor: extension, telemetry, now: () => clock.t }, async ({ core, messenger }) => {
    const trigger = await messenger.emit({ text: "please write hello.txt" });
    await telemetry.waitEnded("pivot.ticket");
    await telemetry.waitEnded("pivot.outbox.send", 4);

    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    const thread = messenger.openedThreads[0]!.threadKey;
    const [ack, first, second, result] = messenger.posts(thread);
    assert.ok(ack?.messageId?.startsWith("ack:"), "the ack opens the new thread");
    assert.equal(first?.text, "Note from the Executor, not a result: the brief's premise is wrong: there is no config file to edit");
    assert.equal(second?.text, "Note from the Executor, not a result: a partial result is ready: hello.txt exists and reads hi");
    assert.equal(result?.text, "wrote hello.txt", "the result still arrives last");
    assert.equal(messenger.posts(thread).length, 4, "both notes were relayed inside one heartbeat window; the repeat was not");

    // What the Main Session received: a `progress` Report whose first line says it is a note, never a result.
    const notes = main.calls.map((entry) => entry.text).filter((text) => relayNames(text, ticketId) && text.includes("(a note from the executor, not a heartbeat)"));
    assert.equal(notes.length, 2);
    assert.match(notes[0]!, /\] state: progress \(a note from the executor, not a heartbeat\); /);
    assert.ok(notes[0]!.includes("\nNote from the Executor, not a result: the brief's premise is wrong"));

    // What the Executor Session was told: the repeat is named as one, so a model does not try again.
    const refusals = exec.calls.filter((entry) => entry.text.includes("note not relayed"));
    assert.equal(refusals.length, 1);
    assert.ok(refusals[0]!.text.includes("that is the note you sent last"));

    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.stage, "completed");
    assert.equal(view?.status, "completed");
    assert.equal(view?.outcome?.text, "wrote hello.txt");
  });
});

test("S11-cap: a note beyond the period's cap is refused, and a note does not count as the run having reported", OPTIONS, async () => {
  const main = mainThatRelays();
  const clock = { t: Date.now() };
  let call_ = 0;
  const exec = scripted((last) => {
    if (last.role === "toolResult" && last.text.startsWith("report ")) return say("finished");
    if (last.text.startsWith("You ended without reporting")) return call("report", { state: "ready", text: "done after the nudge" });
    call_ += 1;
    // One more note than the cap allows, each with new words so the repeat rule never fires.
    if (call_ <= NOTE_CAP + 1) {
      clock.t += 1_000;
      return call("note", { text: `step ${call_} is worth telling` });
    }
    return say("finished");
  });
  const { extension, nudges } = selfCheckExecutor();
  const telemetry = observedTelemetry();
  await withPivot({ main, exec, executor: extension, telemetry, now: () => clock.t }, async ({ core, messenger }) => {
    const trigger = await messenger.emit({ text: "please write hello.txt" });
    await telemetry.waitEnded("pivot.ticket");
    await telemetry.waitEnded("pivot.outbox.send", NOTE_CAP + 2);

    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    const thread = messenger.openedThreads[0]!.threadKey;
    const texts = messenger.posts(thread).map((post) => post.text);
    assert.equal(texts.filter((text) => text.startsWith("Note from the Executor")).length, NOTE_CAP, "exactly the cap reached the thread");
    assert.ok(texts.at(-1) === "done after the nudge", "the nudge brought the result notes alone would have hidden");
    assert.deepEqual(nudges, ["nudge:1:1"], "a note did not count as the run having reported");

    const refused = exec.calls.filter((entry) => entry.text.includes("already sent its 12 notes"));
    assert.equal(refused.length, 1, "the note past the cap was refused with the cap in the words");
    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.stage, "completed");
  });
});

test("S11-input: a note needs a ticket and a bounded text", OPTIONS, async () => {
  const { extension } = profileExecutor();
  await withPivot({ main: mainThatRelays(), exec: scripted(() => say("ok")), executor: extension }, async ({ core }) => {
    await assert.rejects(() => core.note({ ticketId: "", text: "x" }), /ticketId and a non-empty text/);
    await assert.rejects(() => core.note({ ticketId: "abc", text: "   " }), /ticketId and a non-empty text/);
    await assert.rejects(() => core.note({ ticketId: "abc", text: "x".repeat(601) }), /longer than 600 characters/);
    await assert.rejects(() => core.note({ ticketId: "abc", text: "x" }), /no Ticket abc/);
  });
});

test("S11-schema: the limit is declared in the tool's own signature, and the prompt says it too", () => {
  // Kade's rule (2026-11-16): a limit a note must respect is written where a note is written, not applied to a reader.
  // The schema travels to the provider as JSON Schema, so the model sees `maxLength` before it calls; `note.ts` checks
  // the same constant again so no other caller can break it. Nothing anywhere trims a note.
  const executor = createCoreExtensions(() => {
    throw new Error("not called");
  }, {} as never).executor as unknown as { tools: { name: string; parameters: { properties?: Record<string, { maxLength?: number }> } }[] };
  const tool = executor.tools.find((entry) => entry.name === "note");
  assert.ok(tool, "the Executor has a note tool");
  assert.equal(tool.parameters.properties?.text?.maxLength, NOTE_MAX, "the declared limit is the constant the core checks");
  assert.ok(readPrompt("tools/note.md").includes(String(NOTE_MAX)), "the prompt names the same number, so the model reads it before writing");
});

test("S11-limit: an over-long note is stopped at the boundary, before the tool runs, and nothing is relayed", OPTIONS, async () => {
  // The declaration is not decoration: the harness validates the arguments against the schema, so a model that ignores
  // `maxLength` reads the limit back and nothing is posted. No note is ever trimmed to fit.
  const { extension } = profileExecutor();
  let call_ = 0;
  const exec = scripted((last) => {
    if (last.role === "toolResult" && last.text.startsWith("report ")) return say("finished");
    call_ += 1;
    if (call_ === 1) return call("note", { text: "x".repeat(NOTE_MAX + 100) });
    return call("report", { state: "ready", text: "reported without the note" });
  });
  const telemetry = observedTelemetry();
  await withPivot({ main: mainThatRelays(), exec, executor: extension, telemetry }, async ({ messenger }) => {
    await messenger.emit({ text: "please write hello.txt" });
    await telemetry.waitEnded("pivot.ticket");

    const refusal = exec.calls.find((entry) => entry.role === "toolResult" && entry.text.includes('Validation failed for tool "note"'));
    assert.ok(refusal, "the model was told the call failed validation");
    assert.ok(refusal.text.includes(`expected at most ${NOTE_MAX} characters`), "and the refusal names the declared limit");

    const posts = messenger.posts(messenger.openedThreads[0]!.threadKey).map((post) => post.text);
    assert.equal(posts.length, 2, "the ack and the result, and no note line at all");
    assert.ok(posts[0]!.startsWith("On it: "));
    assert.equal(posts[1], "reported without the note");
  });
});
