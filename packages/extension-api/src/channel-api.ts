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
  send(threadKey: ThreadKey, text: string, messageId: string, attempt?: SendAttempt): Promise<"sent" | "gone">;
  // Takes the start Trigger, not a key: Discord opens the thread from the message id and Slack replies to the
  // original ts, and both live in trigger.raw (e4). Idempotent per start Trigger.
  openThread?(trigger: Trigger, title: string): Promise<ThreadKey>;
  // Where this entry's notices go (a Watchdog's, a Ticket's with no Thread of its own). The entry owns the format;
  // the same value every call.
  homeThread(): ThreadKey;
  // True when the messages in this Thread form one conversation; false for a channel stream. Default true.
  attachable?(threadKey: ThreadKey): boolean;
  health?(): readonly HealthEntry[];
}
