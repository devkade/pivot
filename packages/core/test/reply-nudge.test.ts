import assert from "node:assert/strict";
import { test } from "node:test";
import { defineExtension, defineTool, type Cursor, type EntryDraft, type EntryId, type EntryRecord, type GenerationHooks, type HookApi, type RunSummary } from "@earendil-works/pi-durable";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { obj } from "@earendil-works/pi-schema";
import { threadKey, type ThreadKey, type Trigger } from "@pivot/extension-api";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import fc from "fast-check";
import { CTX } from "../src/ctx.ts";
import type { PivotEvent } from "../src/events.ts";
import { createReplyNudgeHook } from "../src/reply-nudge.ts";
import { replyRoute } from "../src/reply-threads.ts";
import type { Runtime } from "../src/runtime-context.ts";
import { call, consoleTrigger, observedTelemetry, openedIn, parseTrigger, say, scripted, SOURCE, whenAssigned, withPivot } from "./kit.ts";

// The reply nudge (reply-nudge.ts): a Main run asked to answer in a messenger thread that ends in text without `reply`
// is asked once more, and Main answers with `reply` itself. The core never posts the text on its own (8caa427).

const OPTIONS = { timeout: 30_000 };
const NUDGE = /^\[pivot\] call the reply tool; text you write here is not delivered/;
const lastLine = (text: string): string => text.split("\n").at(-1) ?? "";

test("RN0: off by default: a run that ends in text is not nudged and posts nothing", OPTIONS, async () => {
  const main = scripted(() => say("There are 2 open tickets."));
  await withPivot({ main, executor: createFakeExecutor() }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "how many tickets are open?" });
    await probe.mainIdle();
    assert.equal(main.calls.length, 1, "no second request");
    assert.deepEqual(messenger.sent, []);
  });
});

test("RN1: a run that answers a person in text only is nudged once, and Main's reply then posts in the thread", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const main = scripted((last) => {
    if (NUDGE.test(last.text)) return call("reply", { threadKey: lastLine(last.text).replace("threads: ", ""), text: "2 open tickets" });
    if (parseTrigger(last.text)) return say("There are 2 open tickets.");
    return say("");
  });
  await withPivot({ main, executor: createFakeExecutor(), replyNudge: true, onEvent: (event) => events.push(event) }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "how many tickets are open?" });
    await probe.mainIdle();
    assert.equal(main.calls.filter((c) => NUDGE.test(c.text)).length, 1, "one nudge");
    assert.equal(lastLine(main.calls[1]!.text), `threads: ${messenger.channel}`, "the nudge names the thread");
    assert.deepEqual(messenger.sent.map((m) => [m.threadKey, m.text]), [[messenger.channel, "2 open tickets"]]);
    assert.deepEqual(events.filter((e) => e.kind === "reply-nudged"), [{ kind: "reply-nudged", threadKeys: [messenger.channel] }]);
    assert.equal(events.filter((e) => e.kind === "answer-not-sent").length, 0);
  });
});

test("an addressed Trigger owes a reply even with a multiline author name", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const main = scripted(() => say("There are 2 open tickets."));
  await withPivot({ main, executor: createFakeExecutor(), replyNudge: true, onEvent: (event) => events.push(event) }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "how many tickets are open?", author: { id: "person-1", name: "First\n\nLast" } });
    await probe.mainIdle();
    assert.deepEqual(events.filter((e) => e.kind === "reply-nudged"), [{ kind: "reply-nudged", threadKeys: [messenger.channel] }]);
  });
});

test("RN2: a nudge that is ignored is reported once and never asked again", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const main = scripted(() => say("There are 2 open tickets."));
  await withPivot({ main, executor: createFakeExecutor(), replyNudge: true, onEvent: (event) => events.push(event) }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "how many tickets are open?" });
    await probe.mainIdle();
    assert.equal(main.calls.length, 2, "the trigger and one nudge, no loop");
    assert.deepEqual(messenger.sent, [], "the core does not post Main's text itself");
    assert.deepEqual(events.filter((e) => e.kind === "answer-not-sent"), [{ kind: "answer-not-sent", threadKeys: [messenger.channel] }]);
  });
});

