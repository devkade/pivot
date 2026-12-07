// The follow stream's own frame for the answer being written, and its order with entries: the page replaces a
// provisional row with the committed one, so a clear must not overtake the entry that replaces it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConsoleCore, ConversationEntry, PartialAnswer } from "@pivot/core";
import { openStream } from "../src/server/stream.ts";

const PARTIAL: PartialAnswer = { gen: "task-1:0:1", since: 1_000, blocks: [{ index: 0, kind: "text", text: "half", closed: false }] };

const ENTRY: ConversationEntry = { id: "1", at: 1, kind: "trigger", text: "hi" };

function fakeCore(): { readonly core: ConsoleCore; readonly entries: (value: readonly ConversationEntry[]) => void; readonly partial: (value: PartialAnswer | undefined) => void } {
  let entries: ((value: readonly ConversationEntry[]) => void) | undefined;
  let partial: ((value: PartialAnswer | undefined) => void) | undefined;
  const core = {
    watchEntries: async (_input: unknown, entryListener: (value: readonly ConversationEntry[]) => void, partialListener: (value: PartialAnswer | undefined) => void) => {
      entries = entryListener;
      partial = partialListener;
      return { stop: async () => undefined, closed: new Promise<void>(() => undefined) };
    },
  };
  return {
    core: core as unknown as ConsoleCore,
    entries: (value) => entries?.(value),
    partial: (value) => partial?.(value),
  };
}

test("a partial answer is its own frame, and a clear follows the entries it clears behind", async () => {
  const fake = fakeCore();
  const opened = await openStream(fake.core, "main", undefined);
  const frames: string[] = [];
  opened.start({
    entries: (entries) => void frames.push(`entries:${entries.length}`),
    partial: (partial) => void frames.push(partial === undefined ? "partial:none" : `partial:${partial.gen}`),
    block: () => undefined,
    end: () => undefined,
  });
  fake.entries([ENTRY]);
  fake.partial(PARTIAL);
  fake.partial(undefined);
  assert.deepEqual(frames, ["entries:1", "partial:task-1:0:1", "partial:none"]);
  await opened.stop();
});

test("a partial that arrives while the stream is still opening is held in order until start", async () => {
  const fake = fakeCore();
  const opened = await openStream(fake.core, "main", undefined);
  fake.partial(PARTIAL);
  fake.entries([ENTRY]);
  const frames: string[] = [];
  opened.start({
    entries: (entries) => void frames.push(`entries:${entries.length}`),
    partial: (partial) => void frames.push(partial === undefined ? "partial:none" : `partial:${partial.gen}`),
    block: () => undefined,
    end: () => undefined,
  });
  assert.deepEqual(frames, ["partial:task-1:0:1", "entries:1"], "what happened first is sent first");
  await opened.stop();
});
