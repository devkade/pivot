// The public types that name a conversation, and those of manual compaction: a person asks for one conversation to be
// compacted now, watches it, and can stop it. Types only, like api.ts, which re-exports them and declares the entry
// points on `Core`.

/** The conversation of the Main Session, or the Executor conversation of a Ticket (resolved from the Ticket's task; ended Tickets included). The id is a `TicketId`. @slice S9 */
export type ConversationRef = "main" | { readonly ticketId: string };

/**
 * Where one requested compaction stands. `running`: the summary is being made or waits to be placed (Main places it
 * at its next turn boundary when busy). `compacted`: a summary replaced the older context. `nothing`: there was too
 * little to compact. `failed`: the summary could not be made (`error`). `aborted`: a person stopped it.
 */
export type CompactionRequestState = "running" | "compacted" | "nothing" | "failed" | "aborted";

/** What started a compaction: `manual` is `compact` (a person); `threshold` and `overflow` are Durable's own. */
export type CompactionTrigger = "manual" | "threshold" | "overflow";

/** @slice S11 */
export interface CompactInput {
  /** The conversation to compact. Default `"main"`. */
  readonly conversation?: ConversationRef;
  /**
   * What the person wants kept. An Executor conversation's summarizer gets it as its focus; Main's summary is built
   * without a model, so it is appended to Main's snapshot as a `kept on request:` line. At most
   * `COMPACT_INSTRUCTIONS_MAX` characters (2000).
   */
  readonly instructions?: string;
  /** Names this request: a repeat returns the recorded request and starts nothing. At most 200 characters. */
  readonly requestId: string;
}

/** One requested compaction, as recorded. @slice S11 */
export interface CompactionRequestView {
  readonly requestId: string;
  readonly conversation: ConversationRef;
  readonly state: CompactionRequestState;
  /** Milliseconds since the Unix epoch. */
  readonly startedAt: number;
  /** Set once the state is not `running`. */
  readonly endedAt?: number;
  /** Estimated tokens of the conversation's model context when the request was made. */
  readonly tokensBefore: number;
  /** The same estimate once the request ended. */
  readonly tokensAfter?: number;
  readonly instructions?: string;
  readonly error?: string;
}

/** A compaction running in a conversation now, whoever started it. @slice S11 */
export interface RunningCompaction {
  readonly trigger: CompactionTrigger;
  /** A model request waits for it: only stopping that run stops it. */
  readonly blocking: boolean;
  readonly attempt: number;
  /** Set while the summarizer waits to retry after a failed attempt. */
  readonly retry?: { readonly at: number; readonly error: string };
}

/** @slice S11 */
export type CompactResult =
  /** `started`: this call admitted the compaction. `repeat`: the requestId was seen before; nothing was started. */
  | { readonly result: "started" | "repeat"; readonly compaction: CompactionRequestView }
  /** A compaction already runs in this conversation; nothing was recorded. */
  | { readonly result: "busy"; readonly running: readonly RunningCompaction[] }
  /** The conversation has no model to compact with: a Ticket whose Executor conversation was sealed when it ended. */
  | { readonly result: "no_model" };

/** @slice S11 */
export interface AbortCompactionResult {
  /** Compactions this call stopped; it returned after each had settled. */
  readonly aborted: number;
  /** Compactions a model request waits for, left running: stopping that run (Main's Stop, or the Ticket's) ends them. */
  readonly blocking: number;
  /** The newest requested compaction of the conversation, as it stands after the abort. */
  readonly last?: CompactionRequestView;
}

/** What a person needs to decide on a compaction: how big the conversation is, and what is running. @slice S11 */
export interface CompactionStatus {
  readonly conversation: ConversationRef;
  /** Estimated tokens of the model context now: the newest response's reported context plus estimates of what followed. */
  readonly tokens: number;
  readonly running: readonly RunningCompaction[];
  /** The newest compaction a person requested in this conversation. */
  readonly last?: CompactionRequestView;
  /** The newest failed compaction since one last produced a summary (what `core/main-compaction` reads for Main). */
  readonly failure?: { readonly trigger: CompactionTrigger; readonly error: string };
}

/** @slice S11 */
export interface ClearInput {
  /** Names this request: a repeat returns the first submission's answer and writes nothing. At most 200 characters. */
  readonly requestId: string;
}

/**
 * What `/clear` did. `cleared`: Main's context starts over now. `queued`: Main is mid-run, so the reset is placed at that
 * run's next boundary, where a message waiting behind it lands in the new context. In both cases nothing was aborted
 * mid-request and nothing durable was dropped; in the queued case the answer that run was writing is left unfinished. @slice S11
 */
export interface ClearResult {
  readonly result: "cleared" | "queued";
  /** Milliseconds since the Unix epoch, when the reset was admitted. */
  readonly at: number;
}