test("queued legacy cards retain Trigger replies and exact retry destinations", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const body = "legacy question\n\naddressed to Pivot: no";
  const oldCards = defineExtension({
    name: "pivot.test.legacy-nudge",
    tools: [defineTool({
      name: "queue_legacy_cards",
      description: "Places older durable reply cards in the current run",
      parameters: obj({}),
      async execute(_args, api, context) {
        const root = await api.conversation(api.conversationId, context);
        assert.ok(root);
        await root.submit({
          type: "input", whenBusy: "followUp",
          content: `[trigger fake:old] from First\n\nLast in thread fake:question\naddressed to Pivot: yes\nanswer: in thread fake:question (reply here)\n\n${body}`,
          entry: { kind: "pivot.trigger", data: { triggerRef: "fake:old", threadKey: "fake:question", text: body } },
        }, context);
        await root.submit({
          type: "input", whenBusy: "followUp", content: "Old retry",
          entry: { kind: "pivot.reply-nudge", data: { threadKeys: ["fake:retry"], obligations: [] } },
        }, context);
        return {};
      },
    })],
  });
  const main = scripted((last) => {
    if (last.text.endsWith("load legacy cards")) return call("queue_legacy_cards", {});
    if (NUDGE.test(last.text) || last.role === "toolResult") return say("");
    return say("Answered.");
  });
  await withPivot({ main, mainAgent: oldCards, executor: createFakeExecutor(), replyNudge: true, onEvent: (event) => events.push(event) }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("legacy-cards", "load legacy cards"));
    await probe.mainIdle();
    assert.deepEqual(events.filter(({ kind }) => kind === "answer-not-sent"), [{ kind: "answer-not-sent", threadKeys: ["fake:retry"] }]);
    assert.deepEqual(events.filter(({ kind }) => kind === "reply-nudged"), [{ kind: "reply-nudged", threadKeys: ["fake:question"] }]);
  });
});

test("RN3: a run that called reply, or ended with no text, is not nudged", OPTIONS, async () => {
  const main = scripted((last, index) => {
    const trigger = parseTrigger(last.text);
    if (trigger && index === 0) return call("reply", { threadKey: trigger.thread, text: "2 open tickets" });
    return say("");
  });
  await withPivot({ main, executor: createFakeExecutor(), replyNudge: true }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "how many tickets are open?" });
    await probe.mainIdle();
    await messenger.emit({ text: "thanks" });
    await probe.mainIdle();
    assert.equal(main.calls.filter((c) => NUDGE.test(c.text)).length, 0);
    assert.deepEqual(messenger.sent.map((m) => m.text), ["2 open tickets"]);
  });
});

test("RN4: a ready Report passed on in text only is nudged; a progress heartbeat is not", OPTIONS, async () => {
  const main = scripted((last) => (parseTrigger(last.text) ? say("") : say("Done: wrote hello.txt.")));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), replyNudge: true, telemetry }, async (pivot) => {
    const { messenger, probe, core } = pivot;
    const trigger = await messenger.emit({ text: "write hello.txt" });
    await probe.mainIdle();
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "write hello.txt" });
    await whenAssigned(pivot, telemetry, ticketId);
    await core.report({ ticketId, state: "progress", text: "halfway" });
    await probe.mainIdle();
    assert.equal(main.calls.filter((c) => NUDGE.test(c.text)).length, 0, "a heartbeat asks for no nudge");
    await core.report({ ticketId, state: "ready", text: "wrote hello.txt" });
    await probe.mainIdle();
    const ticket = await core.read({ kind: "ticket", ticketId });
    const nudges = main.calls.filter((c) => NUDGE.test(c.text));
    assert.equal(nudges.length, 1, "the result is owed");
    assert.equal(lastLine(nudges[0]!.text), `threads: ${ticket!.startThread}`);
  });
});

test("RN7: retrying a Report reply cannot post in the original channel", OPTIONS, async () => {
  const main = scripted((last) => {
    if (NUDGE.test(last.text)) return call("reply", { threadKey: "fake:channel", text: "wrote hello.txt" });
    return last.text.startsWith("[report ") ? say("wrote hello.txt") : say("");
  });
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), replyNudge: true, telemetry }, async (pivot) => {
    const { messenger, probe, core } = pivot;
    const trigger = await messenger.emit({ text: "write hello.txt" });
    await probe.mainIdle();
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "write hello.txt" });
    await whenAssigned(pivot, telemetry, ticketId);
    await core.report({ ticketId, state: "ready", text: "wrote hello.txt" });
    await probe.mainIdle();
    assert.match(main.calls.find((c) => c.role === "toolResult")?.text ?? "", /^wrong_thread:/);
    assert.deepEqual(messenger.posts(messenger.channel), []);
  });
});

