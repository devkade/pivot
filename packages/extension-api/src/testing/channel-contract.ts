// The outbound half of what was messenger-contract.ts (issue 04): send, openThread, homeThread, attachable, health.
// The inbound half is trigger-contract.ts; both share surface-driver.ts.
import assert from "node:assert/strict";
import type { ChannelSendResult } from "../channel-api.ts";
import { createMemoryCursors, registerContract, type ContractCase } from "./contract.ts";
import { textLength } from "../text.ts";
import { inSession, startExtension, type MakeSurfaceAdapter } from "./surface-driver.ts";

export type { MakeSurfaceAdapter as MakeChannelAdapter, SurfaceContractAdapter as ChannelContractAdapter, SurfaceDriver as ChannelDriver } from "./surface-driver.ts";

function sent(result: ChannelSendResult): void {
  assert.equal(typeof result === "string" ? result : result.status, "sent");
}

export function channelContractCases(makeAdapter: MakeSurfaceAdapter): readonly ContractCase[] {
  return [
    {
      name: "homeThread is the watched channel's Thread, the same on every call",
      async run() {
        const { extension, driver } = await makeAdapter();
        assert.equal(extension.homeThread(), driver.channelThread());
        assert.equal(extension.homeThread(), extension.homeThread());
      },
    },
    {
      name: "send posts once and a repeated messageId does not post again",
      run: () =>
        inSession(makeAdapter, async ({ adapter }) => {
          const thread = adapter.driver.channelThread();
          const first = await adapter.extension.send(thread, "hello", "m-1");
          sent(first);
          assert.deepEqual(await adapter.extension.send(thread, "hello", "m-1"), first);
          assert.deepEqual((await adapter.driver.posts(thread)).map((p) => p.text), ["hello"]);
          sent(await adapter.extension.send(thread, "again", "m-2"));
          assert.deepEqual((await adapter.driver.posts(thread)).map((p) => p.text), ["hello", "again"]);
        }),
    },
    {
      name: "a text over the declared limit is split into pieces within it, and a partial post is a failure",
      run: () =>
        inSession(makeAdapter, async ({ adapter }) => {
          const { driver, extension } = adapter;
          const { max, unit } = extension.textLimit;
          assert.ok(Number.isInteger(max) && max > 0, `declared text limit ${max} is not a positive count`);
          const thread = driver.channelThread();
          // Three times the limit on one unbroken line: every piece has to come from a hard cut, and nothing is dropped.
          const text = "x".repeat(max * 3);
          sent(await extension.send(thread, text, "over-long"));
          const pieces = (await driver.posts(thread)).map((post) => post.text);
          assert.ok(pieces.length >= 3, `${pieces.length} pieces for three times the limit`);
          // One piece more than the arithmetic minimum is allowed: a Channel may cut under its declared limit to keep a
          // safety margin (the Discord messenger keeps 100 code points). A Channel that posts a line per message, or
          // ignores its limit, still fails here.
          assert.ok(pieces.length <= Math.ceil(textLength(text, unit) / max) + 1, `${pieces.length} pieces is more than the text needs`);
          for (const piece of pieces) assert.ok(textLength(piece, unit) <= max, `a piece of ${textLength(piece, unit)} ${unit} is over ${max}`);
          assert.equal(pieces.join(""), text, "the pieces carry the text in order, nothing dropped");

          // The same messageId again posts none of them twice.
          sent(await extension.send(thread, text, "over-long"));
          assert.equal((await driver.posts(thread)).length, pieces.length, "a repeated messageId posted nothing");

          // The first piece lands and the second fails: `send` answers a throw, never "sent", because the text is not
          // in the Thread. The Receipt retries; a Channel that answered "sent" would lose the rest of the answer.
          driver.failPost(2);
          await assert.rejects(extension.send(thread, text, "partial"));
          // Read as numbers: `posts` hands back the platform's own list, which grows with the next send.
          const afterPartial = (await driver.posts(thread)).length;
          assert.ok(afterPartial > pieces.length, "the first piece landed before the failure");
          assert.ok(afterPartial < pieces.length * 2, "and the rest did not");

          // The failure left nothing behind: the next attempt with a new messageId posts the whole text again.
          sent(await extension.send(thread, text, "after-failure"));
          assert.equal((await driver.posts(thread)).length, afterPartial + pieces.length);
        }),
    },
    {
      name: "send to a Thread that no longer exists answers gone",
      run: () =>
        inSession(makeAdapter, async ({ adapter, triggers }) => {
          let thread = adapter.driver.channelThread();
          if (adapter.extension.openThread) {
            await adapter.driver.personPosts({ text: "start", addressed: true });
            thread = await adapter.extension.openThread(triggers[0]!, "Doomed");
          }
          await adapter.driver.deleteThread(thread);
          assert.equal(await adapter.extension.send(thread, "anyone?", "gone-1"), "gone");
        }),
    },
    {
      name: "openThread returns a usable Thread and the same key when asked again for one Trigger",
      run: () =>
        inSession(makeAdapter, async ({ adapter, triggers }) => {
          const open = adapter.extension.openThread?.bind(adapter.extension);
          if (!open) return { skip: "adapter has no openThread" };
          await adapter.driver.personPosts({ text: "start", addressed: true });
          const start = triggers[0]!;
          const key = await open(start, "Ticket");
          assert.notEqual(key, start.threadKeys[0]);
          assert.equal(await open(start, "Ticket"), key);
          sent(await adapter.extension.send(key, "got it", "ack-1"));
          assert.deepEqual((await adapter.driver.posts(key)).map((p) => p.text), ["got it"]);
        }),
    },
    {
      name: "send with earlierAttemptAt does not post again when the earlier attempt landed",
      run: () =>
        inSession(makeAdapter, async ({ adapter, handle }) => {
          const restart = adapter.driver.restart;
          if (!restart) return { skip: "adapter has no restart" };
          const thread = adapter.driver.channelThread();
          const earlierAttemptAt = Date.now();
          sent(await adapter.extension.send(thread, "landed once", "other-receipt"));
          const first = await adapter.extension.send(thread, "landed once", "in-doubt-1");
          sent(first);
          await handle?.stop();
          const extension = await restart();
          const cursors = createMemoryCursors();
          const next = await startExtension(extension, async () => {}, cursors);
          try {
            const retried = await extension.send(thread, "landed once", "in-doubt-1", { earlierAttemptAt });
            sent(retried);
            if (typeof first === "object" && typeof retried === "object") assert.deepEqual(retried.post, first.post);
            assert.deepEqual((await adapter.driver.posts(thread)).map((p) => p.text), ["landed once", "landed once"]);
          } finally {
            await next?.stop();
          }
        }),
    },
    {
      name: "send with earlierAttemptAt posts once when the earlier attempt did not land",
      run: () =>
        inSession(makeAdapter, async ({ adapter }) => {
          const thread = adapter.driver.channelThread();
          const attempt = { earlierAttemptAt: Date.now() };
          const first = await adapter.extension.send(thread, "never landed", "in-doubt-2", attempt);
          sent(first);
          assert.deepEqual(await adapter.extension.send(thread, "never landed", "in-doubt-2", attempt), first);
          assert.deepEqual((await adapter.driver.posts(thread)).map((p) => p.text), ["never landed"]);
        }),
    },
    {
      name: "reports its connection on the Health board",
      run: () =>
        inSession(makeAdapter, async ({ adapter }) => {
          if (!adapter.extension.health) return { skip: "no health" };
          const healthy = adapter.extension.health();
          assert.ok(healthy.length > 0);
          const keys = healthy.map((e) => e.key);
          assert.equal(new Set(keys).size, keys.length);
          for (const entry of healthy) {
            assert.ok(entry.key.length > 0);
            assert.ok(["ok", "degraded", "down"].includes(entry.status));
            assert.ok(Number.isFinite(entry.updatedAt));
          }
          assert.ok(healthy.every((e) => e.status === "ok"));
          await adapter.driver.setConnection(false);
          assert.ok(adapter.extension.health().some((e) => e.status !== "ok"));
          await adapter.driver.setConnection(true);
          assert.ok(adapter.extension.health().every((e) => e.status === "ok"));
        }),
    },
    {
      name: "attachable is false for the watched channel stream and true for a Ticket thread",
      async run() {
        const adapter = await makeAdapter();
        try {
          const { extension, driver } = adapter;
          if (!extension.attachable || !driver.attachableExamples) return { skip: "no attachable" };
          const { stream, conversation } = await driver.attachableExamples();
          assert.equal(extension.attachable(stream), false);
          assert.equal(extension.attachable(conversation), true);
        } finally {
          await adapter.dispose?.();
        }
      },
    },
  ];
}

export function runChannelContract(makeAdapter: MakeSurfaceAdapter, name = "channel contract"): void {
  registerContract(name, channelContractCases(makeAdapter));
}
