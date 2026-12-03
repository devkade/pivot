// The shapes the page reads from the host's API, as far as the page uses them. The host owns the real types; the page
// is a browser bundle and imports none of them, so a field the page does not read is not listed.

/** The views a person can open: Main, All, or one Ticket. */
export type View = { readonly kind: "main" } | { readonly kind: "all" } | { readonly kind: "ticket"; readonly id: string };

/** Whose conversation a row belongs to: Main's, or an Executor's (a Ticket's). */
export type Role = "main" | "executor";

export interface Usage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly totalTokens?: number;
  readonly cost: number;
}

/** One conversation entry as `/api/history` and `/api/follow` serve it. `tag` and `role` are the page's own (the All view). */
export interface Entry {
  readonly id: string;
  readonly at: number;
  readonly kind: string;
  readonly text?: string;
  readonly tool?: string;
  readonly args?: string;
  readonly callId?: string;
  readonly isError?: boolean;
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly usage?: Usage;
  readonly tag?: string;
  readonly role?: string;
}

export interface Question {
  readonly id?: string;
  readonly text?: string;
  readonly blocking?: boolean;
  readonly askedAt: number;
}

/** One Ticket as `/api/tickets` lists it. */
export interface Ticket {
  readonly ticketId: string;
  readonly title?: string;
  readonly status: string;
  readonly updatedAt: number;
  readonly questions?: readonly Question[];
}

/** A Ticket as `/api/tickets/<id>` reads it: the list's fields and the outcome, times and Assignments. */
export interface TicketDetail extends Ticket {
  readonly startedAt: number;
  readonly assignments: number;
  readonly outcome?: { readonly state?: string; readonly text?: string; readonly evidence?: string; readonly endedAt?: number };
}

/** The read of one Ticket on its own: the view, or the reason it failed. */
export type TicketRead = TicketDetail | { readonly error: string };

export interface Page<T> {
  readonly items: readonly T[];
  readonly next?: string;
  readonly counts?: Readonly<Record<string, number>>;
}

export interface ModelRef {
  readonly provider: string;
  readonly model: string;
}

export interface CatalogueItem extends ModelRef {
  readonly contextWindow: number;
  readonly thinkingLevels?: readonly string[];
  readonly cost: { readonly input: number; readonly output: number };
}

/** `GET /api/agents`: a conversation's model settings and the models Pi holds a credential for. */
export interface Agent {
  readonly settings?: { readonly model?: ModelRef; readonly thinkingLevel?: string };
  readonly catalogue: { readonly items: readonly CatalogueItem[] };
}

export interface HealthRow {
  readonly key: string;
  readonly status: string;
  readonly detail?: string;
  readonly updatedAt?: number;
}

export interface Access {
  readonly state: string;
  readonly url?: string;
  readonly identity?: { readonly instance?: string; readonly home?: string; readonly defaultHome?: boolean };
}

/** A caret kept while a composer is away: where it was, and whether it had focus. */
export interface Caret {
  readonly start: number;
  readonly end: number;
  readonly focused: boolean;
}

/** Where a conversation was scrolled to when its part went away. */
export type ScrollPosition = { readonly bottom: true } | { readonly anchor: string; readonly offset: number };

/** Which picker is open: a conversation's model or thinking-level list. */
export interface OpenPicker {
  readonly key: string;
  readonly which: "model" | "thinking";
}

export interface ConversationState {
  readonly entries: Map<string, Entry>;
  oldest: string | undefined;
  exhausted: boolean;
  loaded: boolean;
  error: string | undefined;
}

/** One compaction a person asked for, as `GET /api/compaction` reports it (the core's `CompactionRequestView`). */
export interface CompactionRequest {
  readonly requestId: string;
  readonly state: "running" | "compacted" | "nothing" | "failed" | "aborted";
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly tokensBefore: number;
  readonly tokensAfter?: number;
  readonly error?: string;
}

/** `GET /api/compaction`: a conversation's size, its running compactions and the newest requested one. */
export interface CompactionStatus {
  readonly tokens: number;
  readonly running: readonly { readonly trigger: string; readonly blocking: boolean; readonly attempt: number }[];
  readonly last?: CompactionRequest;
  readonly failure?: { readonly trigger: string; readonly error: string };
}

/**
 * The Compact control of one conversation: `asking` while the confirmation names the conversation and its size,
 * `running` while a requested compaction is followed, `done` once it ended (`said` is what the status line said).
 */
export interface CompactionUi {
  phase: "asking" | "running" | "done";
  status: CompactionStatus | undefined;
  error: string | undefined;
  said: string | undefined;
}
