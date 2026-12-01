import { readPagesAfter } from "./paging.ts";
import { snowflakeAt } from "./rest.ts";
import type { DiscordMessageEvent, DiscordTransport } from "./transport.ts";

// What the in-doubt lookup reads: the thread's history, Pivot's own id and the nonce of each own message this process saw.
export interface OwnHistory {
  readonly transport: DiscordTransport;
  readonly botUserId: string | undefined;
  readonly postedNonces: ReadonlyMap<string, string>;
}

// One piece of the message being sent, and the nonce it is posted with.
export interface Chunk {
  readonly text: string;
  readonly nonce: string;
}

interface LandedChunk {
  readonly message: DiscordMessageEvent;
  readonly nonceVerified: boolean;
}

// Which chunks of one message already landed: the thread is read once and each of Pivot's messages is matched to the
// earliest chunk not yet accounted for, so a repeated text pairs with the right index and a chunk whose post failed is
// never taken for its neighbour. A message whose nonce this process saw belongs only to the chunk that nonce names, so
// another message's identical text (a second "Done.") is not taken for it; one posted while this process was not
// watching (before a restart) can only be matched by its text, because a history read carries no nonce.
// Only a short page proves that an unmatched chunk did not land; a full page needs another read.
export async function findOwnChunks(history: OwnHistory, channelId: string, chunks: readonly Chunk[], since: number): Promise<Map<number, LandedChunk>> {
  const { transport, botUserId, postedNonces } = history;
  if (botUserId === undefined) throw new Error("discord messenger: cannot verify an earlier send before start");
  const landed = new Map<number, LandedChunk>();
  let from = 0;
  await readPagesAfter((after, limit) => transport.getMessagesAfter(channelId, after, limit), snowflakeAt(since), Infinity, (message) => {
    if (message.author.id === botUserId) {
      const nonce = message.nonce ?? postedNonces.get(message.id);
      const index = chunks.findIndex(
        (chunk, at) => at >= from && !landed.has(at) && chunk.text === message.content && (nonce === undefined || nonce === chunk.nonce),
      );
      if (index >= 0) {
        landed.set(index, { message, nonceVerified: nonce !== undefined });
        from = index + 1;
      }
    }
    return landed.size < chunks.length;
  });
  return landed;
}
