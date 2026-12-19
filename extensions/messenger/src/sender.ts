import { createHash } from "node:crypto";
import { parseCardMarker, type CardReply, type ChannelAPI, type ChannelSendResult, type HostServices, type TextLimit } from "@pivot/extension-api";
import { messageText } from "./view.ts";
import { splitMarkdown } from "./fences.ts";
import { channelOf } from "./keys.ts";
import { type Chunk, findOwnChunks } from "./own-chunks.ts";
import type { RenderPlans } from "./render-plans.ts";
import { DiscordGoneError, type DiscordPostedMessage, type DiscordTransport } from "./transport.ts";

// Discord rejects content above 2000 code points. The live API accepted 2000 emoji and rejected 2001 on 2026-11-17.
// The chunk budget leaves room below the platform limit.
export const DISCORD_TEXT_LIMIT: TextLimit = { max: 2000, unit: "code-points" };
export const DISCORD_CHUNK_LIMIT: TextLimit = { max: DISCORD_TEXT_LIMIT.max - 100, unit: DISCORD_TEXT_LIMIT.unit };
export const LOOKUP_SKEW_MS = 60_000;
const DEFAULT_NONCE_WINDOW_MS = 120_000;

export function nonceFor(messageId: string): string {
  return createHash("sha256").update(messageId).digest("hex").slice(0, 25);
}

// Chunk 0 keeps the original nonce for sends that were already in doubt before splitting was added.
export function chunkNonce(messageId: string, index: number): string {
  return index === 0 ? nonceFor(messageId) : nonceFor(`${messageId}#${index}`);
}

interface SenderOptions {
  readonly viewCatalogs?: HostServices["viewCatalogs"];
  // Read at every send: the plans live in the entry's store, which is only known once the entry starts.
  readonly renderPlans: () => RenderPlans;
  readonly transport: DiscordTransport;
  readonly now: () => number;
  readonly nonceWindowMs: number | undefined;
  readonly botUserId: () => string | undefined;
  readonly botMessageIds: Set<string>;
  readonly postedNonces: Map<string, string>;
  readonly replyTarget: Map<string, string>;
  // Remembers the last numbered card sent in a channel, so the receiver can mark an owner's numeric reply with its
  // generation. The marker is stripped from the posted text before rendering/chunking.
  readonly rememberCard?: (channelId: string, card: CardReply, posts: readonly string[]) => Promise<void> | void;
}

type Sender = Pick<ChannelAPI, "send"> & Required<Pick<ChannelAPI, "confirmSend">>;

