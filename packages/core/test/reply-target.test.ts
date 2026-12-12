import assert from "node:assert/strict";
import { test } from "node:test";
import type { Cursor, Storage } from "@earendil-works/pi-durable";
import type { ReplyTarget, ThreadKey, Trigger } from "@pivot/extension-api";
import { CTX } from "../src/ctx.ts";
import { CoreError } from "../src/errors.ts";
import { deliveryText, REPLY_TEXT_MAX, replyLine } from "../src/messages.ts";
import { relayText } from "../src/receive.ts";
import { newTicket, withFollow } from "./follow-kit.ts";
import { SOURCE, withTimeout } from "./kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

const plain = {
  source: { entry: "p" },
  triggerId: "t2",
  threadKeys: ["p:thread"],
  author: { id: "u1", name: "Ann" },
  text: "yes, do that",
  addressed: true,
  receivedAt: 0,
  raw: {},
} as unknown as Trigger;

const replying = (replyTo: ReplyTarget): Trigger => ({ ...plain, replyTo });

// The Trigger's own record, as the console and a later delivery read it back.
async function storedTrigger(storage: Storage, triggerId: string): Promise<Record<string, unknown> | undefined> {
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind: "pivot.trigger" }, 100, cursor, CTX);
    cursor = page.next;
    for (const record of page.items) {
      const stored = await storage.document(record.id, "current", CTX);
      const value = stored?.value as Record<string, unknown> | undefined;
      if (value?.triggerId === triggerId) return value;
    }
  } while (cursor !== undefined);
  return undefined;
}

test("RT1: a plain message has no reply line, and its card and delivery text are what they were", () => {
  assert.equal(replyLine(plain), undefined);
  assert.equal(relayText(plain, [], true, true, undefined).includes("in reply to"), false);
  assert.equal(deliveryText(plain), "The person (Ann) wrote in thread p:thread (message p:t2): yes, do that");
});

test("RT2: a reply names the target message, its author and its text, on one line", () => {
  const trigger = replying({ messageId: "t1", author: { id: "u2", name: "Bob" }, text: "Shall I\n  delete the old branch?" });
  const line = 'in reply to: message p:t1 from Bob: "Shall I delete the old branch?"';
  assert.equal(replyLine(trigger), line);
  const card = relayText(trigger, [], true, true, undefined).split("\n");
  assert.ok(card.includes(line), card.join("\n"));
  assert.equal(card.at(-1), "yes, do that", "the person's own text stays the card's last line");
  assert.equal(
    deliveryText(trigger),
    'The person (Ann) wrote in thread p:thread (message p:t2, in reply to message p:t1 from Bob: "Shall I delete the old branch?"): yes, do that',
  );
});

test("RT3: a reply to Pivot's own message says so", () => {
  const trigger = replying({ messageId: "t1", author: { id: "bot", name: "Pivot" }, text: "Done: PR opened", fromPivot: true });
  assert.equal(replyLine(trigger), `in reply to: message p:t1 from Pivot (Pivot's own message): "Done: PR opened"`);
  assert.equal(replyLine(replying({ messageId: "t1", fromPivot: true })), "in reply to: message p:t1 from Pivot (its text could not be read)");
});

test("RT4: a target the messenger could not read still names its id (and author id), without text", () => {
  assert.equal(replyLine(replying({ messageId: "t1" })), "in reply to: message p:t1 (its text could not be read)");
  assert.equal(replyLine(replying({ messageId: "t1", author: { id: "u9" } })), "in reply to: message p:t1 from u9 (its text could not be read)");
  assert.equal(replyLine(replying({ messageId: "t1", author: { id: "u9" }, text: "  " })), "in reply to: message p:t1 from u9 (no text)");
});

test("RT5: a long target text is cut to REPLY_TEXT_MAX characters without splitting a character", () => {
  const long = `${"가".repeat(REPLY_TEXT_MAX - 4)}😀😀 and more that is cut`;
  const line = replyLine(replying({ messageId: "t1", author: { id: "u2", name: "Bob" }, text: long }))!;
  const quoted = /: "(.*)"$/.exec(line)![1]!;
  assert.ok(quoted.length <= REPLY_TEXT_MAX, `${quoted.length}`);
  assert.equal(quoted, `${"가".repeat(REPLY_TEXT_MAX - 4)}...`, "the emoji that did not fit whole was left out");
});