test("RN8: a Report retry keeps the latest-message destination", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const main = scripted((last) => {
    if (NUDGE.test(last.text)) return call("reply", { threadKey: "fake:channel", text: "wrote hello.txt" });
    if (last.role === "toolResult") return say("Sent.");
    return last.text.startsWith("[report ") ? say("wrote hello.txt") : say("");
  });
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), replyNudge: true, telemetry, onEvent: (event) => events.push(event) }, async (pivot) => {
    const { messenger, probe, core } = pivot;
    const trigger = await messenger.emit({ text: "write hello.txt" });
    await probe.mainIdle();
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "write hello.txt" });
    await whenAssigned(pivot, telemetry, ticketId);
    const follow = await messenger.emit({ text: "please confirm when done" });
    await probe.mainIdle();
    await core.deliver({ ticketId, source: SOURCE, triggerId: follow.triggerId });
    await core.report({ ticketId, state: "ready", text: "wrote hello.txt" });
    await probe.mainIdle();
    assert.deepEqual(messenger.posts(messenger.channel).map((post) => post.text), ["wrote hello.txt"]);
    assert.equal(events.some((event) => event.kind === "answer-not-sent"), false);
  });
});

test("RN5: a card that says to answer in plain text is not nudged", OPTIONS, async () => {
  const main = scripted(() => say("2 open tickets."));
  await withPivot({ main, executor: createFakeExecutor(), replyNudge: true, messengerless: true }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("m1", "how many tickets are open?"));
    await probe.mainIdle();
    assert.equal(main.calls.length, 1);
  });
});

// #109 / PR #111: put the satisfying reply beyond the old 400-entry cutoff.
test("RN6: a reply after the first 400 run entries settles the answer", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const main = scripted((last, index) => {
    if (last.role === "toolResult" && last.text.endsWith(" is sent")) return say("Sent.");
    if (index >= 40) return call("reply", { threadKey: "fake:channel", text: "There are no open tickets." });
    return fauxAssistantMessage(Array.from({ length: 10 }, () => fauxToolCall("read_tickets", {})), { stopReason: "toolUse" });
  });
  await withPivot({ main, executor: createFakeExecutor(), replyNudge: true, onEvent: (event) => events.push(event) }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "how many tickets are open?" });
    await probe.mainIdle();
    assert.equal((await probe.mainMessages()).filter((message) => message.role === "toolResult").length, 401);
    assert.deepEqual(messenger.posts(messenger.channel).map(({ text }) => text), ["There are no open tickets."]);
    assert.deepEqual(events.filter((event) => event.kind === "reply-nudged"), []);
  });
});

// The same long run must still be nudged if Main never calls reply (#109 / PR #111).
test("RN6b: an unanswered Trigger still gets a nudge beyond 400 entries", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const main = scripted((last, index) => {
    if (NUDGE.test(last.text) || index >= 40) return say("There are no open tickets.");
    return fauxAssistantMessage(Array.from({ length: 10 }, () => fauxToolCall("read_tickets", {})), { stopReason: "toolUse" });
  });
  await withPivot({ main, executor: createFakeExecutor(), replyNudge: true, onEvent: (event) => events.push(event) }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "how many tickets are open?" });
    await probe.mainIdle();
    assert.equal((await probe.mainMessages()).filter((message) => message.role === "toolResult").length, 400);
    assert.deepEqual(events.filter((event) => event.kind === "reply-nudged"), [{ kind: "reply-nudged", threadKeys: [messenger.channel] }]);
    assert.deepEqual(events.filter((event) => event.kind === "answer-not-sent"), [{ kind: "answer-not-sent", threadKeys: [messenger.channel] }]);
  });
});

