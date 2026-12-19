import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cardMarker, type ExtensionHandle, type Trigger } from "@pivot/extension-api";
import { createFakeSourceContext } from "@pivot/extension-api/testing";
import { createDiscordMessenger, discordThreadKey } from "../src/index.ts";
import { CHANNEL_ID, createFakeTransport, testConfig } from "./fake-transport.ts";

const OWNER = "person-1";
const OTHER = "person-2";

function config(ownerId = OWNER) {
  return testConfig({ ownerId });
}

async function started(transport = createFakeTransport(), context = createFakeSourceContext()) {
  const extension = createDiscordMessenger(config(), transport);
  const triggers: Trigger[] = [];
  const handle = (await extension.start(async (trigger) => {
    triggers.push(trigger);
  }, context)) as ExtensionHandle;
  await extension.whenIdle();
  return { transport, extension, context, triggers, handle };
}

describe("discord messenger numbered question cards", () => {
  it("strips the card marker before posting and marks only the channel owner's reply with the card generation", async () => {
    const { transport, extension, triggers, handle } = await started();
    try {
      const thread = discordThreadKey(CHANNEL_ID);
      await extension.send(thread, `Which branch?\n1. Ship · merges now\n2. Hold · waits\n${cardMarker("T1", 7)}`, "card-1");
      assert.equal(transport.sends[0]?.text, "Which branch?\n1. Ship · merges now\n2. Hold · waits");

      await transport.post(CHANNEL_ID, { content: "2", author: { id: OWNER, name: "Owner" } });
      const ownerReply = triggers.find((trigger) => trigger.text === "2")!;
      assert.deepEqual(ownerReply.cardReply, { ticketId: "T1", pv: 7 });

      await transport.post(CHANNEL_ID, { content: "2", author: { id: OTHER, name: "Someone" } });
      const otherReply = triggers.filter((trigger) => trigger.text === "2").at(-1)!;
      assert.equal(otherReply.cardReply, undefined, "a non-owner reply is never a card-answer candidate");

      await transport.post(CHANNEL_ID, { content: "2번으로 할게요, 나머지는 알아서", author: { id: OWNER, name: "Owner" } });
      const invalid = triggers.find((trigger) => trigger.text === "2번으로 할게요, 나머지는 알아서")!;
      assert.equal(invalid.text, "2번으로 할게요, 나머지는 알아서", "non-grammar text still reaches the core as an ordinary message");
      assert.equal(invalid.addressed, false);

      await extension.send(thread, `Which branch?\n1. Ship today\n2. Wait\n${cardMarker("T1", 8)}`, "card-2");
      await transport.post(CHANNEL_ID, { content: "1", author: { id: OWNER, name: "Owner" } });
      const afterNewCard = triggers.find((trigger) => trigger.text === "1")!;
      assert.deepEqual(afterNewCard.cardReply, { ticketId: "T1", pv: 8 }, "the newest card generation rides the reply");
    } finally {
      await handle.stop();
    }
  });

  it("restores a Main card and ignores replies targeting another post or channel", async () => {
    const first = await started();
    const thread = discordThreadKey(CHANNEL_ID);
    const post = await first.extension.send(thread, "When?\n[[pivot-card main:ask:7]]", "ask-7");
    await first.handle.stop();
    assert.equal(first.transport.sends[0]?.text, "When?");
    assert.ok(typeof post === "object" && post.post);
    const second = await started(first.transport, first.context);
    try {
      const reply = async (messageId: string, channelId = CHANNEL_ID) => {
        await second.transport.post(CHANNEL_ID, { content: "1", author: { id: OWNER }, reference: { messageId, channelId } });
        return second.triggers.at(-1)?.cardReply;
      };
      const older = String(BigInt(post.post.order) - 1n);
      await second.transport.post(CHANNEL_ID, { id: older, content: "1", author: { id: OWNER } });
      assert.equal(second.triggers.at(-1)?.triggerId, older);
      assert.equal(second.triggers.at(-1)?.cardReply, undefined, "a late event older than the card is unbound");
      assert.deepEqual(await reply(post.post.order), { scope: "main", pv: 7 });
      assert.equal(await reply("previous"), undefined);
      assert.equal(await reply(post.post.order, "elsewhere"), undefined);
    } finally {
      await second.handle.stop();
    }
  });

  it("keeps the card generation across a restart, so a replayed owner reply names the same card", async () => {
    const transport = createFakeTransport();
    const context = createFakeSourceContext();
    const first = await started(transport, context);
    await first.extension.send(discordThreadKey(CHANNEL_ID), `Which?\n1. A\n2. B\n${cardMarker("T2", 4)}`, "card-1");
    await first.handle.stop();

    const second = await started(transport, context);
    try {
      await transport.post(CHANNEL_ID, { content: "2", author: { id: OWNER, name: "Owner" } });
      const reply = second.triggers.find((trigger) => trigger.text === "2")!;
      assert.deepEqual(reply.cardReply, { ticketId: "T2", pv: 4 });
    } finally {
      await second.handle.stop();
    }
  });

  it("an owner message before any card, or a channel with no owner configured, stays an ordinary Trigger", async () => {
    const fresh = await started();
    await fresh.transport.post(CHANNEL_ID, { content: "2", author: { id: OWNER } });
    assert.equal(fresh.triggers.find((trigger) => trigger.text === "2")?.cardReply, undefined);
    await fresh.handle.stop();

    const transport = createFakeTransport();
    const extension = createDiscordMessenger(testConfig(), transport);
    const triggers: Trigger[] = [];
    const handle = (await extension.start(async (trigger) => {
      triggers.push(trigger);
    }, createFakeSourceContext())) as ExtensionHandle;
    try {
      await extension.send(discordThreadKey(CHANNEL_ID), `Which?\n1. A\n2. B\n${cardMarker("T1", 3)}`, "card-1");
      await transport.post(CHANNEL_ID, { content: "2", author: { id: OWNER } });
      assert.equal(triggers.find((trigger) => trigger.text === "2")?.cardReply, undefined, "without owner identity no reply is authorized");
    } finally {
      await handle.stop();
    }
  });
});
