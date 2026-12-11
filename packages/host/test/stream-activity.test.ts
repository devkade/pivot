import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConsoleCore, ConversationActivity } from "@pivot/core";
import { openStream } from "../src/server/stream.ts";

test("activity snapshots buffer before start and carry tool transitions and run end without text", async () => {
  let publish!: (activity: ConversationActivity | undefined) => void;
  const core = {
    watchEntries: async (...args: Parameters<ConsoleCore["watchEntries"]>) => {
      publish = args[4]!;
      publish({ kind: "model", id: "run-1" });
      return { stop: async () => undefined, closed: new Promise<void>(() => undefined) };
    },
  } as unknown as ConsoleCore;
  const stream = await openStream(core, "main", undefined, "blocks");
  const seen: (ConversationActivity | undefined)[] = [];
  stream.start({ entries: () => assert.fail("no text expected"), partial: () => assert.fail("no partial expected"), block: () => assert.fail("no block expected"), activity: (value) => seen.push(value), end: () => undefined });
  publish({ kind: "tool", id: "tool-1", name: "bash" });
  publish(undefined);
  assert.deepEqual(seen, [{ kind: "model", id: "run-1" }, { kind: "tool", id: "tool-1", name: "bash" }, undefined]);
  await stream.stop();
});