export function createSender(options: SenderOptions): Sender {
  const { transport, now, nonceWindowMs = DEFAULT_NONCE_WINDOW_MS, botUserId, botMessageIds, postedNonces, replyTarget } = options;
  const sent = new Map<string, Exclude<ChannelSendResult, "gone">>();
  const findLanded = (channelId: string, chunks: readonly Chunk[], earlier: number) =>
    findOwnChunks({ transport, botUserId: botUserId(), postedNonces }, channelId, chunks, earlier - LOOKUP_SKEW_MS);
  // The text a message was rendered to on its first attempt, and that same rendering on every retry: the catalogs may
  // have changed since, and the landed post carries the words of the attempt that actually went out.
  const chunksOf = async (text: string, messageId: string, mode: "first" | "retry" | "confirm") => {
    const plans = options.renderPlans();
    const planned = await plans.get(messageId);
    const rendered = planned ?? messageText(text, options.viewCatalogs?.());
    // Only marker-bearing text can change with the catalog. A guessed rendering can confirm a match,
    // but must never become the saved plan or justify posting an unmatched chunk.
    const uncertain = planned === undefined && mode !== "first" && text.includes("{{");
    if (planned === undefined && !uncertain && mode !== "confirm") await plans.put(messageId, rendered);
    const chunks = splitMarkdown(rendered, DISCORD_CHUNK_LIMIT).map((piece, index) => ({ text: piece, nonce: chunkNonce(messageId, index) }));
    return { chunks, uncertain };
  };
  return {
    async send(key, text, messageId, attempt) {
      const channelId = channelOf(key);
      const marker = parseCardMarker(text);
      const visible = marker === undefined ? text : marker.text;
      const known = sent.get(messageId);
      if (known !== undefined) return known;
      const earlier = attempt?.earlierAttemptAt;
      const { chunks, uncertain } = await chunksOf(visible, messageId, earlier === undefined ? "first" : "retry");
      try {
        // Inside the window the nonce dedupes. After it, a failed lookup must never lead to a blind post.
        const landed = earlier !== undefined && (uncertain || now() - earlier > nonceWindowMs) ? await findLanded(channelId, chunks, earlier) : undefined;
        if (uncertain && landed?.size !== chunks.length) throw new Error("discord messenger: missing first rendering for an earlier send");
        const { newest, posts } = await postMissing(options, channelId, chunks, landed);
        const result = rememberSent(replyTarget, sent, channelId, messageId, newest);
        await options.renderPlans().settle(messageId);
        if (marker) {
          const { text: _text, ...card } = marker;
          await options.rememberCard?.(channelId, card, posts);
        }
        return result;
      } catch (error) {
        if (error instanceof DiscordGoneError) {
          await options.renderPlans().settle(messageId);
          return "gone";
        }
        throw error;
      }
    },
    async confirmSend(key, text, messageId, earlierAttemptAt) {
      const channelId = channelOf(key);
      const marker = parseCardMarker(text);
      const known = sent.get(messageId);
      if (known !== undefined) return known;
      const { chunks } = await chunksOf(marker === undefined ? text : marker.text, messageId, "confirm");
      if (chunks.length === 0) return undefined;
      const landed = await findLanded(channelId, chunks, earlierAttemptAt);
      if (landed.size !== chunks.length) return undefined;
      for (const post of landed.values()) botMessageIds.add(post.id);
      const result = rememberSent(replyTarget, sent, channelId, messageId, landed.get(chunks.length - 1));
      await options.renderPlans().settle(messageId);
      if (marker) {
        const { text: _text, ...card } = marker;
        await options.rememberCard?.(channelId, card, [...landed.values()].map(post => post.id));
      }
      return result;
    },
  };
}

async function postMissing(
  { transport, botMessageIds, postedNonces, replyTarget }: SenderOptions,
  channelId: string,
  chunks: readonly Chunk[],
  landed: ReadonlyMap<number, DiscordPostedMessage> | undefined,
): Promise<{ newest: DiscordPostedMessage; posts: string[] }> {
  const posts: string[] = [];
  let newest: DiscordPostedMessage | undefined;
  const replyTo = replyTarget.get(channelId);
  for (const [index, chunk] of chunks.entries()) {
    let posted = landed?.get(index);
    if (posted === undefined) {
      posted = await transport.sendMessage(channelId, chunk.text, chunk.nonce, index === 0 ? replyTo : undefined);
      postedNonces.set(posted.id, chunk.nonce);
    }
    posts.push(posted.id);
    botMessageIds.add(posted.id);
    // A missing middle piece can land after the final piece. Compare Snowflakes, not chunk indexes or times.
    if (newest === undefined || BigInt(posted.id) > BigInt(newest.id)) newest = posted;
  }
  if (newest === undefined) throw new Error("discord messenger: no message pieces to send");
  return { newest, posts };
}

function rememberSent(
  replyTarget: Map<string, string>,
  sent: Map<string, Exclude<ChannelSendResult, "gone">>,
  channelId: string,
  messageId: string,
  newest: DiscordPostedMessage | undefined,
): Exclude<ChannelSendResult, "gone"> {
  replyTarget.delete(channelId);
  const result: Exclude<ChannelSendResult, "gone"> = newest?.timestamp === undefined
    ? "sent"
    : { status: "sent", post: { order: newest.id, postedAt: newest.timestamp } };
  sent.set(messageId, result);
  return result;
}
