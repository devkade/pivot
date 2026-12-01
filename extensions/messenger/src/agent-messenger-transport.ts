// The only file importing agent-messenger: its gateway listener carries incoming messages; REST goes through rest.ts
// because the pinned client's sendMessage takes no nonce and it has no start-thread-from-message call.
import { DiscordBotClient, DiscordBotListener, DiscordIntent } from "agent-messenger/discordbot";
import type { DiscordGatewayMessageCreateEvent } from "agent-messenger/discordbot";
import { createDiscordRest, messageEventFromRaw, type DiscordRestOptions, type RawMessage } from "./rest.ts";
import type { DiscordTransport, TransportConnection, TransportHandlers } from "./transport.ts";

const INTENTS = DiscordIntent.Guilds | DiscordIntent.GuildMessages | DiscordIntent.MessageContent;

export function createAgentMessengerTransport(options: DiscordRestOptions): DiscordTransport {
  const rest = createDiscordRest(options);
  return {
    sendMessage: rest.sendMessage,
    addReaction: rest.addReaction,
    createThreadFromMessage: rest.createThreadFromMessage,
    getMessages: rest.getMessages,
    getMessagesAfter: rest.getMessagesAfter,
    getChannel: rest.getChannel,
    lastMessageId: rest.lastMessageId,
    getMessage: rest.getMessage,

    async connect(handlers: TransportHandlers): Promise<TransportConnection> {
      const client = await new DiscordBotClient().login({ token: await options.getToken() });
      const me = await client.testAuth();
      const listener = new DiscordBotListener(client, { intents: INTENTS });
      let queue: Promise<void> = Promise.resolve();
      listener.on("message_create", (event: DiscordGatewayMessageCreateEvent) => {
        // The pinned client's type names neither field, but the event is the gateway payload as Discord sent it.
        const raw = event as DiscordGatewayMessageCreateEvent & Pick<RawMessage, "message_reference" | "referenced_message" | "nonce">;
        queue = queue.then(() => handlers.message(messageEventFromRaw(raw)));
      });
      listener.on("connected", () => handlers.connection("connected"));
      listener.on("disconnected", () => handlers.connection("disconnected"));
      listener.on("error", (error: Error) => handlers.connection("error", error.message));
      await listener.start();
      return {
        botUserId: me.id,
        async close() {
          listener.stop();
          await queue;
          handlers.connection("disconnected", "stopped");
        },
      };
    },
  };
}
