// One agent generation's output as a stream of block events: a block opens, deltas grow it, and it closes when the
// next one starts or the answer ends. Every source normalises to `OutputSnapshot`; the differ here is the one
// implementation, so the built-in agent and an external Executor's adapter cannot drift in what they emit.
import type { BlockEvent, BlockKind, BlockMeta } from "@pivot/extension-api";
import type { LiveState } from "@earendil-works/pi-durable";
import { MarkdownBlocks } from "./markdown-blocks.ts";
import { generationOf } from "./partial-answer.ts";

/** One text, thinking, tool or Report part of an agent's answer at one moment. */
export interface OutputPart {
  readonly index: number;
  readonly kind: BlockKind;
  readonly text: string;
  /** False for the part the agent is still writing. */
  readonly closed: boolean;
  readonly meta?: BlockMeta;
}

/** One generation at one moment, the shape every adapter normalises its own events to. */
export interface OutputSnapshot {
  readonly gen: string;
  readonly at: number;
  readonly parts: readonly OutputPart[];
}

/** The built-in agent's live message as a snapshot, or `undefined` when it is not writing one. */
export function outputSnapshotOf(live: LiveState | undefined): OutputSnapshot | undefined {
  const generation = generationOf(live);
  if (generation === undefined) return undefined;
  const last = generation.message.content.length - 1;
  const parts = generation.message.content.flatMap((part, index): OutputPart[] => {
    const closed = index < last;
    if (part.type === "text") return part.text.length === 0 ? [] : [{ index, kind: "text", text: part.text, closed }];
    if (part.type === "thinking") {
      const text = part.redacted === true ? "(redacted)" : part.thinking;
      return text.trim().length === 0 ? [] : [{ index, kind: "thinking", text, closed }];
    }
    if (part.type !== "toolCall") return [];
    return [{ index, kind: part.name === "report" ? "report" : "tool_call", text: part.name, closed, meta: { tool: part.name, callId: part.id } }];
  });
  if (parts.length === 0) return undefined;
  return { gen: generation.gen, at: generation.since, parts };
}

interface DesiredBlock {
  readonly id: string;
  readonly index: number;
  readonly kind: BlockKind;
  readonly text: string;
  readonly closed: boolean;
  readonly meta?: BlockMeta;
}

/** One conversation's block stream: turns snapshots into open, delta and close events without repeating closed blocks. */
export class BlockStream {
  readonly #conversation: string;
  #gen: string | undefined;
  #current: readonly DesiredBlock[] = [];
  #splitters = new Map<number, MarkdownBlocks>();
  // Committed entries that will replace the open generation's provisional blocks, held until it ends.
  #pending: string[] = [];

  constructor(conversation: string) {
    this.#conversation = conversation;
  }

