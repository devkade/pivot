import { obj, str, type Static } from "@earendil-works/pi-schema";

export const messengerSettings = obj({
  botId: str({ minLength: 1, description: "The bot user the credential must belong to; start fails on a mismatch." }),
  guildId: str({ minLength: 1, description: "The server (guild) the watched channel is in." }),
  channelId: str({ minLength: 1, description: "The watched channel; Tickets open threads from it." }),
  credential: str({ minLength: 1, description: "Name of the bot token item in Pivot's credential file (auth.json)." }),
});

export type MessengerSettings = Static<typeof messengerSettings>;
