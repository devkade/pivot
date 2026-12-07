// Maps the three observed agent streams onto the block stream's snapshots, so one differ produces their blocks. The
// recorded shapes are the ones in issue #300 (observed 2026-12-03); these are the fields the mapping reads, not a full
// model of each agent. A caller validates its stream at its own boundary (a subprocess's JSON lines).
import type { BlockKind, BlockMeta } from "@pivot/extension-api";
import type { OutputPart, OutputSnapshot } from "./block-stream.ts";

/** What names an adapter's events: the conversation, the generation attempt, and when it started. */
export interface AdapterContext {
  readonly conversation: string;
  readonly gen: string;
  readonly at: number;
}

/** The part of pi's `--mode json` stream the mapping reads (`message_update.assistantMessageEvent`). */
export interface PiAssistantEvent {
  readonly type: string;
  readonly contentIndex?: number;
  readonly delta?: string;
  readonly content?: string;
  readonly toolName?: string;
  readonly id?: string;
  readonly redacted?: boolean;
  readonly toolCall?: { readonly name?: string; readonly id?: string };
}

/** One line of pi's `--mode json` output. Other lines (`tool_execution_*`, `turn_*`) carry nothing the blocks show. */
export interface PiEvent {
  readonly type: string;
  readonly assistantMessageEvent?: PiAssistantEvent;
}

/** One `content_block_*` event inside Claude Code's `stream_event`, or a whole message beside it. */
export interface ClaudeStreamEvent {
  readonly type: string;
  readonly index?: number;
  readonly content_block?: { readonly type?: string; readonly id?: string; readonly name?: string };
  readonly delta?: { readonly type?: string; readonly text?: string; readonly thinking?: string };
}

/** One line of Claude Code's `-p --output-format stream-json --include-partial-messages` output. */
export interface ClaudeEvent {
  readonly type: string;
  readonly event?: ClaudeStreamEvent;
  readonly message?: {
    readonly content?: readonly {
      readonly type?: string;
      readonly text?: string;
      readonly thinking?: string;
      readonly id?: string;
      readonly name?: string;
      readonly tool_use_id?: string;
      readonly content?: unknown;
      readonly is_error?: boolean;
    }[];
  };
}

/** One line of Codex's `exec --json` output. */
export interface CodexEvent {
  readonly type: string;
  readonly item?: { readonly type?: string; readonly text?: string };
}

interface PartState {
  kind: BlockKind;
  text: string;
  closed: boolean;
  meta?: BlockMeta;
}

function snapshotOf(context: AdapterContext, parts: ReadonlyMap<number, PartState>): OutputSnapshot | undefined {
  const ordered = [...parts.entries()].sort(([left], [right]) => left - right).flatMap(([index, part]): OutputPart[] => [{ index, kind: part.kind, text: part.text, closed: part.closed, ...(part.meta === undefined ? {} : { meta: part.meta }) }]);
  return ordered.length === 0 ? undefined : { gen: context.gen, at: context.at, parts: ordered };
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part: unknown): string[] => {
      if (typeof part !== "object" || part === null || !("type" in part) || part.type !== "text" || !("text" in part)) return [];
      const text = part.text;
      return typeof text === "string" ? [text] : [];
    })
    .join("");
}

/** pi's message events, accumulated into one snapshot per update of the answer. */
export function piSnapshots(events: readonly PiEvent[], context: AdapterContext): readonly (OutputSnapshot | undefined)[] {
  const parts = new Map<number, PartState>();
  const snapshots: (OutputSnapshot | undefined)[] = [];
  for (const event of events) {
    if (event.type !== "message_update" || event.assistantMessageEvent === undefined) continue;
    const update = event.assistantMessageEvent;
    const index = update.contentIndex;
    if (index === undefined) continue;
    const part = parts.get(index);
    switch (update.type) {
      case "text_start":
        parts.set(index, { kind: "text", text: "", closed: false });
        break;
      case "text_delta":
        parts.set(index, { kind: "text", text: (part?.text ?? "") + (update.delta ?? ""), closed: false });
        break;
      case "text_end":
        parts.set(index, { kind: "text", text: update.content ?? part?.text ?? "", closed: true });
        break;
      case "thinking_start":
        parts.set(index, { kind: "thinking", text: "", closed: false });
        break;
      case "thinking_delta":
        parts.set(index, { kind: "thinking", text: (part?.text ?? "") + (update.delta ?? ""), closed: false });
        break;
      case "thinking_end":
        parts.set(index, { kind: "thinking", text: update.redacted === true ? "(redacted)" : (update.content ?? part?.text ?? ""), closed: true });
        break;
      case "toolcall_start":
        parts.set(index, toolPart(update.toolName ?? "", update.id, false));
        break;
      case "toolcall_end": {
        const toolCall = update.toolCall;
        parts.set(index, toolPart(toolCall?.name ?? part?.text ?? "", toolCall?.id ?? update.id, true));
        break;
      }
      // toolcall_delta is the arguments: the page never sees them.
      default:
        continue;
    }
    const snapshot = snapshotOf(context, parts);
    if (snapshot !== undefined) snapshots.push(snapshot);
  }
  return snapshots;
}

