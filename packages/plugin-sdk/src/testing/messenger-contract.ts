import assert from "node:assert/strict";
import { definePivotPlugin, type MessengerPlugin, type PluginHandle } from "../plugin.ts";
import type { ThreadKey } from "../thread.ts";
import type { Receive, Trigger } from "../trigger.ts";
import { registerContract, type ContractCase } from "./contract.ts";

// What a test needs from the platform side of an adapter. For the fake it pokes the fake; for the Discord adapter it
// drives a fake transport (no network). Every method resolves once the adapter has processed the event.
export interface MessengerDriver {
  // The watched channel as a Thread: the primary Thread of a top-level post.
  channelThread(): ThreadKey;
  // A person posts. `inThread` omitted: a top-level post in the watched channel.
  personPosts(post: { text: string; addressed: boolean; inThread?: ThreadKey }): Promise<void>;
  // The bot's own account posts something. The plugin must not turn it into a Trigger.
  botPosts(post: { text: string; inThread?: ThreadKey }): Promise<void>;
  deleteThread(threadKey: ThreadKey): Promise<void>;
  // What the platform shows Pivot posted into the Thread, oldest first.
  posts(threadKey: ThreadKey): Promise<readonly { readonly text: string }[]>;
  // The connection to the platform drops (false) or returns (true).
  setConnection(up: boolean): Promise<void>;
  // Resolves when every platform event so far has been processed, so "nothing arrived" can be asserted.
  settle(): Promise<void>;
}

export interface MessengerContractAdapter {
  readonly plugin: MessengerPlugin;
  readonly driver: MessengerDriver;
  dispose?(): Promise<void> | void;
}

export type MakeMessengerAdapter = () => MessengerContractAdapter | Promise<MessengerContractAdapter>;

interface Session {
  readonly adapter: MessengerContractAdapter;
  readonly triggers: Trigger[];
  readonly handle: PluginHandle | undefined;
  close(): Promise<void>;
}

async function openSession(makeAdapter: MakeMessengerAdapter, receive?: Receive): Promise<Session> {
  const adapter = await makeAdapter();
  const triggers: Trigger[] = [];
  const collect: Receive = async (trigger) => {
    triggers.push(trigger);
  };
  const handle = (await adapter.plugin.start(receive ?? collect, { core: { report: async () => {} } })) as
    | PluginHandle
    | undefined;
  return {
    adapter,
    triggers,
    handle,
    async close() {
      await handle?.stop();
      await adapter.dispose?.();
    },
  };
}

async function inSession(
  makeAdapter: MakeMessengerAdapter,
  body: (session: Session) => Promise<void | { readonly skip: string }>,
  receive?: Receive,
): Promise<void | { readonly skip: string }> {
  const session = await openSession(makeAdapter, receive);
  try {
    return await body(session);
  } finally {
    await session.close();
  }
}

