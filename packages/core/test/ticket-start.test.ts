// A Ticket's start (#94, and Kade's call that the core never writes into a person's thread on Main's behalf). Creating a
// Ticket posts nothing; Main learns in the same turn, from create_ticket's own result, which thread opened, and its reply
// there is the first message the person sees. Only when nothing at all reaches that thread does the core send one held,
// fact-only line, after OPEN_NOTICE_DELAY_MS.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { openingMessageId, ticketIdOf } from "../src/ids.ts";
import type { PivotEvent } from "../src/index.ts";
import { call, openedIn, parseCreateResult, parseTrigger, say, scripted, SOURCE, withPivot } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const START = "started on it";

// Main answers in the new thread from the tool result, or stays silent: the two runs the safety net tells apart.
function mainThat(answers: boolean) {
  return scripted((last) => {
    const opened = openedIn(last);
    if (opened) return answers ? call("reply", { threadKey: opened.thread, text: START }) : say("");
    if (last.role === "toolResult") return say("");
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "Write the example" });
    return say("");
  });
}

test("TS1: create_ticket's result tells Main the ticket, its title and its empty thread, and asks for a reply there", OPTIONS, async () => {
  const main = mainThat(false);
  await withPivot({ main, executor: createFakeExecutor() }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "Write the example" });
    await probe.mainIdle();
    const [opened] = messenger.openedThreads;
    assert.ok(opened);
    const result = main.conversations.flat().find((entry) => entry.role === "toolResult" && parseCreateResult(entry.text) !== undefined);
    assert.ok(result, "the tool result reached Main in the same turn");
    const parsed = parseCreateResult(result.text)!;
    assert.equal(parsed.thread, opened.threadKey, "it names the thread the messenger opened");
    assert.match(result.text, /title "Write the example"/, "and the title");
    assert.match(result.text, new RegExp(`\\nnext: nothing has been posted in ${opened.threadKey} yet\\. Reply there now`), "and asks Main to answer there");
    // Nothing about a start notice anywhere Main reads it: the core posts none.
    for (const entry of main.conversations.flat()) assert.doesNotMatch(entry.text, /start notice/i);
    assert.deepEqual(messenger.sent, [], "creating a Ticket posted nothing");
  });
});

test("TS2: Main's own reply is the thread's first message, and the core's held line is dropped unsent", OPTIONS, async () => {
  const main = mainThat(true);
  await withPivot({ main, executor: createFakeExecutor(), openNoticeDelayMs: 0 }, async ({ core, messenger, probe }) => {
    const trigger = await messenger.emit({ text: "Write the example" });
    await probe.mainIdle();
    const thread = messenger.openedThreads[0]!.threadKey;
    await probe.sweepOutbox();
    assert.deepEqual(messenger.posts(thread).map((post) => post.text), [START], "only Main's line, never a core one");
    const held = await core.read({ kind: "receipt", messageId: openingMessageId(ticketIdOf(SOURCE, trigger.triggerId, 0)) });
    assert.equal(held?.status, "gone", "the held line ended without being sent");
  });
});

test("TS3: a thread nobody wrote in gets one fact-only line after the delay, once, and the host hears why", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const main = mainThat(false);
  await withPivot({ main, executor: createFakeExecutor(), openNoticeDelayMs: 0, onEvent: (event) => events.push(event) }, async ({ messenger, probe }) => {
    const trigger = await messenger.emit({ text: "Write the example" });
    await probe.mainIdle();
    const thread = messenger.openedThreads[0]!.threadKey;
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    assert.deepEqual(messenger.posts(thread), [], "nothing before the sweep");
    await probe.sweepOutbox();
    await probe.sweepOutbox();
    const posts = messenger.posts(thread);
    assert.equal(posts.length, 1, "exactly one line, and a second sweep sends nothing more");
    assert.equal(posts[0]!.messageId, openingMessageId(ticketId));
    assert.ok(posts[0]!.text.includes(ticketId), "it carries the Ticket's id: the one fact the person is missing");
    assert.deepEqual(
      events.filter((event) => event.kind === "ticket-unanswered"),
      [{ kind: "ticket-unanswered", ticketId, threadKey: thread }],
      "the lifecycle says Main's run left the thread silent",
    );
  });
});

test("TS4: inside the delay the held line waits; it never goes out before Main had its chance", OPTIONS, async () => {
  const main = mainThat(false);
  await withPivot({ main, executor: createFakeExecutor(), openNoticeDelayMs: 3_600_000 }, async ({ messenger, probe }) => {
    await messenger.emit({ text: "Write the example" });
    await probe.mainIdle();
    await probe.sweepOutbox();
    assert.deepEqual(messenger.sent, [], "a silent thread inside the delay stays silent");
  });
});