test("RN9: a mixed run nudges the created threads and keeps an unrelated Trigger's answer", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  let otherRef: string;
  let otherThread: ThreadKey;
  const mixed = defineExtension({
    name: "pivot.test.mixed-replies",
    tools: [defineTool({
      name: "join_replies",
      description: "Places a Trigger and a Report in the current run",
      parameters: obj({}),
      async execute(_args, api, context) {
        const root = await api.conversation(api.conversationId, context);
        assert.ok(root);
        await root.submit({
          type: "input", whenBusy: "steer",
          content: `[trigger ${otherRef}] from Person in thread ${otherThread}\naddressed to Pivot: yes\nanswer: in thread ${otherThread} (reply here)`,
          entry: { kind: "pivot.trigger", data: { triggerRef: otherRef, threadKey: otherThread } },
        }, context);
        await root.submit({
          type: "input", whenBusy: "steer",
          content: "[report ticket example] state: progress; reply in thread fake:report",
          entry: { kind: "pivot.report", data: { state: "progress", replyThreads: ["fake:report"] } },
        }, context);
        return {};
      },
    })],
  });
  const fake = createFakeMessenger();
  let openedCount = 0;
  const messenger = Object.assign(Object.create(fake) as typeof fake, {
    openThread: (trigger: Trigger, title: string) => fake.openThread!({ ...trigger, triggerId: `${trigger.triggerId}-${++openedCount}` }, title),
  });
  let firstRef: string;
  let mixedReply: string | undefined;
  const main = scripted((last) => {
    if (NUDGE.test(last.text)) {
      const destinations = lastLine(last.text).slice("threads: ".length).split(", ");
      return fauxAssistantMessage(destinations.map((threadKey) => fauxToolCall("reply", { threadKey, text: "I have started." })), { stopReason: "toolUse" });
    }
    if (last.text.endsWith("start work")) {
      firstRef = parseTrigger(last.text)!.ref;
      return call("join_replies", {});
    }
    if (last.text.startsWith(`[trigger ${otherRef}]`)) return call("create_ticket", { triggerRef: firstRef, brief: "first task" });
    if (last.text.startsWith("[report ticket example]")) return call("create_ticket", { triggerRef: firstRef, brief: "second task", index: 1 });
    const opened = openedIn(last);
    if (opened !== undefined) {
      // Reply to one Ticket under the mixed Report restriction; the nudge must retain the other Ticket.
      mixedReply = opened.thread;
      return call("reply", { threadKey: opened.thread, text: "Started the second task." });
    }
    if (mixedReply !== undefined && last.role === "toolResult") return say("Starting both tasks now.");
    return say("");
  });
  await withPivot({ main, mainAgent: mixed, messenger, executor: createFakeExecutor(), replyNudge: true, onEvent: (event) => events.push(event) }, async ({ probe }) => {
    otherThread = threadKey("fake:unrelated");
    const other = await messenger.emit({ text: "one more question", inThread: otherThread });
    await probe.mainIdle();
    otherRef = `${SOURCE.entry}:${other.triggerId}`;
    await messenger.emit({ text: "start work" });
    await probe.mainIdle();
    const [first, second] = messenger.openedThreads;
    assert.ok(first && second);
    assert.equal(mixedReply, second.threadKey);
    assert.deepEqual(events.filter((event) => event.kind === "reply-nudged"), [{ kind: "reply-nudged", threadKeys: [first.threadKey, otherThread] }]);
    assert.deepEqual(messenger.sent.map(({ threadKey, text }) => [threadKey, text]).sort(), [
      [first.threadKey, "I have started."], [second.threadKey, "Started the second task."], [otherThread, "I have started."],
    ].sort());
    assert.deepEqual(messenger.posts(messenger.channel), []);
  });
});

test("RN10: Main's landed start reply is not nudged when it finishes with text", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "start work" });
    const opened = openedIn(last);
    if (opened) return call("reply", { threadKey: opened.thread, text: "Started." });
    return say("Finished the turn.");
  });
  await withPivot({ main, executor: createFakeExecutor(), replyNudge: true, onEvent: (event) => events.push(event) }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "start work" });
    await probe.mainIdle();
    const [opened] = messenger.openedThreads;
    assert.ok(opened);
    assert.deepEqual(messenger.sent.map(({ threadKey, text }) => [threadKey, text]), [[opened.threadKey, "Started."]]);
    assert.equal(events.some((event) => event.kind === "reply-nudged"), false);
  });
});

test("RN11: a Ticket created without a messenger leaves its answer in Main", OPTIONS, async () => {
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    return trigger ? call("create_ticket", { triggerRef: trigger.ref, brief: "start work" }) : say("Started.");
  });
  await withPivot({ main, executor: createFakeExecutor(), replyNudge: true, messengerless: true }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("start", "start work"));
    await probe.mainIdle();
    assert.ok(main.calls.some((last) => openedIn(last) !== undefined));
    assert.equal(main.calls.some((last) => NUDGE.test(last.text)), false);
  });
});

