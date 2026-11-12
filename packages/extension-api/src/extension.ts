import type { ExecutorContext, SourceContext } from "./context.ts";
import type { ExecutorAgentProfile } from "./executor.ts";
import type { HealthEntry } from "./health.ts";
import type { Assignment } from "./report.ts";
import type { ThreadKey } from "./thread.ts";
import type { Receive, Trigger } from "./trigger.ts";

// A hot reload swaps the facet but leaves what the old version started running, and a function captured before the
// reload stays the old version (e6), so the core stops the old extension through this handle.
export interface ExtensionHandle {
  stop(): Promise<void>;
}

export type StartResult = void | ExtensionHandle;

interface ExtensionBase {
  readonly name: string;
  health?(): readonly HealthEntry[];
}

// The Source seam. Long-lived state (cursors, connections) belongs outside the extension object: a reload builds a new one (e6).
export interface SourceExtension extends ExtensionBase {
  start(receive: Receive, context: SourceContext): Promise<StartResult>;
}

export interface SendAttempt {
  // Set when an earlier attempt to send this messageId may have reached the Channel (a crash or an error between the
  // send and its confirmation). Milliseconds since the Unix epoch, taken from the core's clock.
  readonly earlierAttemptAt?: number;
}

export interface MessengerExtension extends SourceExtension {
  readonly kind: "messenger";
  // `messageId` is stable per outgoing message so a retry after Recovery does not post twice. "gone": the Thread no longer exists.
  // When `attempt.earlierAttemptAt` is set the extension must first establish whether that attempt landed and answer "sent"
  // without posting if it did. If it cannot establish that, it throws; it never posts blind.
  send(threadKey: ThreadKey, text: string, messageId: string, attempt?: SendAttempt): Promise<"sent" | "gone">;
  // Takes the start Trigger, not a key: Discord opens the thread from the message id and Slack replies to the original
  // ts, and both live in trigger.raw (e4). Idempotent per start Trigger: asking again returns the same key, because the
  // core opens the thread before it commits the Ticket and a crash in between may repeat the call.
  openThread?(trigger: Trigger, title: string): Promise<ThreadKey>;
  // The newest `limit` messages, oldest first, in the Thread (bot messages included). Only a count limit: the pinned
  // agent-messenger has no before/after cursor for Discord (e4). A Trigger in the result is never delivered through receive.
  threadContext(threadKey: ThreadKey, options?: { readonly limit?: number }): Promise<readonly Trigger[]>;
  // Pure and synchronous, no I/O. The Threads the Trigger's text points at explicitly (a link, a thread mention), in
  // first-occurrence order, without duplicates. The Trigger's own Threads need not be removed: the core drops them.
  extractReferences?(trigger: Trigger): readonly ThreadKey[];
  // True when the messages in this Thread form one conversation; false for a channel stream. Default true. The core
  // attaches only a conversation to a Ticket.
  attachable?(threadKey: ThreadKey): boolean;
  // The Thread where this messenger's notices go (Watchdog notices, for one). The messenger owns the key format; the
  // same value every call.
  homeThread(): ThreadKey;
  health(): readonly HealthEntry[];
}

export interface Delivery {
  // Stable per delivered message: submitting the same key twice runs nothing twice.
  readonly key: string;
}

// `start` resolves once the Assignment is running, not when it ends; results come back later through
// `context.core.report`. Starting the same Assignment again (Recovery) must not run it twice. `stop` is idempotent, and
// no Report for the Ticket begins after it resolves. For a Durable Executor the core also aborts the conversation itself;
// `stop` then only releases what the extension started outside it (processes, timers).
//
// Two kinds, told apart by `agentProfile`:
// - With a profile, the core makes the Ticket's conversation, hands it in `context.conversation` and the extension drives it.
// - Without one (an external agent such as Claude Code or Codex), the core makes no conversation: the Executor does the
//   work itself and reports itself through `context.core.report`, owning its own progress. After a restart the core
//   calls `start` or `deliver` again for the same Assignment; the Executor then reattaches to the work it already
//   runs, or reports `failed`. It must never run the same Assignment twice.
// Several Executors can be configured; the person or Main picks one per Ticket, and the choice is kept on the Ticket.
export interface ExecutorExtension extends ExtensionBase {
  readonly kind: "executor";
  // What this Executor is for, in a sentence. Main reads it to choose between Executors, so say what it is good at.
  // The settings file may override it per entry.
  readonly description: string;
  // Declare it to run in the core's conversation (see executor.ts); omit it for an executor that runs elsewhere.
  agentProfile?(assignment: Assignment): ExecutorAgentProfile;
  start(assignment: Assignment, context: ExecutorContext): Promise<StartResult>;
  deliver(ticketId: string, input: string, context: ExecutorContext, delivery: Delivery): Promise<void>;
  stop(ticketId: string, context: ExecutorContext): Promise<void>;
}

// Raises timer Triggers through `receive`.
export interface WatchdogExtension extends SourceExtension {
  readonly kind: "watchdog";
}

export type PivotExtension = MessengerExtension | ExecutorExtension | WatchdogExtension;

export type PivotExtensionKind = PivotExtension["kind"];

const KINDS: ReadonlySet<string> = new Set<PivotExtensionKind>(["messenger", "executor", "watchdog"]);

export function definePivotExtension<const P extends PivotExtension>(extension: P): P {
  const candidate = extension as { kind?: unknown; name?: unknown } | null;
  if (typeof candidate !== "object" || candidate === null) {
    throw new TypeError("Pivot extension must be an object");
  }
  if (typeof candidate.kind !== "string" || !KINDS.has(candidate.kind)) {
    throw new TypeError(`Pivot extension kind must be one of ${[...KINDS].join(", ")}`);
  }
  if (typeof candidate.name !== "string" || candidate.name.trim() === "") {
    throw new TypeError("Pivot extension name must be a non-empty string");
  }
  if (candidate.kind === "executor") {
    const description = (candidate as { description?: unknown }).description;
    if (typeof description !== "string" || description.trim() === "") {
      throw new TypeError("Pivot executor description must be a non-empty string");
    }
  }
  return extension;
}

// An extension's Chord facet contributes entryId -> extension to the core's extension table (e6). The core serves the
// table, so the SDK fixes only the value shape and needs no Chord import.
export type PivotExtensionContribution = Readonly<Record<string, PivotExtension>>;

// Keyed by `entryId` when the caller gives one (compose.ts always does: the settings entry is the identity, not this
// extension's own `name`, so two entries of one package key by two different entry ids). Falls back to `extension.name`
// for a caller with no entry of its own (a test building the table directly).
export function contributePivotExtension(extension: PivotExtension, entryId: string): PivotExtensionContribution {
  definePivotExtension(extension);
  return { [entryId]: extension };
}
