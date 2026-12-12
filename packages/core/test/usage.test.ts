import assert from "node:assert/strict";
import { test } from "node:test";
import { entryId, threadKey, type Trigger, type WatchdogFactory } from "@pivot/extension-api";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import { CTX } from "../src/ctx.ts";
import { readUsage } from "../src/usage.ts";
import { call, parseTrigger, say, scripted, withPivot } from "./kit.ts";
import { execForQuestions, periodsSettled, rep, withAttention } from "./attention-kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

test("readUsage lifts each Ticket, every model call and tool call by role, and Main's answers from stored records", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "ready", text: "done" }) : undefined));
  await withAttention({ exec }, async (world) => {
    const { ticketId } = await world.ticket();
    await world.telemetry.waitFor(periodsSettled(world.pivot, ticketId, 1), "the Ticket to complete");
    await world.pivot.messenger.emit({ text: "how is it going?" });
    await world.pivot.probe.mainIdle();
    const facts = await readUsage(world.pivot.storage);
    assert.equal(facts.tickets.length, 1);
    const [ticket] = facts.tickets;
    assert.equal(ticket?.ticketId, ticketId);
    assert.equal(ticket?.runs, 1);
    assert.ok(ticket?.firstEndedAt !== undefined && ticket.firstEndedAt >= ticket.startedAt);
    assert.ok(facts.calls.some((call) => call.role === "main"), "Main's calls");
    assert.ok(facts.calls.some((call) => call.role === "executor" && call.ticketId === ticketId), "the Executor's calls, with their Ticket");
    assert.ok(facts.tools.some((tool) => tool.role === "executor" && tool.tool === "report"));
    assert.ok(facts.answers.length >= 1, "the person's message to Main");
    assert.ok(facts.answers.every((answer) => answer.enteredAt >= answer.receivedAt));
    assert.equal((await readUsage(world.pivot.storage, { since: Date.now() + 60_000 })).tickets.length, 0, "since drops what came before it");
  });
});

test("readUsage finds Main's conversation with no Ticket yet", TEST_OPTIONS, async () => {
  await withAttention({}, async (world) => {
    await world.pivot.messenger.emit({ text: "hello" });
    await world.pivot.probe.mainIdle();
    const facts = await readUsage(world.pivot.storage);
    assert.equal(facts.tickets.length, 0);
    assert.ok(facts.calls.some((call) => call.role === "main"), "Main's calls are read without a Ticket to find Main by");
    assert.ok(facts.answers.length >= 1);
  });
});

// Review of #293: a Watchdog notice is no person's message whatever its Source is named; a messenger message is answered
// only by a reply into its Thread (Main's plain text never reaches that person); a Ticket created for one message does
// not answer another.
test("readUsage counts a person's message as answered only by what reaches them, and leaves Watchdog notices out", TEST_OPTIONS, async () => {
  let notify: ((trigger: Trigger) => Promise<void>) | undefined;
  const watchdog: WatchdogFactory = () => ({ kind: "watchdog", name: "people-watcher", start: async (receive) => void (notify = receive) });
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger && last.text.includes("reply to me")) return call("reply", { threadKey: trigger.thread, text: "here you go" });
    if (trigger && last.text.includes("make a ticket for the other one")) return call("create_ticket", { triggerRef: "fake-messenger:not-this-one", brief: "x" });
    return say("noted in my own conversation");
  });
  await withPivot({ main, executor: createFakeExecutor(), messenger: createFakeMessenger(), watchdogs: [watchdog] }, async ({ messenger, probe, storage }) => {
    await messenger.emit({ text: "reply to me" });
    await probe.mainIdle();
    await messenger.emit({ text: "text is not delivered to me" });
    await probe.mainIdle();
    await messenger.emit({ text: "make a ticket for the other one" });
    await probe.mainIdle();
    await notify?.({ source: { entry: entryId("people-watcher") }, triggerId: "w1", threadKeys: [threadKey("watch:1")], author: { id: "watchdog" }, text: "a ticket is silent", addressed: true, receivedAt: Date.now(), raw: {} });
    await probe.mainIdle();
    const facts = await readUsage(storage);
    assert.equal(facts.answers.length, 3, "the Watchdog's notice is not counted, though its Source name looks like a person's");
    assert.deepEqual(facts.answers.map((answer) => answer.answeredAt !== undefined), [true, false, false]);
    assert.ok(facts.answers.every((answer) => answer.firstResponseAt !== undefined), "Main responded to each");
  });
});

