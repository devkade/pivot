import assert from "node:assert/strict";
import { test } from "node:test";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { obj } from "@earendil-works/pi-schema";
import { threadKey, type ThreadKey, type Trigger } from "@pivot/extension-api";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import type { PivotEvent } from "../src/events.ts";
import { call, consoleTrigger, observedTelemetry, openedIn, parseTrigger, say, scripted, SOURCE, startPivot, whenAssigned, withPivot } from "./kit.ts";
import { crashAt, fell, shield } from "./recovery-kit.ts";

// The reply nudge (reply-nudge.ts): a Main run asked to answer in a messenger thread that ends in text without `reply`
// is asked once more, and Main answers with `reply` itself. The core never posts the text on its own (8caa427).

const OPTIONS = { timeout: 30_000 };
const NUDGE = /^\[pivot\] Your last message was not delivered/;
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

// A message queued while Main answers wins over the nudge's continuation (pi-durable takes one only with no user item
// queued): the run that message starts owes the lost answer too, and its end nudges it, even though it ends silent.
test("RN12: a message queued behind a lost answer does not drop its nudge", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const messenger = createFakeMessenger();
  const other = threadKey("fake:other");
  const main = scripted(async (last) => {
    if (NUDGE.test(last.text)) return call("reply", { threadKey: lastLine(last.text).replace("threads: ", ""), text: "2 open tickets" });
    if (last.text.endsWith("how many tickets are open?")) {
      await messenger.emit({ text: "who is on call?", inThread: other });
      return say("There are 2 open tickets.");
    }
    if (last.text.endsWith("who is on call?")) return call("reply", { threadKey: other, text: "Kim" });
    return say("");
  });
  await withPivot({ main, messenger, executor: createFakeExecutor(), replyNudge: true, onEvent: (event) => events.push(event) }, async ({ probe }) => {
    await messenger.emit({ text: "how many tickets are open?" });
    await probe.mainIdle();
    assert.equal(main.calls.filter((c) => NUDGE.test(c.text)).length, 1, "one nudge");
    assert.deepEqual(messenger.sent.map((m) => [m.threadKey, m.text]), [[other, "Kim"], [messenger.channel, "2 open tickets"]]);
    assert.deepEqual(events.filter((e) => e.kind === "reply-nudged"), [{ kind: "reply-nudged", threadKeys: [messenger.channel] }]);
    assert.equal(events.filter((e) => e.kind === "answer-not-sent").length, 0);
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

// A crash in the nudge's task loses nothing and repeats nothing: before its commit the task decides again from the
// transcript, after it the run continues from the stored decision. The answer was committed before the task ran, so the
// person's message is not asked again either.
for (const point of ["nudge.before-commit", "nudge.after-commit"] as const) {
  test(`RN13: a crash at ${point} nudges once and the reply posts once`, OPTIONS, async () => {
    const main = scripted((last) => {
      if (NUDGE.test(last.text)) return call("reply", { threadKey: lastLine(last.text).replace("threads: ", ""), text: "2 open tickets" });
      if (parseTrigger(last.text)) return say("There are 2 open tickets.");
      return say("");
    });
    const messenger = createFakeMessenger();
    const base = new MemoryStorage();
    const crash = crashAt(point);
    const first = await startPivot({ main, messenger, executor: createFakeExecutor(), replyNudge: true, storage: crash.wrap(base), testHooks: crash.hooks });
    await messenger.emit({ text: "how many tickets are open?" });
    await fell(first, crash);
    const platform = messenger.restart();
    await withPivot({ main, messenger: platform, executor: createFakeExecutor(), replyNudge: true, storage: shield(base) }, async ({ probe }) => {
      await probe.mainIdle();
      assert.equal(main.calls.filter((c) => parseTrigger(c.text) !== undefined).length, 1, "the person's message was answered once");
      assert.equal(main.calls.filter((c) => NUDGE.test(c.text)).length, 1, "one nudge across both processes");
      assert.deepEqual(platform.posts(platform.channel).map(({ text }) => text), ["2 open tickets"]);
    });
  });
}
