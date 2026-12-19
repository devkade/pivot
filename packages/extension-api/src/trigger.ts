import type { EntryId } from "./entry.ts";
import type { TriggerImage } from "./image.ts";
import type { ThreadKey } from "./thread.ts";

// Ticket ids derive from (entry, triggerId, index), so the entry must be stable across restarts. Identity is the
// settings entry, not the package or the extension's own declared name (02): a deployment's `instance` is a setting,
// never identity.
export interface SourceInstance {
  readonly entry: EntryId;
}

export interface Author {
  readonly id: string;
  readonly name?: string;
}

// The message a Trigger replies to, as the platform showed it. Only `messageId` is certain: a target the extension could not
// read (deleted, or the lookup failed) has no `author` and no `text`, and the Trigger is still delivered.
/** A Source-verified owner reply candidate to a numbered Pivot card sent in the same Thread. */
export interface CardReply {
  readonly scope?: never;
  /** The Ticket whose question card the person is answering. */
  readonly ticketId: string;
  /** Card generation (`pv`): the seq of the Report whose Interview surface produced the numbered card. */
  readonly pv: number;
}

export interface ReplyTarget {
  // The platform's id of the replied-to message, in the same id space as `Trigger.triggerId`.
  readonly messageId: string;
  // The id of the stored entry, in Main's conversation, that the replied-to message came from: the integer before any `.` of
  // the `ConversationEntry.id` the console draws, never a `SourceInstance` entry key and never `messageId`. A message the core
  // relayed (a Report card, Main's own answer) has no `triggerId` in any Thread, so this is the only id that names what the
  // person pointed at, and `read_entry` reads it. Absent when the sender does not know it.
  readonly entryId?: number;
  readonly author?: Author;
  // The whole text as the platform returned it; the core cuts it for display.
  readonly text?: string;
  // True when the target is one of Pivot's own messages.
  readonly fromPivot?: boolean;
}

export interface Trigger {
  readonly source: SourceInstance;
  readonly triggerId: string;
  // The first key is the primary Thread.
  readonly threadKeys: readonly [ThreadKey, ...ThreadKey[]];
  readonly author: Author;
  readonly text: string;
  // True when the platform shows the message was meant for Pivot: an @mention of the bot, a reply to one of its messages,
  // or a message in a thread it opened. The extension still delivers unaddressed messages; the core files them as filtered
  // (Disposition) unless their Thread already has Subscriptions.
  readonly addressed: boolean;
  // Whether a Ticket may be started from this Trigger (`create_ticket`). A Source whose Triggers are not a person's own
  // message says so itself: a schedule that comes due carries the permission its own brief was given by the person who set
  // it, and a fire of a schedule that was not given it says `false`, which the core refuses. Absent: the Trigger is a
  // person's own message, which always may start a Ticket. It never permits what only a person decides: merging,
  // deploying or publishing.
  readonly mayStart?: boolean;
  // Milliseconds since the Unix epoch.
  readonly receivedAt: number;
  // Set when the message is a platform reply to another message (a Discord reply). Absent on a plain message.
  readonly replyTo?: ReplyTarget;
  // Set only by a Source that verified the author is the channel owner and remembers the last numbered card sent in
  // the Thread. Absent on every ordinary message and on a Source that cannot verify the owner.
  readonly cardReply?: CardReply | { readonly scope: "main"; readonly pv: number; readonly ticketId?: never };
  // Platform data. The core stores it with the primary threadKey and text as the Trigger's entry data (e2). Replies are
  // routed by a per-Thread reply call, never by reading entries back: under `steer`, two Threads shared one answer entry.
  readonly raw: Readonly<Record<string, unknown>>;
  // Images the person sent with this message, already prepared by the Source at its boundary: decoded, upright and
  // scaled with Durable's `fitImage` to `preparationLimits`, in a format a provider takes inline. The core keys each by
  // its own hash, stores the bytes once in the `pivot.attachment` family, and puts the image itself into Main's message;
  // no routing record holds the bytes. Absent on a text message, and on a Trigger rebuilt from its record it carries the
  // ref metadata alone.
  readonly images?: readonly TriggerImage[];
}

// Resolves once the core has durably taken the Trigger, so an extension may advance its cursor afterwards. Delivering the
// same Trigger twice is harmless: catch-up after a reconnect replays history and the core dedupes by source + triggerId.
export type Receive = (trigger: Trigger) => Promise<void>;
