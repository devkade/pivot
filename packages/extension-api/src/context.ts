import type { AssignmentProgress, ClaimStore, ExecutorConversation, ProgressOutcome } from "./executor.ts";
import type { Report } from "./report.ts";
import type { ThreadKey } from "./thread.ts";
import type { SourceInstance } from "./trigger.ts";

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
  list(source: SourceInstance): Promise<readonly ThreadCursor[]>;
  // First-start baseline. Writes only when no cursor exists for the Thread; never moves a cursor backwards.
  seed(source: SourceInstance, threadKey: ThreadKey, after: string): Promise<void>;
}

/**
 * A value an extension keeps under a key of its own. The core treats it as opaque JSON: it writes it back unchanged and
 * refuses anything JSON cannot carry, so an extension never has to reach for a file of its own to remember something
 * across a restart of the host.
 */
export type ExtensionStateValue = { readonly [key: string]: unknown };

/**
 * Durable state for one entry (C1): the store is keyed by the entry the core handed the context to, so an extension can
 * neither read nor write another entry's key. There is no scan: an extension that needs to find its records keeps the
 * list of its keys in one of them.
 */
export interface ExtensionStore {
  // What was committed under this key, or `undefined` when nothing ever was. A read never writes, so reading a key that
  // was never committed leaves nothing behind.
  read(key: string): Promise<ExtensionStateValue | undefined>;
  // Atomically replaces the value under this key: `update` is given the current value (a copy it may change) and returns
  // the next one. Two commits of one key are ordered and each sees the one before it. Rejects with a CoreError
  // `invalid_input` when the result is not a JSON object or is larger than a key may hold.
  commit(key: string, update: (current: ExtensionStateValue | undefined) => ExtensionStateValue): Promise<ExtensionStateValue>;
}

export interface SourceContext extends ExtensionContext {
  readonly cursors: SourceCursors;
  // What this entry remembers between restarts, stored by the core (C1).
  readonly store: ExtensionStore;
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
  // in this one and keeps code, identifiers, commands, paths, quoted text and raw command output as they are. Absent: not
  // determined, and the Executor's own prompt decides.
  readonly reportLanguage?: string;
  readonly conversation?: ExecutorConversation;
}
