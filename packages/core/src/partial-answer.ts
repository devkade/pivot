// The answer a conversation is writing now, as the follow stream carries it: the parts of `pi.live.generation.message`
// by content index, before they become entries. It is a plain value, so the host and the page never see a Durable type.

import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { LiveState } from "@earendil-works/pi-durable";
import type { PartialAnswer, PartialBlock, PartialKind } from "./api.ts";

type Part = AssistantMessage["content"][number];

function blockOf(part: Part, index: number, last: number): PartialBlock | undefined {
  const closed = index < last;
  const kind: PartialKind | undefined = part.type === "text" ? "text" : part.type === "thinking" ? "thinking" : part.type === "toolCall" ? "tool_call" : undefined;
  if (kind === undefined) return undefined;
  // The text of a text or thinking part; a tool call contributes its name, never its arguments.
  const text = part.type === "text" ? part.text : part.type === "thinking" ? part.thinking : part.type === "toolCall" ? part.name : "";
  if (kind === "text" && text.length === 0) return undefined;
  return { index, kind, text, closed };
}

/** The generation a live document is writing: its attempt, when it started, and the message so far. */
export interface LiveGeneration {
  readonly gen: string;
  readonly since: number;
  readonly message: AssistantMessage;
}

/** The generation the conversation is writing, or `undefined` when it is not writing one. A retry has no message. */
export function generationOf(live: LiveState | undefined): LiveGeneration | undefined {
  const run = live?.run;
  const generation = live?.generation;
  const message = generation?.message;
  if (run === undefined || generation === undefined || message === undefined) return undefined;
  return { gen: `${run.taskId}:${run.turns}:${generation.attempt}`, since: message.timestamp, message };
}

/** The current partial answer, or `undefined` when the conversation is not writing one. A retry has no message: no text. */
export function partialAnswerOf(live: LiveState | undefined): PartialAnswer | undefined {
  const generation = generationOf(live);
  if (generation === undefined) return undefined;
  const last = generation.message.content.length - 1;
  const blocks = generation.message.content.flatMap((part, index) => {
    const block = blockOf(part, index, last);
    return block === undefined ? [] : [block];
  });
  if (blocks.length === 0) return undefined;
  return { gen: generation.gen, since: generation.since, blocks };
}

/** Whether two values say the same thing; a watch skips a commit that changed only something the answer does not show. */
export function samePartialAnswer(before: PartialAnswer | undefined, after: PartialAnswer | undefined): boolean {
  if (before === after) return true;
  if (before === undefined || after === undefined) return false;
  if (before.gen !== after.gen || before.since !== after.since || before.blocks.length !== after.blocks.length) return false;
  return before.blocks.every((block, index) => {
    const next = after.blocks[index];
    return next !== undefined && block.index === next.index && block.kind === next.kind && block.closed === next.closed && block.text === next.text;
  });
}
