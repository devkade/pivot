import assert from "node:assert/strict";
import { test } from "node:test";
import { entryId, threadKey, type Trigger } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { say, scripted, withPivot } from "./kit.ts";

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
