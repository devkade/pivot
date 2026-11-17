// The outbound half of what was messenger-contract.ts (issue 04): send, openThread, homeThread, attachable, health.
// The inbound half is trigger-contract.ts; both share surface-driver.ts.
import assert from "node:assert/strict";
import { createMemoryCursors, registerContract, type ContractCase } from "./contract.ts";
import { inSession, startExtension, type MakeSurfaceAdapter } from "./surface-driver.ts";

export type { MakeSurfaceAdapter as MakeChannelAdapter, SurfaceContractAdapter as ChannelContractAdapter, SurfaceDriver as ChannelDriver } from "./surface-driver.ts";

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
          assert.equal(await adapter.extension.send(thread, "hello", "m-1"), "sent");
          assert.equal(await adapter.extension.send(thread, "hello", "m-1"), "sent");
          assert.deepEqual((await adapter.driver.posts(thread)).map((p) => p.text), ["hello"]);
          assert.equal(await adapter.extension.send(thread, "again", "m-2"), "sent");
          assert.deepEqual((await adapter.driver.posts(thread)).map((p) => p.text), ["hello", "again"]);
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
          assert.equal(await adapter.extension.send(key, "got it", "ack-1"), "sent");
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
          assert.equal(await adapter.extension.send(thread, "landed once", "in-doubt-1"), "sent");
          await handle?.stop();
          const extension = await restart();
          const cursors = createMemoryCursors();
          const next = await startExtension(extension, async () => {}, cursors);
          try {
            assert.equal(await extension.send(thread, "landed once", "in-doubt-1", { earlierAttemptAt }), "sent");
            assert.deepEqual((await adapter.driver.posts(thread)).map((p) => p.text), ["landed once"]);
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
          assert.equal(await adapter.extension.send(thread, "never landed", "in-doubt-2", attempt), "sent");
          assert.equal(await adapter.extension.send(thread, "never landed", "in-doubt-2", attempt), "sent");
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
