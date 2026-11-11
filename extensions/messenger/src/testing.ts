// The platform-constraint contract every fake Discord transport in this repo must obey. It drives only the DiscordTransport
// interface, so a hand-written fake that is looser than real Discord fails here instead of letting a real bug pass every
// test (a thread started from a message that is itself in a thread did exactly that).
//
// When a live Discord run reveals a new platform rule, add it here as a contract case first, with the Discord API
// documentation URL that states it, then make every fake obey it. Only rules you can cite belong here.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DiscordGoneError, type DiscordTransport } from "./transport.ts";

export interface DiscordTransportUnderTest {
  readonly transport: DiscordTransport;
  // A text channel the transport already holds, as the extension's watched channel.
  readonly channelId: string;
}

export function discordTransportContract(name: string, makeTransport: () => DiscordTransportUnderTest): void {
  describe(`discord transport contract: ${name}`, () => {
    // Start Thread from Message: https://docs.discord.com/developers/resources/channel#start-thread-from-message
    // The endpoint creates a PUBLIC_THREAD on a GUILD_TEXT channel and an ANNOUNCEMENT_THREAD on a GUILD_ANNOUNCEMENT
    // channel; a thread is neither, so a message inside a thread cannot start another thread. Observed live: Discord refuses it.
    it("createThreadFromMessage on a message that is inside a thread rejects", async () => {
      const { transport, channelId } = makeTransport();
      const top = await transport.sendMessage(channelId, "top-level", "contract-top");
      const thread = await transport.createThreadFromMessage(channelId, top.id, "t");
      const inside = await transport.sendMessage(thread.id, "inside the thread", "contract-inside");
      await assert.rejects(transport.createThreadFromMessage(thread.id, inside.id, "nested"));
      await assert.rejects(transport.getChannel(inside.id), DiscordGoneError);
    });

    // Same endpoint as above, plus the channel object: https://docs.discord.com/developers/resources/channel#channel-object-channel-structure
    // (`parent_id`: "for threads: id of the text channel this thread was created").
    it("createThreadFromMessage on a top-level message of the watched channel succeeds and returns a thread of that channel", async () => {
      const { transport, channelId } = makeTransport();
      const top = await transport.sendMessage(channelId, "top-level", "contract-top");
      const thread = await transport.createThreadFromMessage(channelId, top.id, "t");
      const info = await transport.getChannel(thread.id);
      assert.equal(info.id, thread.id);
      assert.equal(info.parentId, channelId);
    });

    // Start Thread from Message: "The id of the created thread will be the same as the id of the source message".
    // https://docs.discord.com/developers/resources/channel#start-thread-from-message
    it("the thread started from a message has the id of that message", async () => {
      const { transport, channelId } = makeTransport();
      const top = await transport.sendMessage(channelId, "top-level", "contract-top");
      const thread = await transport.createThreadFromMessage(channelId, top.id, "t");
      assert.equal(thread.id, top.id);
    });
  });
}