function toolPart(name: string, callId: string | undefined, closed: boolean): PartState {
  const meta: BlockMeta = { tool: name, ...(callId === undefined ? {} : { callId }) };
  return { kind: name === "report" ? "report" : "tool_call", text: name, closed, meta };
}

/** Claude Code's partial content blocks, accumulated into one snapshot per update of the answer. */
export function claudeCodeSnapshots(events: readonly ClaudeEvent[], context: AdapterContext): readonly (OutputSnapshot | undefined)[] {
  const parts = new Map<number, PartState>();
  const snapshots: (OutputSnapshot | undefined)[] = [];
  let sawStream = false;
  // Tool results arrive in `user` messages, after the assistant content they answer; they get indexes above its own.
  let nextResultIndex = 1;
  const push = (): void => {
    const snapshot = snapshotOf(context, parts);
    if (snapshot !== undefined) snapshots.push(snapshot);
  };
  const stream = (event: ClaudeStreamEvent): void => {
    const index = event.index;
    if (index === undefined) return;
    sawStream = true;
    if (index >= nextResultIndex) nextResultIndex = index + 1;
    const part = parts.get(index);
    if (event.type === "content_block_start") {
      const block = event.content_block;
      if (block?.type === "tool_use") parts.set(index, toolPart(block.name ?? "", block.id, false));
      else parts.set(index, { kind: block?.type === "thinking" ? "thinking" : "text", text: "", closed: false });
    } else if (event.type === "content_block_delta") {
      const delta = event.delta;
      if (delta?.type === "text_delta") parts.set(index, { kind: "text", text: (part?.text ?? "") + (delta.text ?? ""), closed: false });
      else if (delta?.type === "thinking_delta") parts.set(index, { kind: "thinking", text: (part?.text ?? "") + (delta.thinking ?? ""), closed: false });
      // input_json_delta is the arguments: the page never sees them. signature_delta is no text either.
    } else if (event.type === "content_block_stop") {
      if (part !== undefined) parts.set(index, { ...part, closed: true });
    }
    push();
  };
  for (const event of events) {
    if (event.type === "stream_event" && event.event !== undefined) stream(event.event);
    else if (event.type === "assistant" && !sawStream) {
      // Without partial messages the whole assistant message arrives at once; with them it repeats what the stream said.
      const content = event.message?.content ?? [];
      for (const [index, block] of content.entries()) {
        if (block.type === "tool_use") parts.set(index, toolPart(block.name ?? "", block.id, true));
        else if (block.type === "text") parts.set(index, { kind: "text", text: block.text ?? "", closed: true });
        else if (block.type === "thinking") parts.set(index, { kind: "thinking", text: block.thinking ?? "", closed: true });
      }
      // A tool result after the message takes an index past its content, never one of the message's own.
      if (content.length > nextResultIndex) nextResultIndex = content.length;
      push();
    } else if (event.type === "user") {
      for (const block of event.message?.content ?? []) {
        if (block.type !== "tool_result") continue;
        const index = nextResultIndex;
        nextResultIndex += 1;
        const meta: BlockMeta = { ...(block.tool_use_id === undefined ? {} : { callId: block.tool_use_id }), ...(block.is_error === true ? { isError: true } : {}) };
        parts.set(index, { kind: "tool_result", text: resultText(block.content), closed: true, meta });
      }
      push();
    }
  }
  return snapshots;
}

/** Codex's finished items: each `agent_message` is one text part that closes without deltas. */
export function codexSnapshots(events: readonly CodexEvent[], context: AdapterContext): readonly (OutputSnapshot | undefined)[] {
  const snapshots: (OutputSnapshot | undefined)[] = [];
  let index = 0;
  for (const event of events) {
    if (event.type === "item.completed" && event.item?.type === "agent_message" && typeof event.item.text === "string") {
      snapshots.push({ gen: context.gen, at: context.at, parts: [{ index, kind: "text", text: event.item.text, closed: true }] });
      index += 1;
    } else if (event.type === "turn.completed") snapshots.push(undefined);
  }
  return snapshots;
}