test("a reply before the second Ticket opens does not settle its start", OPTIONS, async () => {
  let ref: string;
  let thread: string;
  let turn = 0;
  const main = scripted((last) => {
    if (NUDGE.test(last.text)) return call("reply", { threadKey: thread, text: "Second task started." });
    const trigger = parseTrigger(last.text);
    if (trigger) {
      ref = trigger.ref;
      return call("create_ticket", { triggerRef: ref, brief: "first task" });
    }
    const opened = openedIn(last);
    if (opened && turn++ === 0) {
      thread = opened.thread;
      return call("reply", { threadKey: thread, text: "First task started." });
    }
    if (turn === 1 && last.role === "toolResult") return call("create_ticket", { triggerRef: ref, brief: "second task", index: 1 });
    return say("Both tasks are running.");
  });
  await withPivot({ main, executor: createFakeExecutor(), replyNudge: true }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "start both tasks" });
    await probe.mainIdle();
    assert.equal(messenger.openedThreads.length, 1);
    assert.deepEqual(messenger.posts(messenger.openedThreads[0]!.threadKey).map(({ text }) => text), ["First task started.", "Second task started."]);
  });
});

test("a Report run can announce a Ticket created from an older Trigger", OPTIONS, async () => {
  let priorRef: string;
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) {
      if (last.text.endsWith("start later")) priorRef = trigger.ref;
      return say("");
    }
    if (last.text.startsWith("[report ")) return call("create_ticket", { triggerRef: priorRef, brief: "follow-up task" });
    const opened = openedIn(last);
    if (opened) return call("reply", { threadKey: opened.thread, text: "Follow-up started." });
    return say("");
  });
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry, replyNudge: true }, async (pivot) => {
    const { core, messenger, probe } = pivot;
    const trigger = await messenger.emit({ text: "current task" });
    await probe.mainIdle();
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "current task" });
    await whenAssigned(pivot, telemetry, ticketId);
    await messenger.emit({ text: "start later" });
    await probe.mainIdle();
    await core.report({ ticketId, state: "ready", text: "Current task done." });
    await probe.mainIdle();
    assert.equal(messenger.openedThreads.length, 2);
    assert.deepEqual(messenger.sent.map(({ threadKey, text }) => [threadKey, text]), [[messenger.openedThreads[1]!.threadKey, "Follow-up started."]]);
  });
});

test("a Report's alternative destination cannot settle a new Ticket's start", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const telemetry = observedTelemetry();
  let ref: string;
  let phase: "waiting" | "reported" | "opening" | "retry" = "waiting";
  const main = scripted((last) => {
    if (NUDGE.test(last.text)) {
      phase = "retry";
      return call("reply", { threadKey: "fake:channel", text: "The Report was sent." });
    }
    const trigger = parseTrigger(last.text);
    if (trigger && last.text.endsWith("first task")) ref = trigger.ref;
    if (last.text.startsWith("[report ")) {
      phase = "reported";
      return call("reply", { threadKey: "fake:channel", text: "First task done." });
    }
    if (last.role === "toolResult" && phase === "reported") {
      phase = "opening";
      return call("create_ticket", { triggerRef: ref, brief: "second task", index: 1 });
    }
    if (phase === "opening" || phase === "retry") return say("Second task started.");
    return say("");
  });
  await withPivot({ main, executor: createFakeExecutor(), telemetry, replyNudge: true, onEvent: (event) => events.push(event) }, async (pivot) => {
    const { core, messenger, probe } = pivot;
    const first = await messenger.emit({ text: "first task" });
    await probe.mainIdle();
    const { ticketId, startThread } = await core.createTicket({ source: SOURCE, triggerId: first.triggerId, brief: "first task" });
    await whenAssigned(pivot, telemetry, ticketId);
    const follow = await messenger.emit({ text: "please confirm when done" });
    await probe.mainIdle();
    await core.deliver({ ticketId, source: SOURCE, triggerId: follow.triggerId });
    await core.report({ ticketId, state: "ready", text: "First task done." });
    await probe.mainIdle();
    assert.deepEqual(messenger.posts(messenger.channel).map(({ text }) => text), ["First task done."]);
    assert.deepEqual(events.filter(({ kind }) => kind === "answer-not-sent"), [{ kind: "answer-not-sent", threadKeys: [startThread] }]);
    assert.ok(main.calls.some(({ role, text }) => role === "toolResult" && text.startsWith("wrong_thread:")));
  });
});

