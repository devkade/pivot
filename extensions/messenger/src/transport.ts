// The platform seam of the Discord messenger. The extension speaks only this interface, so tests drive a fake transport and
// the real one (agent-messenger-transport.ts) is the only code touching the network.

export interface DiscordAuthor {
  readonly id: string;
  readonly name?: string;
  readonly bot?: boolean;
}

export interface DiscordReference {
  readonly messageId?: string;
  // The channel the target is in, when Discord said; a reply's target is in the reply's own channel.
  readonly channelId?: string;
  readonly authorId?: string;
  // The target as Discord embedded it (`referenced_message`): absent when Discord did not include it, null when Discord
  // says the target was deleted.
  readonly message?: { readonly author: DiscordAuthor; readonly content: string } | null;
  // A forwarded message also carries a reference, but it is not a reply to anything.
  readonly forward?: true;
}

export interface DiscordMessageEvent {
  readonly id: string;
  // The channel or thread the message was posted in.
  readonly channelId: string;
  readonly author: DiscordAuthor;
  readonly content: string;
  // Milliseconds since the Unix epoch.
  readonly timestamp: number;
  // User ids the message @mentions.
  readonly mentions: readonly string[];
  // Set when the message replies to another message.
  readonly reference?: DiscordReference;
  // The nonce the message was posted with. Only a live (gateway) event carries it: Discord does not return a nonce for
  // a message read from history.
  readonly nonce?: string;
}

export interface DiscordChannelInfo {
  readonly id: string;
  // The parent channel when this channel is a thread.
  readonly parentId?: string;
  // The user who created the channel; for a thread Pivot opened, the bot. Lets a restarted extension recognise its threads.
  readonly ownerId?: string;
}

export type ConnectionState = "connected" | "disconnected" | "error";

export interface TransportHandlers {
  // Resolves once the extension has processed the message; the transport delivers the next one only after that.
  message(event: DiscordMessageEvent): Promise<void>;
  connection(state: ConnectionState, detail?: string): void;
}

export interface TransportConnection {
  // The bot's own user id, used to drop its own messages.
  readonly botUserId: string;
  close(): Promise<void>;
}

// The channel or thread no longer exists (HTTP 404, Discord "Unknown Channel").
export class DiscordGoneError extends Error {
  constructor(message = "discord channel is gone") {
    super(message);
    this.name = "DiscordGoneError";
  }
}

export interface DiscordPostedMessage {
  readonly id: string;
  readonly timestamp?: number;
}

export interface DiscordTransport {
  connect(handlers: TransportHandlers): Promise<TransportConnection>;
  // The returned id is the decimal Snowflake of the original post, including on nonce deduplication.
  // A transport without the original platform timestamp may omit it.
  // `nonce` lets Discord drop a duplicate post; throws DiscordGoneError when the channel is gone.
  // `replyToMessageId` (a message in the same channel) makes the post a Discord reply to it; a vanished target is ignored.
  sendMessage(channelId: string, text: string, nonce: string, replyToMessageId?: string): Promise<DiscordPostedMessage>;
  // Adds the bot's own reaction (a unicode emoji) to a message. Idempotent.
  addReaction(channelId: string, messageId: string, emoji: string): Promise<void>;
  // Idempotent: a message already carrying a thread answers that thread's id.
  createThreadFromMessage(channelId: string, messageId: string, name: string): Promise<{ readonly id: string }>;
  // Newest first, as Discord returns them; beforeId excludes that message and all newer ones.
  getMessages(channelId: string, limit: number, beforeId?: string): Promise<readonly DiscordMessageEvent[]>;
  // The messages after `afterId` (exclusive), oldest first, at most `limit` (1..100).
  getMessagesAfter(channelId: string, afterId: string, limit: number): Promise<readonly DiscordMessageEvent[]>;
  getChannel(channelId: string): Promise<DiscordChannelInfo>;
  // Fresh channel metadata, not the cached parent lookup. Undefined means Discord omitted the field.
  lastMessageId?(channelId: string): Promise<string | null | undefined>;
  // One message by id; throws DiscordGoneError when it or its channel is gone.
  getMessage(channelId: string, messageId: string): Promise<DiscordMessageEvent>;
}
