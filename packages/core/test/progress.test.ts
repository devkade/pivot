import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExecutorConversation, ExecutorExtension } from "@pivot/extension-api";
import { ticketIdOf } from "../src/ids.ts";
import { NOTE_CAP, NOTE_MAX } from "../src/progress.ts";
import { readPrompt } from "../src/prompt-files.ts";
import { createCoreExtensions } from "../src/tools.ts";
import { call, observedTelemetry, openedIn, parseReport, parseTrigger, relayNames, say, scripted, SOURCE, withPivot } from "./kit.ts";

// S10 and S11: an Executor Session's one mid-work call. As a heartbeat (S10), a step reaches the Main Session as a
// `progress` Report, the throttle drops a step that repeats or arrives too soon, and it never counts as the run having
// reported. With `note` (S11) the same call is a news report: it goes out at once, without the heartbeat's window, is
// bounded by the cap and by refusing the same words twice, and still never counts as the run having reported.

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
const MAIN_START = "started on it";

// Main's own path: create the Ticket, say one line in the thread create_ticket named, relay each report there. The start
// line is Main's and races the Executor's first heartbeat, so the tests read the thread without it (`afterStart`).
function mainThatRelays() {
  return scripted((last) => {
    const opened = openedIn(last);
    if (opened) return call("reply", { threadKey: opened.thread, text: MAIN_START });
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" });
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
    return say("ok");
  });
}