test("a Ticket opened while retrying a Report gets its own nudge", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const telemetry = observedTelemetry();
  let ref: string;
  let openingThread: string;
  let phase: "waiting" | "report-reply" | "opening" | "wrong-route" | "opening-reply" = "waiting";
  const main = scripted((last) => {
    if (NUDGE.test(last.text)) {
      if (phase === "opening") {
        phase = "wrong-route";
        openingThread = lastLine(last.text).slice("threads: ".length);
        return call("reply", { threadKey: "fake:channel", text: "Second task started." });
      }
      phase = "report-reply";
      return call("reply", { threadKey: "fake:channel", text: "First task done." });
    }
    const trigger = parseTrigger(last.text);
    if (trigger && last.text.endsWith("first task")) ref = trigger.ref;
    if (last.text.startsWith("[report ")) return say("First task done.");
    if (last.role === "toolResult" && phase === "report-reply") {
      phase = "opening";
      return call("create_ticket", { triggerRef: ref, brief: "second task", index: 1 });
    }
    if (last.role === "toolResult" && phase === "wrong-route") {
      assert.match(last.text, /^wrong_thread:/);
      phase = "opening-reply";
      return call("reply", { threadKey: openingThread, text: "Second task started." });
    }
    return say(phase === "opening" ? "Second task started." : "");
  });
  await withPivot({ main, executor: createFakeExecutor(), telemetry, replyNudge: true, onEvent: (event) => events.push(event) }, async (pivot) => {
    const { core, messenger, probe } = pivot;
    const first = await messenger.emit({ text: "first task" });
    await probe.mainIdle();
    const { ticketId, startThread } = await core.createTicket({ source: SOURCE, triggerId: first.triggerId, brief: "first task" });
    await whenAssigned(pivot, telemetry, ticketId);
    const follow = await messenger.emit({ text: "please confirm when done" });
    await probe.mainIdle();
    await core.deliver({ ticketId, source: SOURCE, triggerId: follow.triggerId });
    await core.report({ ticketId, state: "ready", text: "First task done." });
    await probe.mainIdle();
    assert.deepEqual(events.filter(({ kind }) => kind === "reply-nudged"), Array.from({ length: 2 }, () => ({ kind: "reply-nudged", threadKeys: [startThread] })));
    assert.deepEqual(messenger.posts(startThread).map(({ text }) => text), ["Second task started."]);
    assert.deepEqual(messenger.posts(messenger.channel).map(({ text }) => text), ["First task done."]);
  });
});

test("a legacy retry cannot send the result outside its named Ticket thread", OPTIONS, async () => {
  const oldNudge = defineExtension({
    name: "pivot.test.legacy-retry-route",
    tools: [defineTool({
      name: "queue_legacy_retry",
      description: "Queues a retry in the older format",
      parameters: obj({}),
      async execute(_args, api, context) {
        const root = await api.conversation(api.conversationId, context);
        assert.ok(root);
        await root.submit({ type: "input", whenBusy: "followUp", content: "Old retry", entry: { kind: "pivot.reply-nudge", data: { threadKeys: ["fake:ticket"] } } }, context);
        return {};
      },
    })],
  });
  const main = scripted((last) => {
    if (last.text.endsWith("load old retry")) return call("queue_legacy_retry", {});
    if (last.text === "Old retry") return call("reply", { threadKey: "fake:channel", text: "Ticket result." });
    return say("");
  });
  await withPivot({ main, mainAgent: oldNudge, executor: createFakeExecutor(), replyNudge: true }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "load old retry" });
    await probe.mainIdle();
    assert.ok(main.calls.some(({ role, text }) => role === "toolResult" && text.startsWith("wrong_thread:")));
    assert.deepEqual(messenger.posts(messenger.channel), []);
  });
});

const nudgeKind = "pivot.reply-nudge";
const conversationId = 1 as EntryRecord["conversationId"];
const userMessage = (content: string): NonNullable<EntryRecord["model"]> => [{ role: "user", content, timestamp: 0 }];
const reportCard = (primary: string, ...alternatives: string[]): EntryDraft => ({
  kind: "pivot.report", data: { replyThreads: [primary, ...alternatives] },
  model: userMessage(`[report ticket ticket] state: ready; reply in thread ${primary}\nDone.`),
});
const triggerCard = (threadKey: string, triggerRef: string): EntryDraft => ({
  kind: "pivot.trigger", data: { threadKey, triggerRef, replyOwed: true }, model: userMessage("Question."),
});
const opening = (startThread: string, triggerRef: string): EntryDraft => ({
  kind: "pivot.ticket-created", data: { hasChannel: true, startThread, triggerRef },
});
const replyCalls = (...threads: string[]): EntryDraft => ({
  kind: "assistant", model: [fauxAssistantMessage(threads.map((threadKey) => fauxToolCall("reply", { threadKey, text: "Answer." })))],
});