// Review of #293 (#299): a reply answers the person only once its Receipt is sent, and the wait ends when it was sent,
// not when Main called `reply`. A reply into a Thread that is gone never reached them.
test("readUsage counts a reply as an answer only once its Receipt is sent, at the time it was sent", TEST_OPTIONS, async () => {
  const messenger = createFakeMessenger();
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger && last.text.includes("gone before the reply")) messenger.deleteThread(threadKey(trigger.thread));
    if (trigger) return call("reply", { threadKey: trigger.thread, text: "here you go" });
    return say("ok");
  });
  await withPivot({ main, executor: createFakeExecutor(), messenger }, async ({ probe, storage }) => {
    await messenger.emit({ text: "gone before the reply", inThread: threadKey("fake:gone") });
    await probe.mainIdle();
    await messenger.emit({ text: "this one arrives" });
    await probe.mainIdle();
    const sent: number[] = [];
    for (const doc of (await storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind: "pivot.receipt" }, 50, undefined, CTX)).items) {
      const value = (await storage.document(doc.id, "current", CTX))?.value as { status?: string; updatedAt?: number } | undefined;
      if (value?.status === "sent" && typeof value.updatedAt === "number") sent.push(value.updatedAt);
    }
    assert.equal(sent.length, 1, "one Receipt reached its Thread");
    const facts = await readUsage(storage);
    assert.deepEqual(facts.answers.map((answer) => answer.answeredAt), [undefined, sent[0]]);
  });
});

// A reply that is sent only on a later retry does not hide a second reply that reached the person first.
test("readUsage takes the first reply that was sent, not the first reply Main made", TEST_OPTIONS, async () => {
  const messenger = createFakeMessenger();
  let thread: string | undefined;
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) thread = trigger.thread;
    if (trigger) return call("reply", { threadKey: trigger.thread, text: "first try" });
    if (thread !== undefined && last.text.includes("is pending")) return call("reply", { threadKey: thread, text: "second try" });
    return say("ok");
  });
  let skew = 0;
  await withPivot({ main, executor: createFakeExecutor(), messenger, now: () => Date.now() + skew }, async ({ probe, storage }) => {
    messenger.failNextSends(1);
    await messenger.emit({ text: "answer me" });
    await probe.mainIdle();
    skew = 60 * 60_000; // past the retry backoff
    await probe.sweepOutbox();
    const sent = new Map<string, number>();
    for (const doc of (await storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind: "pivot.receipt" }, 50, undefined, CTX)).items) {
      const value = (await storage.document(doc.id, "current", CTX))?.value as { status?: string; text?: string; updatedAt?: number } | undefined;
      if (value?.status === "sent" && value.text !== undefined && value.updatedAt !== undefined) sent.set(value.text, value.updatedAt);
    }
    assert.deepEqual([...sent.keys()].sort(), ["first try", "second try"], "the first reply went out on a retry");
    assert.ok(sent.get("second try")! < sent.get("first try")!, "after the second");
    const facts = await readUsage(storage);
    assert.deepEqual(facts.answers.map((answer) => answer.answeredAt), [sent.get("second try")]);
  });
});

// A `create_ticket` call answers the message only once it made the Ticket: a call the core refused (here, an Executor id
// nothing configures) is Main's attempt, not the person's answer, and the call that answers them is the one that works.
test("readUsage credits a Ticket's creation when it succeeded, and leaves a refused call unanswered", TEST_OPTIONS, async () => {
  const refs: string[] = [];
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger !== undefined) refs.push(trigger.ref);
    if (trigger !== undefined) return call("create_ticket", { triggerRef: trigger.ref, brief: "on nobody", executor: "no-such-executor" });
    if (last.role === "toolResult" && refs.length === 1 && last.text.includes("no-such-executor")) return call("create_ticket", { triggerRef: refs[0]!, brief: "on the default" });
    return say("that did not work");
  });
  await withPivot({ main, executor: createFakeExecutor(), messenger: createFakeMessenger() }, async ({ messenger, probe, storage }) => {
    await messenger.emit({ text: "make me a ticket" });
    await probe.mainIdle();
    const facts = await readUsage(storage);
    assert.equal(facts.answers.length, 1);
    assert.ok(facts.tools.some((tool) => tool.tool === "create_ticket" && tool.isError === true), "the first call was refused");
    const created = facts.tools.find((tool) => tool.tool === "create_ticket" && tool.isError !== true);
    assert.ok(created !== undefined, "the retry made the Ticket");
    assert.equal(facts.answers[0]?.answeredAt, created.at + (created.durationMs ?? 0), "answered when the Ticket was made, not by the refused call");
    assert.ok(facts.answers[0]?.firstResponseAt !== undefined, "Main responded");
  });
});
