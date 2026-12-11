import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { readPagesAfter } from "../src/paging.ts";
import type { DiscordMessageEvent } from "../src/transport.ts";

function historyOf(size: number): DiscordMessageEvent[] {
  return Array.from({ length: size }, (_, index) => ({
    id: String(1000 + index * 3), channelId: "100", author: { id: "human" }, content: "message", timestamp: index,
    mentions: [],
  }));
}

test("763154c5: capped scans resume at the last accepted message without loss or duplicates", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 400 }), fc.integer({ min: 1, max: 220 }),
    async (size, cap) => {
      const history = historyOf(size);
      const accepted: DiscordMessageEvent[] = [];
      let after = "999";
      for (let offset = 0; ; offset += cap) {
        const result = await readPagesAfter(async (cursor, limit) => {
          assert.ok(limit >= 1 && limit <= 100);
          return history.filter((message) => Number(message.id) > Number(cursor)).slice(0, limit);
        }, after, cap, async (message) => {
          accepted.push(message);
          return true;
        });
        const expected = history.slice(offset, offset + cap);
        assert.deepEqual(accepted.slice(offset), expected);
        assert.deepEqual(result, { after: expected.at(-1)?.id ?? after, capped: expected.length === cap });
        if (!result.capped) break;
        after = result.after;
      }
      assert.deepEqual(accepted, history);
    }), { seed: 763154, examples: [[101, 101], [202, 101], [0, 1]] });
});

test("763154c5: a missing page or refusal leaves the cursor before the unaccepted messages", async () => {
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 0, max: 2 }), fc.integer({ min: 0, max: 99 }), fc.boolean(),
    async (fullPages, withinPage, missingPage) => {
      const history = historyOf(320);
      const stop = fullPages * 100 + (missingPage ? 0 : withinPage);
      const refused = history[stop]!;
      const visited: DiscordMessageEvent[] = [];
      const result = await readPagesAfter(async (after, limit) => {
        const offset = history.findIndex((message) => message.id === after) + 1;
        return missingPage && offset === stop ? undefined : history.slice(offset, offset + limit);
      }, "999", history.length, (message) => {
        visited.push(message);
        return message.id !== refused.id;
      });
      assert.deepEqual(visited, history.slice(0, stop + (missingPage ? 0 : 1)));
      assert.deepEqual(result, { after: history[stop - 1]?.id ?? "999", capped: false });
    }), { seed: 763155, examples: [[1, 0, true], [1, 1, false]] });
});
