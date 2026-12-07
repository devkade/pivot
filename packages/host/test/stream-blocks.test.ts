// The follow stream's two answer frames: a page that asks for blocks gets the event stream, and every other client keeps
// the snapshot frames it has always had.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BlockEvent } from "@pivot/extension-api";
import type { ConsoleCore, ConversationEntry, PartialAnswer } from "@pivot/core";
import { openStream } from "../src/server/stream.ts";

const ENTRY: ConversationEntry = { id: "1", at: 1, kind: "trigger", text: "hi" };
const PARTIAL: PartialAnswer = { gen: "g", since: 1_000, blocks: [{ index: 0, kind: "text", text: "half", closed: false }] };
const OPEN: BlockEvent = { type: "block.open", conversation: "main", gen: "g", id: "g#0.0", index: 0, kind: "text", at: 1_000 };
const DELTA: BlockEvent = { type: "block.delta", conversation: "main", gen: "g", id: "g#0.0", text: "half" };
const CLOSE: BlockEvent = { type: "block.close", conversation: "main", gen: "g", id: "g#0.0" };
const END: BlockEvent = { type: "generation.end", conversation: "main", gen: "g", entryIds: ["2.0"] };

interface Fake {
  readonly core: ConsoleCore;
  readonly entries: (value: readonly ConversationEntry[]) => void;
  readonly partial: ((value: PartialAnswer | undefined) => void) | undefined;
  readonly blocks: ((events: readonly BlockEvent[]) => void) | undefined;
}

function fakeCore(): Fake {
  let entries: ((value: readonly ConversationEntry[]) => void) | undefined;
  let partial: ((value: PartialAnswer | undefined) => void) | undefined;
  let blocks: ((events: readonly BlockEvent[]) => void) | undefined;
  const core = {
    watchEntries: async (_input: unknown, entryListener: (value: readonly ConversationEntry[]) => void, partialListener?: (value: PartialAnswer | undefined) => void, blockListener?: (events: readonly BlockEvent[]) => void) => {
      entries = entryListener;
      partial = partialListener;
      blocks = blockListener;
      return { stop: async () => undefined, closed: new Promise<void>(() => undefined) };
    },
  };
  return {
    core: core as unknown as ConsoleCore,
    entries: (value) => entries?.(value),
    get partial() {
      return partial;
    },
    get blocks() {
      return blocks;
    },
  };
}

function sink(frames: string[]) {
  return {
    entries: (entries: readonly ConversationEntry[]) => void frames.push(`entries:${entries.length}`),
    partial: (partial: PartialAnswer | undefined) => void frames.push(partial === undefined ? "partial:none" : `partial:${partial.gen}`),
    block: (event: BlockEvent) => void frames.push(event.type === "generation.end" ? `generation.end:${event.entryIds.join(",")}` : `${event.type}:${event.id}`),
    end: () => undefined,
  };
}

test("a block stream carries the events in order and never a partial snapshot", async () => {
  const fake = fakeCore();
  const opened = await openStream(fake.core, "main", undefined, "blocks");
  const frames: string[] = [];
  opened.start(sink(frames));
  assert.equal(fake.partial, undefined, "the watch was not asked for partial snapshots");
  fake.blocks?.([OPEN, DELTA, CLOSE, END]);
  fake.entries([ENTRY]);
  assert.deepEqual(frames, ["block.open:g#0.0", "block.delta:g#0.0", "block.close:g#0.0", "generation.end:2.0", "entries:1"]);
  await opened.stop();
});

test("block events that arrive while the stream is opening are held in order until start", async () => {
  const fake = fakeCore();
  const opened = await openStream(fake.core, "main", undefined, "blocks");
  fake.blocks?.([OPEN, DELTA]);
  fake.entries([ENTRY]);
  const frames: string[] = [];
  opened.start(sink(frames));
  assert.deepEqual(frames, ["block.open:g#0.0", "block.delta:g#0.0", "entries:1"], "what happened first is sent first");
  await opened.stop();
});

test("without a block listener the follow stream keeps sending partial snapshots", async () => {
  const fake = fakeCore();
  const opened = await openStream(fake.core, "main", undefined);
  const frames: string[] = [];
  opened.start(sink(frames));
  assert.equal(fake.blocks, undefined, "the watch was not asked for blocks");
  fake.partial?.(PARTIAL);
  fake.partial?.(undefined);
  assert.deepEqual(frames, ["partial:g", "partial:none"]);
  await opened.stop();
});
