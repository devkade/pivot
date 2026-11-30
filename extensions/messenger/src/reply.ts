import type { ReplyTarget } from "@pivot/extension-api";
import type { DiscordMessageEvent, DiscordReference, DiscordTransport } from "./transport.ts";

// A message is Pivot's when Discord names the bot as its author, or when this process posted it (memory only).
export function isPivotMessage(ref: Pick<DiscordReference, "authorId" | "messageId">, botUserId: string | undefined, botMessageIds: ReadonlySet<string>): boolean {
  return (ref.authorId !== undefined && ref.authorId === botUserId) || (ref.messageId !== undefined && botMessageIds.has(ref.messageId));
}

// The message a Discord reply points at, for the Trigger's `replyTo`. Discord embeds the target in the event
// (`referenced_message`) on a live message and in history; only when it did not is the target read once over REST.
// A failed read never stops the message: the Trigger then carries the target's id (and its author id, when Discord
// named it) without its text.
export async function replyTargetOf(
  event: DiscordMessageEvent,
  transport: Pick<DiscordTransport, "getMessage">,
  botUserId: string | undefined,
  botMessageIds: ReadonlySet<string>,
): Promise<ReplyTarget | undefined> {
  const ref = event.reference;
  const messageId = ref?.messageId;
  if (ref === undefined || messageId === undefined || ref.forward === true) return undefined;
  let target = ref.message;
  if (target === undefined) {
    try {
      const read = await transport.getMessage(ref.channelId ?? event.channelId, messageId);
      target = { author: read.author, content: read.content };
    } catch {
      target = null;
    }
  }
  const authorId = target?.author.id ?? ref.authorId;
  const author =
    target != null
      ? { id: target.author.id, ...(target.author.name !== undefined ? { name: target.author.name } : {}) }
      : authorId !== undefined
        ? { id: authorId }
        : undefined;
  return {
    messageId,
    ...(author !== undefined ? { author } : {}),
    ...(target != null ? { text: target.content } : {}),
    ...(isPivotMessage({ authorId, messageId }, botUserId, botMessageIds) ? { fromPivot: true } : {}),
  };
}