function nudgeLedger() {
  type Submission = Parameters<Runtime["root"]["submit"]>[0];
  const accepted = new Map<string, EntryDraft>();
  const events: PivotEvent[] = [];
  const runtime = {
    emit: (event: PivotEvent) => events.push(event),
    reportExtension: (error: unknown) => { throw error; },
    root: {
      async submit(input: Submission) {
        assert.equal(input.type, "input");
        assert.equal(input.whenBusy, "followUp");
        assert.ok(input.entry);
        const key = input.requestId ?? `unkeyed:${accepted.size}`;
        if (!accepted.has(key)) accepted.set(key, input.entry);
      },
    },
  } as unknown as Runtime;
  const { afterRun } = createReplyNudgeHook(() => runtime).handlers as Pick<GenerationHooks, "afterRun">;
  return {
    accepted, events,
    async finish(drafts: EntryDraft[], pageSize: number, { runNumber = 0, replay = 1, text = "Final answer." } = {}) {
      const entries = [...drafts, { kind: "assistant", model: [fauxAssistantMessage(text)] }]
        .map((draft, index) => ({ ...draft, id: (1 + runNumber * 1_000 + index) as EntryId, conversationId }));
      const last = entries.at(-1)!.id;
      const run: RunSummary = { first: entries[0]!.id, last, answer: last, reason: "answer" };
      const api = {
        async entry(id: EntryId) { return entries.find((entry) => entry.id === id); },
        async entries(query: Parameters<HookApi["entries"]>[0], limit: number, cursor?: Cursor) {
          const matching = entries.filter(({ id }) => (query.minEntryId === undefined || id >= query.minEntryId) && (query.maxEntryId === undefined || id <= query.maxEntryId));
          if (query.order !== "ascending") matching.reverse();
          const offset = Number(cursor?.offset ?? 0);
          const end = offset + Math.min(pageSize, limit);
          return { items: matching.slice(offset, end), next: end < matching.length ? { offset: end } : undefined };
        },
      } as unknown as HookApi;
      for (let i = 0; i < replay; i++) await afterRun(run, api, CTX);
    },
  };
}

async function retryRoute({ kind, data }: EntryDraft) {
  return replyRoute({ kind, ...(data === undefined ? {} : { data }), id: 1 as EntryId, conversationId }, {
    async ticketThreads() { return undefined; },
    async thread() { return undefined; },
  });
}

test("e6620931 / 971f4c75 / 6fd3bda4: retries retain independent obligations and only unanswered routes across pages", async () => {
  const scenario = fc.record({ pageSize: fc.integer({ min: 1, max: 5 }), settleAfterOpening: fc.boolean(), overlap: fc.boolean(), sharedOpening: fc.boolean() });
  await fc.assert(fc.asyncProperty(scenario, async ({ pageSize, settleAfterOpening, overlap, sharedOpening }) => {
    const { accepted, finish, events } = nudgeLedger();
    const shared = "fake:shared";
    const settledElsewhere = "fake:answered-alternative";
    const pending = "fake:pending-report";
    const pendingAlt = overlap ? shared : "fake:pending-alternative";
    const start = "fake:opening";
    await finish([
      reportCard(shared, settledElsewhere), sharedOpening ? opening(shared, "earlier-trigger") : triggerCard(shared, "unrelated-trigger"),
      triggerCard("fake:parent", "opening-trigger"), reportCard(pending, pendingAlt),
      replyCalls(settledElsewhere, start),
      opening(start, "opening-trigger"), opening("fake:answered-opening", "another-trigger"),
      replyCalls("fake:answered-opening", ...(settleAfterOpening ? [start] : [])),
    ], pageSize);
    assert.equal(accepted.size, 1);
    const expectedPrimaries = new Set([shared, pending, ...(settleAfterOpening ? [] : [start])]);
    assert.equal(events.length, 1);
    const event = events[0];
    assert.equal(event?.kind, "reply-nudged");
    assert.deepEqual(new Set(event.threadKeys), expectedPrimaries);
    assert.equal(event.threadKeys.length, expectedPrimaries.size);
    const retry = await retryRoute([...accepted.values()][0]!);
    assert.equal(retry.restricted, true);
    assert.deepEqual(new Set(retry.threads), new Set([...expectedPrimaries, pendingAlt]));
    assert.equal(retry.threads.length, new Set([...expectedPrimaries, pendingAlt]).size);
  }), { seed: 0x06620931 });
});

