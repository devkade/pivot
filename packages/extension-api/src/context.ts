import type { AssignmentProgress, ClaimStore, ExecutorConversation, ProgressOutcome } from "./executor.ts";
import type { Report } from "./report.ts";
import type { ThreadKey } from "./thread.ts";
import type { SourceInstance, Trigger } from "./trigger.ts";

export interface ExtensionCore {
  report(report: Report): Promise<void>;
}

export interface ExtensionContext {
  readonly core: ExtensionCore;
}

export interface ThreadCursor {
  readonly threadKey: ThreadKey;
  // Opaque to the core. The triggerId of the newest Trigger the core recorded in the Thread, or "" for a Thread the core
  // seeded and has recorded nothing in ("from the start of the Thread").
  readonly after: string;
}

// Where the core last recorded each Thread of a Source. The core moves a cursor in the same commit as the Trigger, so a
// cursor is never ahead of what the core took; the extension catches up from it after a restart or a reconnect.
export interface SourceCursors {
  // The Threads of this Source instance worth catching up on, newest activity first (bounded by the core).
  // Include retained baselines for explicitly watched Threads even outside the recent activity window.
  list(source: SourceInstance, watched?: readonly ThreadKey[]): Promise<readonly ThreadCursor[]>;
  // First-start baseline. Writes only when no cursor exists for the Thread; never moves a cursor backwards.
  seed(source: SourceInstance, threadKey: ThreadKey, after: string): Promise<void>;
}

/** A value an extension keeps under a key of its own: plain JSON, and the core writes it back unchanged. */
export type ExtensionStateValue = { readonly [key: string]: unknown };

/**
 * Durable state for one entry (C1): the store is keyed by the entry the core handed the context to, so an extension can
 * neither read nor write another entry's key. There is no scan: an extension that needs to find its records keeps the
 * list of its keys in one of them. The rules a write must meet are one model (`store.ts`), which the core and the test
 * double both use: a key of at most `STORE_KEY_MAX` characters, a plain JSON object as the value, and at most
 * `STORE_MAX_BYTES` for one entry's keys together. A value the entry cannot hold is refused, never cut. A stored document
 * written by a newer Pivot (a format above `STORE_FORMAT`) is refused too and left as it is, so an older release reads
 * nothing it cannot vouch for instead of overwriting newer state.
 */
export interface ExtensionStore {
  // What was committed under this key, or `undefined` when nothing ever was. A read never writes, so reading a key that
  // was never committed leaves nothing behind.
  read(key: string): Promise<ExtensionStateValue | undefined>;
  // Atomically replaces the value under this key: `update` is given the current value (a copy it may change) and returns
  // the next one. Two commits of one key are ordered and each sees the one before it. Rejects with a `StoreRefusal` whose
  // `reason` says what broke the store's rules (`store.ts`): a bad key, a value JSON cannot carry, an entry over
  // `STORE_MAX_BYTES`, or a stored document a newer Pivot wrote. A refusal stores nothing.
  commit(key: string, update: (current: ExtensionStateValue | undefined) => ExtensionStateValue): Promise<ExtensionStateValue>;
}

/** Why the core did not hand a Trigger to the Ticket a Source asked for. */
export type DeliveryRefusal =
  // The ticketId names no Ticket.
  | "unknown_ticket"
  // A person stopped that Ticket, and a stopped Ticket never resumes.
  | "stopped"
  // The Ticket waits on a person's answer, so an automatic follow-up would pile up behind the question.
  | "attention"
  // This entry already handed this Ticket's period its limit of Triggers.
  | "too_many"
  // Pivot is closing, reopening, or the store failed. The same Trigger may be handed over again later.
  | "unavailable";

/** What the core did with a Trigger a Source handed to a Ticket: its own Thread took it, a Ticket that had ended came back for it, or it was refused. */
export type SourceDelivery =
  | { readonly kind: "delivered" }
  | { readonly kind: "resumed" }
  | { readonly kind: "refused"; readonly why: DeliveryRefusal };

/** Live v1 facts only. Ignore unknown versions and kinds. IDs survive replay, no text or credentials cross entries. */
export type Activity = { readonly version: 1 } & (
  | { readonly kind: "question" | "blocked" | "ready" | "failed" | "faulted"; readonly seq?: number; readonly displayId?: string; readonly id: string; readonly ticketId: string }
  | { readonly kind: "scheduled"; readonly id: string; readonly ticketId?: string }
);

export interface SourceContext extends ExtensionContext {
  /** Returns a disposer. A source releases it on stop. */
  observe?(listener: (event: Activity) => void): () => void;
  /** Report a successful occurrence under this source's own identity. */
  scheduled?(triggerId: string, ticketId?: string): void;
  readonly cursors: SourceCursors;
  // What this entry remembers between restarts, stored by the core (C1).
  readonly store: ExtensionStore;
  // Hands a Trigger to one Ticket's Executor (C2): the core records and deduplicates it by (entry, triggerId), delivers it
  // in that Ticket's own Thread, resumes a Ticket that had ended, and refuses a stopped one (a person's Stop wins). The
  // Trigger's `source` must name this entry. A Source never names a Ticket's Thread nor subscribes one to it: this is one
  // message to work the Ticket already has, not a conversation the Ticket now answers. `attention` and `too_many` are
  // decided in the commit that records the Trigger, so those refusals store nothing; `stopped`, `unknown_ticket` and
  // `unavailable` can only be discovered when the hand-over runs, after that commit, and the Trigger then stays recorded.
  deliver(ticketId: string, trigger: Trigger): Promise<SourceDelivery>;
}

// Outcome/question Reports plus meaningful progress reports. Liveness is read from conversation activity.
export interface ExecutorCore extends ExtensionCore {
  progress(signal: AssignmentProgress): Promise<ProgressOutcome>;
}

// Passed to an Executor extension on every call. `conversation` exists when the extension declares `agentProfile`: the core then
// runs the Assignment in a conversation of its own Harness and this is the extension's only way to drive it.
export interface ExecutorContext extends ExtensionContext {
  readonly core: ExecutorCore;
  // 07's one work directory per Ticket: `<agentDir>/tickets/<ticketId>`, created before `start` for every Executor,
  // profile or not. The only directory an Executor may write in; `ticketPath` is the only way to name a file in it.
  readonly workDir: string;
  readonly ticketId: string;
  // 07's claim file: the only durable memory an external Executor gets.
  readonly claim: ClaimStore;
  // The language the person writes in, as a code such as `ko` (the core reads it off the message that opened the Ticket,
  // or the instance's `reportLanguage`). The Assignment beside this is Main's writing and may be in another language, so
  // an Executor writes what the person reads from it (a Report's text, its evidence, its questions, its progress notes)
  // in this one and keeps code, identifiers, commands, paths, quoted text and raw command output as they are. A
  // conversation Executor finds it as a `Report language:` line of that conversation's instructions, which the core
  // writes once and keeps across compactions and restarts, so no message has to carry it. Absent: not determined, and
  // the Executor's own prompt decides.
  readonly reportLanguage?: string;
  readonly conversation?: ExecutorConversation;
}
