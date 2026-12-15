import { arr, bool, int, obj, opt, str, type Static } from "@earendil-works/pi-schema";

export const messengerSettings = obj({
  botId: str({
    minLength: 1,
    description: "The bot user, as registered in agent-messenger (which holds its token); start fails if the token belongs to another bot.",
  }),
  guildId: str({ minLength: 1, description: "The server (guild) the watched channel is in." }),
  channelId: str({ minLength: 1, description: "The home channel, watched; Tickets open threads from it, and Pivot's own notices go here." }),
  ownerId: opt(str({ minLength: 1, description: "The Discord user id of the person allowed to answer numbered question cards directly. Absent: a channel owner id reported by Discord may still authorize, else numbered replies stay ordinary messages." })),
  extraChannelIds: opt(
    arr(str({ minLength: 1 }), { description: "More channels in the same server, watched like channelId. Default none." }),
  ),
  freeResponseChannelIds: opt(
    arr(str({ minLength: 1 }), {
      description: "Watched channels (channelId or extraChannelIds) where no mention is needed, whatever requireMention says. Default none.",
    }),
  ),
  catchUpMaxPerThread: opt(
    int({ minimum: 1, description: "Messages read per channel or thread in one catch-up after a restart or a dropped connection. Default 500." }),
  ),
  requireMention: opt(
    bool({
      description:
        "Whether a message in a watched channel must @mention the bot (or reply to it) to be addressed to Pivot. false: any person's message there is addressed. Bots' messages always need a mention. Default true.",
    }),
  ),
  ignoreNoMention: opt(
    bool({
      description:
        "With requireMention false: stay silent when a message @mentions other users but not the bot, so Pivot does not jump into talk directed at someone else. Default true.",
    }),
  ),
});

export type MessengerSettings = Static<typeof messengerSettings>;