// A thread's posts with Main's own start line taken out: it is exactly one, and what follows keeps its order.
function afterStart(posts: readonly { readonly text: string; readonly messageId?: string }[]) {
  assert.equal(posts.filter((post) => post.text === MAIN_START).length, 1, "Main's start line is in the thread once");
  return [{ text: MAIN_START, messageId: "start" }, ...posts.filter((post) => post.text !== MAIN_START)];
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
      return call("progress", { step: "running the checks", detail: "pnpm test" });
    }
    if (call_ === 3) {
      clock.t += 15 * MIN;
      return call("progress", { step: "running the checks", detail: "pnpm test" });
    }
    if (call_ === 4) {
      clock.t += MIN;
      return call("progress", { step: "running the checks", detail: "pnpm test" });
    }
    return call("report", { state: "ready", text: "checks pass", evidence: "pnpm test printed ok" });
  });
  const { extension } = profileExecutor();
  const telemetry = observedTelemetry();
  await withPivot({ main, exec, executor: extension, telemetry, now: () => clock.t }, async ({ core, messenger, execFaux }) => {
    const trigger = await messenger.emit({ text: "please write hello.txt" });
    await telemetry.waitEnded("pivot.ticket");
    await telemetry.waitEnded("pivot.outbox.send", 4);

    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    const thread = messenger.openedThreads[0]!.threadKey;
    const [ack, first, second, result] = afterStart(messenger.posts(thread));
    assert.equal(ack?.text, MAIN_START, "Main's start line, not a core notice");
    assert.equal(first?.text, "reading the brief", "the first heartbeat is relayed at once");
    assert.equal(second?.text, "running the checks — pnpm test (for 16m)", "the next relayed step carries the Assignment's elapsed time");
    assert.equal(result?.text, "checks pass", "the result still arrives, exactly once");
    assert.equal(messenger.posts(thread).length, 4, "two heartbeats were relayed: the too-soon and the unchanged ones were dropped");

    // What the Main Session received: a `progress` Report, never a result.
    const heartbeats = main.calls.map((entry) => entry.text).filter((text) => relayNames(text, ticketId) && text.includes("] state: progress"));
    assert.equal(heartbeats.length, 2);
    const history = (await core.entries({ conversation: "main", limit: 20 })).items.filter((entry) => entry.report?.ticketId === ticketId);
    assert.deepEqual(history.toSorted((a, b) => a.report!.seq! - b.report!.seq!).map((entry) => entry.report?.heartbeat === true), [true, true, false], "both first and later heartbeats stay out of Inbox; the result remains an arrival");
    assert.ok(heartbeats[0]!.includes("\nreading the brief\n"), "the heartbeat's own words reach Main");
    assert.ok(heartbeats[1]!.includes("\nrunning the checks — pnpm test (for 16m)\n"));

    // What the Executor Session was told, so a model learns the throttle instead of hammering it.
    const skipped = exec.calls.filter((entry) => entry.text.includes("progress not relayed"));
    assert.equal(skipped.length, 2);
    assert.ok(skipped[0]!.text.includes("a heartbeat or a note went out less than fifteen minutes ago"));
    assert.ok(skipped[1]!.text.includes("that is the step the last heartbeat gave"));

    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.stage, "completed");
    assert.equal(view?.outcome?.text, "checks pass");
    assert.equal(execFaux.state.callCount, 5, "four progress attempts and one terminal Report");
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
    // Main's turn also says its start line, so its relay of the result can land after the Ticket's span ends.
    await telemetry.waitFor(async () => messenger.posts(thread).some((post) => post.text === "done after the nudge"), "the relayed result");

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

test("S11-note: news is relayed at once, is refused when it repeats, and never becomes the result", OPTIONS, async () => {
  const main = mainThatRelays();
  // The Assignment starts at T0. The heartbeat window is fifteen minutes; every news report here comes well inside one, so a
  // relay that arrives proves the window does not apply to a call that carries news.
  const clock = { t: Date.now() };
  let call_ = 0;
  const exec = scripted((last) => {
    if (last.role === "toolResult" && last.text.startsWith("report ")) return say("finished");
    call_ += 1;
    if (call_ === 1) return call("progress", { step: "checking the brief", note: "the brief's premise is wrong: there is no config file to edit" });
    if (call_ === 2) {
      clock.t += 20_000;
      return call("progress", { step: "checking the brief", note: "the brief's premise is wrong: there is no config file to edit" });
    }
    if (call_ === 3) {
      clock.t += 20_000;
      return call("progress", { step: "writing hello.txt", note: "a partial result is ready: hello.txt exists and reads hi" });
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
    const [ack, first, second, result] = afterStart(messenger.posts(thread));
    assert.equal(ack?.text, MAIN_START, "Main's start line, not a core notice");
    assert.equal(first?.text, "Note from the Executor, not a result: the brief's premise is wrong: there is no config file to edit");
    assert.equal(second?.text, "Note from the Executor, not a result: a partial result is ready: hello.txt exists and reads hi");
    assert.equal(result?.text, "wrote hello.txt", "the result still arrives last");
    assert.equal(messenger.posts(thread).length, 4, "both news reports were relayed inside one heartbeat window; the repeat was not");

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

test("S11-window: a relayed note restarts the heartbeat's window, so no heartbeat follows it within fifteen minutes", OPTIONS, async () => {
  const main = mainThatRelays();
  // No heartbeat before the note, so without the restart the heartbeat a minute later would go out at once.
  const clock = { t: Date.now() };
  let call_ = 0;
  const exec = scripted((last) => {
    if (last.role === "toolResult" && last.text.startsWith("report ")) return say("finished");
    call_ += 1;
    if (call_ === 1) return call("progress", { step: "writing hello.txt", note: "a partial result is ready: hello.txt exists" });
    if (call_ === 2) {
      clock.t += MIN;
      return call("progress", { step: "verifying hello.txt" });
    }
    if (call_ === 3) {
      clock.t += 14 * MIN;
      return call("progress", { step: "verifying hello.txt" });
    }
    return call("report", { state: "ready", text: "wrote hello.txt", evidence: "cat hello.txt printed hi" });
  });
  const { extension } = profileExecutor();
  const telemetry = observedTelemetry();
  await withPivot({ main, exec, executor: extension, telemetry, now: () => clock.t }, async ({ core, messenger }) => {
    await messenger.emit({ text: "please write hello.txt" });
    await telemetry.waitEnded("pivot.ticket");
    await telemetry.waitEnded("pivot.outbox.send", 4);
    const history = (await core.entries({ conversation: "main", limit: 20 })).items.filter((entry) => entry.kind === "report");
    assert.deepEqual(history.toSorted((a, b) => a.report!.seq! - b.report!.seq!).map((entry) => entry.report?.heartbeat === true), [false, true, false], "a note remains an arrival; even a heartbeat after a note stays out of Inbox");

    const thread = messenger.openedThreads[0]!.threadKey;
    const [ack, note, heartbeat, result] = afterStart(messenger.posts(thread));
    assert.equal(ack?.text, MAIN_START);
    assert.equal(note?.text, "Note from the Executor, not a result: a partial result is ready: hello.txt exists");
    assert.equal(heartbeat?.text, "verifying hello.txt (for 15m)", "the heartbeat waits for the window the note started, then goes out");
    assert.equal(result?.text, "wrote hello.txt");
    assert.equal(messenger.posts(thread).length, 4, "the heartbeat one minute after the note was held back");

    const held = exec.calls.filter((entry) => entry.text.includes("progress not relayed"));
    assert.equal(held.length, 1);
    assert.ok(held[0]!.text.includes("a heartbeat or a note went out less than fifteen minutes ago"));
  });
});

test("a later Main-only heartbeat cannot hide or supersede an unread substantive note", OPTIONS, async () => {
  const clock = { t: Date.now() };
  let count = 0;
  const exec = scripted(() => {
    count += 1;
    if (count === 1) return call("progress", { step: "inspect", note: "Found a compatibility risk. Keep the old path for existing users." });
    if (count === 2) {
      clock.t += 15 * MIN;
      return call("progress", { step: "verify", detail: "checking the retained path" });
    }
    return say("working");
  });
  const { extension } = profileExecutor();
  const telemetry = observedTelemetry();
  await withPivot({ main: mainThatRelays(), exec, executor: extension, telemetry, now: () => clock.t }, async ({ core, messenger }) => {
    const trigger = await messenger.emit({ text: "inspect compatibility" });
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    await telemetry.waitFor(async () => (await core.read({ kind: "ticket", ticketId }))?.latestReport?.seq === 2, "heartbeat after note");
    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.latestReport?.heartbeat, true);
    assert.equal(view?.inboxReport?.seq, 1);
    assert.match(view?.inboxReport?.text ?? "", /compatibility risk/);
    const cards = await core.read({ kind: "tickets" });
    assert.equal(cards.items.find((item) => item.ticketId === ticketId)?.inboxReport?.seq, 1);
    const marks = await core.inbox({ kind: "seen", ticketId, report: { seq: 1, receivedAt: view!.inboxReport!.receivedAt } });
    assert.equal(marks.marks[ticketId]?.handled?.seq, 1, "the note remains the Inbox's current mark target");
    assert.equal(marks.marks[ticketId]?.seen?.seq, 1);
  });
});

test("S11-cap: news beyond the period's cap is refused, and news does not count as the run having reported", OPTIONS, async () => {
  const main = mainThatRelays();
  const clock = { t: Date.now() };
  let call_ = 0;
  const exec = scripted((last) => {
    if (last.role === "toolResult" && last.text.startsWith("report ")) return say("finished");
    if (last.text.startsWith("You ended without reporting")) return call("report", { state: "ready", text: "done after the nudge" });
    call_ += 1;
    // One more news report than the cap allows, each with new words so the repeat rule never fires.
    if (call_ <= NOTE_CAP + 1) {
      clock.t += 1_000;
      return call("progress", { step: `step ${call_}`, note: `step ${call_} is worth telling` });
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
    assert.ok(texts.at(-1) === "done after the nudge", "the nudge brought the result news alone would have hidden");
    assert.deepEqual(nudges, ["nudge:1:1"], "a news report did not count as the run having reported");

    const refused = exec.calls.filter((entry) => entry.text.includes("already sent its 12 notes"));
    assert.equal(refused.length, 1, "the news report past the cap was refused with the cap in the words");
    const view = await core.read({ kind: "ticket", ticketId });
    assert.equal(view?.stage, "completed");
  });
});

test("S11-input: news needs a bounded text on a real ticket", OPTIONS, async () => {
  const { extension } = profileExecutor();
  await withPivot({ main: mainThatRelays(), exec: scripted(() => say("ok")), executor: extension }, async ({ core }) => {
    await assert.rejects(() => core.progress({ ticketId: "", step: "x", note: "y" }), /ticketId and a non-empty step/);
    await assert.rejects(() => core.progress({ ticketId: "abc", step: "x", note: "   " }), /note must not be empty/);
    await assert.rejects(() => core.progress({ ticketId: "abc", step: "x", note: "y".repeat(NOTE_MAX + 1) }), /longer than 600 characters/);
    await assert.rejects(() => core.progress({ ticketId: "abc", step: "x", note: "y" }), /no Ticket abc/);
  });
});

test("S11-schema: the limit is declared in the tool's own signature, and the prompt says it too", () => {
  // Kade's rule (2026-11-16): a limit a note must respect is written where a note is written, not applied to a reader.
  // The schema travels to the provider as JSON Schema, so the model sees `maxLength` before it calls; `progress.ts` checks
  // the same constant again so no other caller can break it. Nothing anywhere trims a note.
  const executor = createCoreExtensions(() => {
    throw new Error("not called");
  }, {} as never).executor as unknown as { tools: { name: string; parameters: { properties?: Record<string, { maxLength?: number }> } }[] };
  assert.deepEqual(
    executor.tools.map((entry) => entry.name).sort(),
    ["progress", "report", "shell_job_open"],
    "the Executor's model-facing tools are progress and report again; shell_job_open is a tool-only seam the shell runner calls",
  );
  const tool = executor.tools.find((entry) => entry.name === "progress");
  assert.ok(tool, "the news field rides the progress tool");
  assert.equal(tool.parameters.properties?.note?.maxLength, NOTE_MAX, "the declared limit is the constant the core checks");
  assert.ok(readPrompt("tools/progress.md").includes(String(NOTE_MAX)), "the prompt names the same number, so the model reads it before writing");
});

test("progress guidance encourages substantive notes during work, keeps their limits and preserves full Main relays", () => {
  const prompt = readPrompt("tools/progress.md");
  const executor = readPrompt("executor.md");
  assert.match(prompt, /Use note proactively/);
  for (const text of [prompt, executor]) {
    for (const concept of ["finding", "plan change", "risk", "decision"]) assert.ok(text.includes(concept));
    assert.ok(text.includes("600-character"));
    assert.ok(text.includes("Inbox"));
    assert.ok(text.includes("full text"));
  }
  assert.match(prompt, /twelve notes per period/);
  assert.match(readPrompt("main.md"), /preserve the full useful content/);
});

test("S11-limit: an over-long note is stopped at the boundary, before the tool runs, and nothing is relayed", OPTIONS, async () => {
  // The declaration is not decoration: the harness validates the arguments against the schema, so a model that ignores
  // `maxLength` reads the limit back and nothing is posted. No note is ever trimmed to fit.
  const { extension } = profileExecutor();
  let call_ = 0;
  const exec = scripted((last) => {
    if (last.role === "toolResult" && last.text.startsWith("report ")) return say("finished");
    call_ += 1;
    if (call_ === 1) return call("progress", { step: "sending news", note: "x".repeat(NOTE_MAX + 100) });
    return call("report", { state: "ready", text: "reported without the note" });
  });
  const telemetry = observedTelemetry();
  await withPivot({ main: mainThatRelays(), exec, executor: extension, telemetry }, async ({ messenger }) => {
    await messenger.emit({ text: "please write hello.txt" });
    await telemetry.waitEnded("pivot.ticket");

    const refusal = exec.calls.find((entry) => entry.role === "toolResult" && entry.text.includes('Validation failed for tool "progress"'));
    assert.ok(refusal, "the model was told the call failed validation");
    assert.ok(refusal.text.includes(`expected at most ${NOTE_MAX} characters`), "and the refusal names the declared limit");

    const posts = messenger.posts(messenger.openedThreads[0]!.threadKey).map((post) => post.text);
    assert.deepEqual([...posts].sort(), [MAIN_START, "reported without the note"].sort(), "Main's start line and the result, and no note line at all");
  });
});