  /** The blocks still open when a watch starts: one open and its text each, with no closed block replayed. */
  initial(snapshot: OutputSnapshot | undefined): readonly BlockEvent[] {
    if (snapshot === undefined) return [];
    this.#gen = snapshot.gen;
    this.#current = this.#desired(snapshot);
    const events: BlockEvent[] = [];
    for (const block of this.#current) {
      if (block.closed) continue;
      events.push({ type: "block.open", conversation: this.#conversation, gen: snapshot.gen, id: block.id, index: block.index, kind: block.kind, at: snapshot.at, ...(block.meta === undefined ? {} : { meta: block.meta }) });
      if (block.text !== "") events.push({ type: "block.delta", conversation: this.#conversation, gen: snapshot.gen, id: block.id, text: block.text });
    }
    return events;
  }

  /** What changed since the last snapshot; `undefined` ends the generation and clears its provisional blocks. */
  update(snapshot: OutputSnapshot | undefined): readonly BlockEvent[] {
    if (snapshot === undefined) return this.#end();
    const events: BlockEvent[] = [];
    if (snapshot.gen !== this.#gen) {
      events.push(...this.#end());
      this.#gen = snapshot.gen;
    }
    const next = this.#desired(snapshot);
    events.push(...this.#diff(next, snapshot.at));
    this.#current = next;
    return events;
  }

  /** The committed entries that replace this generation when it ends; ignored when no generation is open. */
  commit(entryIds: readonly string[]): void {
    if (this.#gen === undefined) return;
    this.#pending.push(...entryIds);
  }

  // The blocks the snapshot says exist, all but the growing tail closed. A text part is split into its top-level
  // Markdown blocks, so a consumer never cuts a paragraph, table or fence in two once it has closed.
  #desired(snapshot: OutputSnapshot): DesiredBlock[] {
    const blocks: DesiredBlock[] = [];
    for (const part of snapshot.parts) {
      if (part.kind === "text") {
        let splitter = this.#splitters.get(part.index);
        if (splitter === undefined) {
          splitter = new MarkdownBlocks();
          this.#splitters.set(part.index, splitter);
        }
        splitter.update(part.text).forEach((block, sub) => {
          if (block.text.trim() === "") return;
          blocks.push({ id: `${snapshot.gen}#${part.index}.${sub}`, index: part.index, kind: "text", text: block.text, closed: block.closed || part.closed });
        });
        continue;
      }
      blocks.push({ id: `${snapshot.gen}#${part.index}`, index: part.index, kind: part.kind, text: part.text, closed: part.closed, ...(part.meta === undefined ? {} : { meta: part.meta }) });
    }
    return blocks;
  }

  // The events that take `#current` to `next`. Blocks are matched by id from the front: a matching block may grow, a
  // block whose text was replaced is closed and opened again, and everything after the match closes before the new tail
  // opens.
  #diff(next: readonly DesiredBlock[], at: number): BlockEvent[] {
    const gen = this.#gen;
    if (gen === undefined) return [];
    const events: BlockEvent[] = [];
    let matched = 0;
    while (matched < this.#current.length && matched < next.length && this.#current[matched]?.id === next[matched]?.id) {
      const before = this.#current[matched];
      const after = next[matched];
      if (before === undefined || after === undefined) break;
      if (after.text.startsWith(before.text)) {
        if (after.text.length > before.text.length) events.push({ type: "block.delta", conversation: this.#conversation, gen, id: after.id, text: after.text.slice(before.text.length) });
      } else {
        if (!before.closed) events.push({ type: "block.close", conversation: this.#conversation, gen, id: before.id });
        events.push({ type: "block.open", conversation: this.#conversation, gen, id: after.id, index: after.index, kind: after.kind, at, ...(after.meta === undefined ? {} : { meta: after.meta }) });
        if (after.text !== "") events.push({ type: "block.delta", conversation: this.#conversation, gen, id: after.id, text: after.text });
      }
      if (after.closed && !before.closed) events.push({ type: "block.close", conversation: this.#conversation, gen, id: after.id });
      matched += 1;
    }
    for (let index = matched; index < this.#current.length; index += 1) {
      const block = this.#current[index];
      if (block !== undefined && !block.closed) events.push({ type: "block.close", conversation: this.#conversation, gen, id: block.id });
    }
    for (let index = matched; index < next.length; index += 1) {
      const block = next[index];
      if (block === undefined) continue;
      events.push({ type: "block.open", conversation: this.#conversation, gen, id: block.id, index: block.index, kind: block.kind, at, ...(block.meta === undefined ? {} : { meta: block.meta }) });
      if (block.text !== "") events.push({ type: "block.delta", conversation: this.#conversation, gen, id: block.id, text: block.text });
      if (block.closed) events.push({ type: "block.close", conversation: this.#conversation, gen, id: block.id });
    }
    return events;
  }

  // Close what is open and say the generation is gone, with the entries that replace it.
  #end(): BlockEvent[] {
    const gen = this.#gen;
    if (gen === undefined) return [];
    const events: BlockEvent[] = [];
    for (const block of this.#current) {
      if (!block.closed) events.push({ type: "block.close", conversation: this.#conversation, gen, id: block.id });
    }
    events.push({ type: "generation.end", conversation: this.#conversation, gen, entryIds: this.#pending.splice(0) });
    this.#current = [];
    this.#gen = undefined;
    this.#splitters.clear();
    return events;
  }
}