test("2281bb20: an earlier retry never suppresses a fresh obligation for the same thread", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 3 }), fc.boolean(), fc.boolean(), async (pageSize, opened, answerOld) => {
    const { accepted, finish, events } = nudgeLedger();
    const thread = "fake:shared";
    const oldAlternative = "fake:old-alternative";
    const newAlternative = "fake:new-alternative";
    await finish([
      { kind: nudgeKind, data: { threadKeys: [thread], replyThreads: [thread, oldAlternative], obligations: [{ thread, alternatives: [thread, oldAlternative] }] } },
      opened ? opening(thread, "older-trigger") : reportCard(thread, newAlternative),
      ...(answerOld ? [replyCalls(oldAlternative)] : []),
    ], pageSize);
    assert.deepEqual(events, [
      ...(answerOld ? [] : [{ kind: "answer-not-sent", threadKeys: [thread] }]),
      { kind: "reply-nudged", threadKeys: [thread] },
    ]);
    assert.equal(accepted.size, 1);
    assert.deepEqual(await retryRoute([...accepted.values()][0]!), { restricted: true, threads: opened ? [thread] : [thread, newAlternative] });
  }), { seed: 0x2281bb20 });
});

test("43123fde / 5502a8eb: queued Reports settle through any recorded alternative and legacy exact destinations still count", async () => {
  const pool = ["fake:a", "fake:b", "fake:c", "fake:d"];
  await fc.assert(fc.asyncProperty(fc.shuffledSubarray(pool, { minLength: 2 }), fc.subarray(pool), fc.boolean(), async (alternatives, replied, includeLegacy) => {
    const primary = alternatives[0]!;
    const legacy = "fake:legacy";
    const { accepted, finish, events } = nudgeLedger();
    await finish([
      { kind: nudgeKind, data: {
        threadKeys: [primary, primary, ...(includeLegacy ? [legacy, legacy] : [])],
        obligations: [{ thread: primary, alternatives }, { thread: primary, alternatives: [...alternatives].reverse() }],
      } },
      replyCalls(...replied),
    ], 1);
    const lost = [...(replied.some((thread) => alternatives.includes(thread)) ? [] : [primary]), ...(includeLegacy ? [legacy] : [])];
    assert.deepEqual(events, lost.length ? [{ kind: "answer-not-sent", threadKeys: lost }] : []);
    assert.equal(accepted.size, 0);
  }), { seed: 0x43123fde });
});

test("6f28b0d8 / 91ef0f46: a replayed run queues one retry with the full Report route and never loops", async () => {
  const plan = fc.record({ count: fc.integer({ min: 1, max: 4 }), replay: fc.integer({ min: 2, max: 4 }), pageSize: fc.integer({ min: 1, max: 4 }), answered: fc.boolean(), silent: fc.boolean(), recover: fc.boolean() });
  await fc.assert(fc.asyncProperty(plan, async ({ count, replay, pageSize, answered, silent, recover }) => {
    const { accepted, finish, events } = nudgeLedger();
    const start = "fake:start";
    const latest = "fake:latest";
    const attached = Array.from({ length: count }, (_, i) => `fake:attached-${i}`);
    const text = silent ? "   " : "Rendered answer.";
    await finish([reportCard(start, ...attached, latest), ...(answered ? [replyCalls(latest)] : [])], pageSize, { replay, text });
    if (silent || answered) {
      assert.equal(accepted.size, 0);
      assert.deepEqual(events, []);
      return;
    }
    assert.equal(accepted.size, 1, "submission deduplicates a replay by requestId");
    const retry = [...accepted.values()][0]!;
    assert.equal(retry.kind, nudgeKind);
    assert.deepEqual(await retryRoute(retry), { restricted: true, threads: [start, ...attached, latest] });
    events.length = 0;
    await finish([retry, ...(recover ? [replyCalls(latest)] : [])], pageSize, { runNumber: 1 });
    assert.equal(accepted.size, 1, "the follow-up cannot itself schedule the same reply again");
    assert.deepEqual(events, recover ? [] : [{ kind: "answer-not-sent", threadKeys: [start] }]);
    await finish([reportCard(start, ...attached, latest)], pageSize, { runNumber: 2 });
    assert.equal(accepted.size, 2, "a distinct answer gets its own retry key");
  }), { seed: 0x6f28b0d8 });
});
