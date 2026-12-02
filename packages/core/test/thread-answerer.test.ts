import assert from "node:assert/strict";
import { test } from "node:test";
import { entryId, threadKey, type Trigger } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { call, openedIn, parseCreateResult, parseTrigger, say, scripted, withPivot } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

// A GitHub-shaped source: a Trigger arrives, but no entry anywhere provides a channel for it. Nothing in this test
// registers "github" as an extension at all, the same way CONSOLE_SOURCE in kit.ts needs none: a Channel lookup for
// an unregistered entry is simply absent, exactly as for a registered entry that only provides a trigger.
const GITHUB_SOURCE = { entry: entryId("github") };

function githubTrigger(triggerId: string, text: string): Trigger {
  return {
    source: GITHUB_SOURCE,
    triggerId,
    threadKeys: [threadKey(`github:${triggerId}`)],
    author: { id: "github-actor" },
    text,
    addressed: true,
    receivedAt: 1_000,
    raw: {},
  };
}

test("a Ticket opened from one entry's Trigger is answered through another entry's channel (home channel)", OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  await withPivot({ main, executor: createFakeExecutor(), homeChannel: "fake-messenger" }, async ({ core, messenger }) => {
    const trigger = githubTrigger("gh1", "fix the thing");
    await core.receive(trigger);

    const created = await core.createTicket({ source: GITHUB_SOURCE, triggerId: trigger.triggerId, brief: "fix the thing" });
    assert.equal(created.created, true);

    // The source (GitHub) has no channel; the home channel (the fake messenger, standing in for Discord) opened the
    // Thread, instead of the Ticket answering nowhere. Creation posts nothing there, but the held fallback line is written
    // for that channel, so a silent thread would still be told the Ticket exists.
    assert.equal(messenger.openedThreads.length, 1);
    assert.equal(created.startThread, messenger.openedThreads[0]!.threadKey);
    assert.deepEqual(messenger.sent, [], "creation posted nothing");
    assert.equal((await core.read({ kind: "receipt", messageId: `open:${created.ticketId}` }))?.threadKey, created.startThread);

    // The Ticket's result is answered through that same channel, not in plain text in Main: a Thread's answerer,
    // recorded once at creation, outlives the trigger that opened it.
    await core.reply({ threadKey: created.startThread, text: "all done", idempotencyKey: "result-1" });
    assert.ok(messenger.posts(created.startThread).some((post) => post.text === "all done"));
  });
});

test("Main announces a new Ticket through its actual answerer and does not announce it again on repeat", OPTIONS, async () => {
  let repeated = false;
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "fix the thing" });
    const opened = last.role === "user" ? openedIn(last) : undefined;
    if (opened) return call("reply", { threadKey: opened.thread, text: "Started the fix" });
    if (last.role === "toolResult" && last.text.startsWith("message ") && !repeated) {
      repeated = true;
      return call("create_ticket", { triggerRef: "github:gh1", brief: "fix the thing" });
    }
    return say("");
  });
  await withPivot({ main, executor: createFakeExecutor(), homeChannel: "fake-messenger" }, async ({ core, messenger, probe }) => {
    await core.receive(githubTrigger("gh1", "fix the thing"));
    await probe.mainIdle();
    const [opened] = messenger.openedThreads;
    assert.ok(opened);
    assert.deepEqual(messenger.posts(opened.threadKey).map((post) => post.text), ["Started the fix"]);
    const created = main.conversations.flat().find((entry) => entry.role === "toolResult" && entry.text.startsWith("ticket ") && entry.text.includes(" created;"));
    assert.equal(parseCreateResult(created?.text ?? "")?.thread, opened.threadKey);
    assert.ok(created?.text.includes(`next: Reply in thread ${opened.threadKey}`));
    const repeat = main.conversations.flat().find((entry) => entry.role === "toolResult" && entry.text.includes("already existed"));
    assert.ok(repeat);
    assert.doesNotMatch(repeat.text, /\nnext:/);
  });
});

test("a Ticket opened from a source with its own channel is answered through it, unaffected by a configured home channel", OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  await withPivot({ main, executor: createFakeExecutor(), homeChannel: "fake-messenger" }, async ({ core, messenger }) => {
    const trigger = await messenger.emit({ text: "do the thing" });
    const created = await core.createTicket({ source: { entry: entryId(messenger.name) }, triggerId: trigger.triggerId, brief: "do the thing" });
    assert.equal(created.created, true);
    assert.equal(messenger.openedThreads.length, 1);
    assert.equal(created.startThread, messenger.openedThreads[0]!.threadKey);
  });
});