test("RT6: a reply reaches Main's card and, delivered, the Executor; a malformed target is refused", TEST_OPTIONS, async () => {
  await withFollow({}, async ({ pivot, main, executor }) => {
    const { startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const target = { messageId: "msg-earlier", author: { id: "bot", name: "Pivot" }, text: "Which file should I change?", fromPivot: true };
    const follow = await pivot.messenger.emit({ text: "FOLLOW: the config one", inThread: startThread as ThreadKey, addressed: true, replyTo: target });
    await withTimeout(executor.whenDelivered(1), "extension.deliver");

    const line = `in reply to: message ${SOURCE.entry}:msg-earlier from Pivot (Pivot's own message): "Which file should I change?"`;
    const cards = main.calls.map((call) => call.text).filter((text) => text.includes("FOLLOW: the config one"));
    assert.ok(cards.some((card) => card.split("\n").includes(line)), cards.join("\n---\n"));
    const delivered = executor.deliveries[0]!.input;
    assert.ok(delivered.includes(`(message ${SOURCE.entry}:${follow.triggerId}, in reply to message ${SOURCE.entry}:msg-earlier from Pivot`), delivered);

    await assert.rejects(
      pivot.core.receive({ ...follow, triggerId: "bad-reply", replyTo: { messageId: "" } }),
      (error: unknown) => error instanceof CoreError && error.code === "invalid_input",
    );
  });
});

test("RT7: a reply naming the entry of Pivot's own message carries that id to the card, the record and back", TEST_OPTIONS, async () => {
  await withFollow({}, async ({ pivot, main, executor }) => {
    const { startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    const target = { messageId: "msg-earlier", entryId: 4321, author: { id: "bot", name: "Pivot" }, text: "Which file should I change?", fromPivot: true };
    const follow = await pivot.messenger.emit({ text: "FOLLOW: the config one", inThread: startThread as ThreadKey, addressed: true, replyTo: target });
    await withTimeout(executor.whenDelivered(1), "extension.deliver");

    // Main reads the entry id on the reply line, named as a conversation entry so it is not mistaken for the source
    // instance's key in `message <entry>:<messageId>`.
    const line = `in reply to: message ${SOURCE.entry}:msg-earlier from Pivot (Pivot's own message) (conversation entry 4321, read it with read_entry): "Which file should I change?"`;
    const cards = main.calls.map((card) => card.text).filter((text) => text.includes("FOLLOW: the config one"));
    assert.ok(cards.some((card) => card.split("\n").includes(line)), cards.join("\n---\n"));
    // The Executor reads the same reply and is told no id it has no tool for.
    const delivered = executor.deliveries[0]!.input;
    assert.ok(delivered.includes(`in reply to message ${SOURCE.entry}:msg-earlier from Pivot (Pivot's own message): "Which file should I change?"`), delivered);
    assert.ok(!delivered.includes("read_entry"), delivered);
    assert.ok(!delivered.includes("conversation entry"), delivered);

    // The Trigger's record keeps it, so a reader of the record has the same id: an entry a compaction or /clear took out
    // of Main's context is still the entry the person pointed at.
    assert.deepEqual((await storedTrigger(pivot.storage, follow.triggerId))?.replyTo, {
      messageId: "msg-earlier",
      entryId: 4321,
      author: { id: "bot", name: "Pivot" },
      text: "Which file should I change?",
      fromPivot: true,
    });
    // A reply that names no entry keeps the record it had, and an entry id that is not one is refused.
    const { entryId: _named, ...nameless } = target;
    const plainFollow = await pivot.messenger.emit({ text: "FOLLOW: no entry named", inThread: startThread as ThreadKey, addressed: true, replyTo: nameless });
    const plainRecord = (await storedTrigger(pivot.storage, plainFollow.triggerId))?.replyTo as Record<string, unknown> | undefined;
    assert.ok(plainRecord !== undefined, "the reply itself is recorded");
    assert.equal("entryId" in plainRecord, false, "and no entry id is invented for it");
    await assert.rejects(
      pivot.core.receive({ ...follow, triggerId: "bad-entry", replyTo: { messageId: "m", entryId: 0 } }),
      (error: unknown) => error instanceof CoreError && error.code === "invalid_input",
    );
  });
});
