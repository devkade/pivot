// One agent's answer while it is written, as a stream of blocks: a block opens, deltas grow it, and it closes when the
// next one starts or the answer ends. The core produces it from the built-in agent's live message; an external
// Executor's adapter maps its own event format onto the same events. Consumers that only cut text (a messenger) use
// the boundaries, and the console draws open blocks as they grow. Plain data, never a Durable type.
import type { ReportState } from "./report.ts";

/** What a block is. Unknown content parts are not blocks; a tool call that writes a Report is a `report`. */
export type BlockKind = "text" | "thinking" | "tool_call" | "tool_result" | "report";

/** What a consumer needs about a block that its text does not say. Never tool call arguments: those stay out of the page. */
export interface BlockMeta {
  /** The tool a `tool_call` or `tool_result` block names. */
  readonly tool?: string;
  /** The provider's call id, so a result pairs with its call. */
  readonly callId?: string;
  /** A `tool_result` that failed. */
  readonly isError?: boolean;
  /** A Report's state, when the block is a `report`. */
  readonly state?: ReportState;
}

/** A block starts. The same `id` may open again: a later open replaces whatever that block held. */
export interface BlockOpenEvent {
  readonly type: "block.open";
  /** The conversation the answer belongs to: `main`, or the Ticket's id. */
  readonly conversation: string;
  /** The generation attempt: one answer from one model request. */
  readonly gen: string;
  /** Names this block for its whole life; stable while it grows and closes. */
  readonly id: string;
  /** The source content part's index in the model message. Several text blocks may share it. */
  readonly index: number;
  readonly kind: BlockKind;
  /** The generation's start, milliseconds since the Unix epoch: what a provisional row stamps. */
  readonly at: number;
  readonly meta?: BlockMeta;
}

/** A block grew by `text` at its end. A `tool_call` sends its name, never its arguments. */
export interface BlockDeltaEvent {
  readonly type: "block.delta";
  readonly conversation: string;
  readonly gen: string;
  readonly id: string;
  readonly text: string;
}

/** A block is final: no more deltas. `text` carries the whole block only when the source sent no deltas (a finished item). */
export interface BlockCloseEvent {
  readonly type: "block.close";
  readonly conversation: string;
  readonly gen: string;
  readonly id: string;
  readonly text?: string;
  readonly meta?: BlockMeta;
}

/**
 * The generation's provisional blocks are gone. `entryIds` are the committed entries that replace them, in the console's
 * own ids; empty when the answer ended without one (aborted, failed).
 */
export interface GenerationEndEvent {
  readonly type: "generation.end";
  readonly conversation: string;
  readonly gen: string;
  readonly entryIds: readonly string[];
}

/** One step of the block stream, in the order a consumer applies it. */
export type BlockEvent = BlockOpenEvent | BlockDeltaEvent | BlockCloseEvent | GenerationEndEvent;
