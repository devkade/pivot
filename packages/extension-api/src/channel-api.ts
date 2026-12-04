import type { HealthEntry } from "./health.ts";
import type { TextLimit } from "./text.ts";
import type { ThreadKey } from "./thread.ts";
import type { Trigger } from "./trigger.ts";

// Set when an earlier attempt to send this messageId may have reached the Channel (a crash or an error between the
// send and its confirmation). The time the first attempt began, not the latest: any attempt may have posted, so nothing
// of this message on the platform is older. Milliseconds since the Unix epoch, taken from the core's clock.
export interface SendAttempt {
  readonly earlierAttemptAt?: number;
}

/** One confirmed platform post. `order` is a positive decimal integer comparable within the same Thread. */
export interface ChannelPost {
  readonly order: string;
  readonly postedAt: number;
}

export type ChannelSendResult = "sent" | "gone" | { readonly status: "sent"; readonly post: ChannelPost };

/** Unknown boundaries never justify suppressing an opening notice. */
export function postIsAfter(order: string | undefined, boundary: string | null | undefined): boolean {
  if (order === undefined || boundary === undefined || !/^[1-9][0-9]*$/.test(order)) return false;
  return boundary === null || (/^[1-9][0-9]*$/.test(boundary) && BigInt(order) > BigInt(boundary));
}

// Outbound (issue 04 splits this out of today's fused MessengerExtension). A surface with a trigger and no channel
// answers in the request itself: no Receipt is ever queued for it (create-ticket.ts and reply.ts check
// `rt.channel(entry)` before queuing one).
export interface ChannelAPI {
  // See TriggerAPI.name: identity migration and the health board's label only.
  readonly name?: string;
  // How much text this Channel carries in one message, and the unit the platform counts it in. The core does not split
  // or trim: `send` still takes the whole text, and a Channel that cannot carry it cuts it with `splitText` and keeps
  // its own send loop (the nonces, the in-doubt lookup) so exactly-once delivery holds piece by piece.
  readonly textLimit: TextLimit;
  // `messageId` is stable per outgoing message so a retry after Recovery does not post twice. "gone": the Thread no
  // longer exists. When `attempt.earlierAttemptAt` is set the extension must first establish whether that attempt
  // landed and answer "sent" without posting if it did. If it cannot establish that, it throws; it never posts blind.
  // Return the newest actual piece when its order and time are known, including on deduplication. Bare "sent"
  // confirms delivery without proving when it happened.
  send(threadKey: ThreadKey, text: string, messageId: string, attempt?: SendAttempt): Promise<ChannelSendResult>;
  // Reconcile an exhausted send without posting any pieces. Undefined means history did not confirm a complete send.
  // Throw if history cannot be read. Channels without this hook cannot confirm exhausted sends.
  confirmSend?(threadKey: ThreadKey, text: string, messageId: string, earlierAttemptAt: number): Promise<Exclude<ChannelSendResult, "gone"> | undefined>;
  // The newest platform post at observation; null is confirmed empty, undefined or an error is unknown.
  latestPost?(threadKey: ThreadKey): Promise<ChannelPost | null | undefined>;
  // Takes the start Trigger, not a key: Discord opens the thread from the message id and Slack replies to the
  // original ts, and both live in trigger.raw (e4). Idempotent per start Trigger.
  openThread?(trigger: Trigger, title: string): Promise<ThreadKey>;
  // When the destination is known without I/O, core can commit it before opening. `open: false` reuses an existing thread.
  planThread?(trigger: Trigger): { readonly threadKey: ThreadKey; readonly open: boolean };
  // Where this entry's notices go (a Watchdog's, a Ticket's with no Thread of its own). The entry owns the format;
  // the same value every call.
  homeThread(): ThreadKey;
  // True when the messages in this Thread form one conversation; false for a channel stream. Default true.
  attachable?(threadKey: ThreadKey): boolean;
  health?(): readonly HealthEntry[];
}
