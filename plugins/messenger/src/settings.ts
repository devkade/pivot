import { obj, str, type Static } from "@earendil-works/pi-schema";

export const messengerSettings = obj({
  botId: str({
    minLength: 1,
    description: "The bot user, as registered in agent-messenger (which holds its token); start fails if the token belongs to another bot.",
  }),
  guildId: str({ minLength: 1, description: "The server (guild) the watched channel is in." }),
  channelId: str({ minLength: 1, description: "The watched channel; Tickets open threads from it." }),
});

export type MessengerSettings = Static<typeof messengerSettings>;