export function messengerContractCases(makeAdapter: MakeMessengerAdapter): readonly ContractCase[] {
  return [
    {
      name: "is a messenger plugin with a name",
      async run() {
        const { plugin } = await makeAdapter();
        assert.equal(plugin.kind, "messenger");
        assert.equal(definePivotPlugin(plugin), plugin);
      },
    },
    {
      name: "delivers a person's addressed post as one well-formed Trigger",
      run: () =>
        inSession(makeAdapter, async ({ adapter, triggers }) => {
          await adapter.driver.personPosts({ text: "please summarize", addressed: true });
          await adapter.driver.settle();
          assert.equal(triggers.length, 1);
          const trigger = triggers[0]!;
          assert.equal(trigger.text, "please summarize");
          assert.equal(trigger.addressed, true);
          assert.ok(trigger.triggerId.length > 0);
          assert.ok(trigger.source.plugin.length > 0 && trigger.source.instance.length > 0);
          assert.ok(trigger.threadKeys.length >= 1);
          assert.equal(trigger.threadKeys[0], adapter.driver.channelThread());
          assert.ok(trigger.author.id.length > 0);
          assert.ok(Number.isFinite(trigger.receivedAt));
          assert.equal(typeof trigger.raw, "object");
        }),
    },
    {
      name: "still delivers an unaddressed post, marked addressed false",
      run: () =>
        inSession(makeAdapter, async ({ adapter, triggers }) => {
          await adapter.driver.personPosts({ text: "just chatting", addressed: false });
          await adapter.driver.settle();
          assert.equal(triggers.length, 1);
          assert.equal(triggers[0]!.addressed, false);
        }),
    },
    {
      name: "gives each post its own stable triggerId under one source",
      run: () =>
        inSession(makeAdapter, async ({ adapter, triggers }) => {
          await adapter.driver.personPosts({ text: "one", addressed: true });
          await adapter.driver.personPosts({ text: "two", addressed: true });
          await adapter.driver.settle();
          assert.equal(triggers.length, 2);
          assert.notEqual(triggers[0]!.triggerId, triggers[1]!.triggerId);
          assert.deepEqual(triggers[0]!.source, triggers[1]!.source);
        }),
    },
    {
      name: "keeps the Thread a post was made in as its primary Thread key",
      run: () =>
        inSession(makeAdapter, async ({ adapter, triggers }) => {
          const thread = adapter.driver.channelThread();
          await adapter.driver.personPosts({ text: "in thread", addressed: true, inThread: thread });
          await adapter.driver.settle();
          assert.equal(triggers[0]!.threadKeys[0], thread);
        }),
    },
    {
      name: "never turns its own posts into Triggers",
      run: () =>
        inSession(makeAdapter, async ({ adapter, triggers }) => {
          const thread = adapter.driver.channelThread();
          await adapter.driver.botPosts({ text: "from another client", inThread: thread });
          assert.equal(await adapter.plugin.send(thread, "my reply", "own-1"), "sent");
          await adapter.driver.settle();
          assert.deepEqual(triggers, []);
        }),
    },
    {
      name: "send posts once and a repeated messageId does not post again",
      run: () =>
        inSession(makeAdapter, async ({ adapter }) => {
          const thread = adapter.driver.channelThread();
          assert.equal(await adapter.plugin.send(thread, "hello", "m-1"), "sent");
          assert.equal(await adapter.plugin.send(thread, "hello", "m-1"), "sent");
          assert.deepEqual((await adapter.driver.posts(thread)).map((p) => p.text), ["hello"]);
          assert.equal(await adapter.plugin.send(thread, "again", "m-2"), "sent");
          assert.deepEqual((await adapter.driver.posts(thread)).map((p) => p.text), ["hello", "again"]);
        }),
    },
    {
      name: "send to a Thread that no longer exists answers gone",
      run: () =>
        inSession(makeAdapter, async ({ adapter, triggers }) => {
          let thread = adapter.driver.channelThread();
          if (adapter.plugin.openThread) {
            await adapter.driver.personPosts({ text: "start", addressed: true });
            thread = await adapter.plugin.openThread(triggers[0]!, "Doomed");
          }
          await adapter.driver.deleteThread(thread);
          assert.equal(await adapter.plugin.send(thread, "anyone?", "gone-1"), "gone");
        }),
    },
    {
      name: "openThread returns a usable Thread and the same key when asked again for one Trigger",
      run: () =>
        inSession(makeAdapter, async ({ adapter, triggers }) => {
          const open = adapter.plugin.openThread?.bind(adapter.plugin);
          if (!open) return { skip: "adapter has no openThread" };
          await adapter.driver.personPosts({ text: "start", addressed: true });
          const start = triggers[0]!;
          const key = await open(start, "Ticket");
          assert.notEqual(key, start.threadKeys[0]);
          assert.equal(await open(start, "Ticket"), key);
          assert.equal(await adapter.plugin.send(key, "got it", "ack-1"), "sent");
          assert.deepEqual((await adapter.driver.posts(key)).map((p) => p.text), ["got it"]);
        }),
    },
    {
      name: "threadContext returns the newest messages oldest first and honours the limit",
      run: () =>
        inSession(makeAdapter, async ({ adapter, triggers }) => {
          const thread = adapter.driver.channelThread();
          for (const text of ["a", "b", "c"]) await adapter.driver.personPosts({ text, addressed: true, inThread: thread });
          await adapter.driver.settle();
          const delivered = triggers.length;
          const all = await adapter.plugin.threadContext(thread);
          assert.deepEqual(all.map((t) => t.text).slice(-3), ["a", "b", "c"]);
          const limited = await adapter.plugin.threadContext(thread, { limit: 2 });
          assert.deepEqual(limited.map((t) => t.text), ["b", "c"]);
          assert.ok(limited.every((t) => t.threadKeys[0] === thread));
          assert.equal(triggers.length, delivered);
        }),
    },
    {
      name: "keeps delivering after receive rejects once",
      run: () => {
        const seen: Trigger[] = [];
        const receive: Receive = async (trigger) => {
          seen.push(trigger);
          if (seen.length === 1) throw new Error("core unavailable");
        };
        return inSession(
          makeAdapter,
          async ({ adapter }) => {
            await adapter.driver.personPosts({ text: "first", addressed: true });
            await adapter.driver.personPosts({ text: "second", addressed: true });
            await adapter.driver.settle();
            assert.deepEqual(seen.map((t) => t.text).slice(0, 2), ["first", "second"]);
          },
          receive,
        );
      },
    },
    {
      name: "reports its connection on the Health board",
      run: () =>
        inSession(makeAdapter, async ({ adapter }) => {
          const healthy = adapter.plugin.health();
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
          assert.ok(adapter.plugin.health().some((e) => e.status !== "ok"));
          await adapter.driver.setConnection(true);
          assert.ok(adapter.plugin.health().every((e) => e.status === "ok"));
        }),
    },
    {
      name: "delivers nothing after its handle is stopped",
      run: () =>
        inSession(makeAdapter, async ({ adapter, triggers, handle }) => {
          if (!handle) return { skip: "start returned no handle" };
          await handle.stop();
          await adapter.driver.personPosts({ text: "too late", addressed: true });
          await adapter.driver.settle();
          assert.deepEqual(triggers, []);
        }),
    },
  ];
}

export function runMessengerContract(makeAdapter: MakeMessengerAdapter, name = "messenger contract"): void {
  registerContract(name, messengerContractCases(makeAdapter));
}
