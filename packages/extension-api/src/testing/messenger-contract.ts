import assert from "node:assert/strict";
import { definePivotExtension, type MessengerExtension, type ExtensionHandle, type StartResult } from "../extension.ts";
import type { ThreadKey } from "../thread.ts";
import type { Receive, Trigger } from "../trigger.ts";
import { makeTrigger } from "./builders.ts";
import { createMemoryCursors, registerContract, type ContractCase, type MemoryCursors } from "./contract.ts";

// What a test needs from the platform side of an adapter. For the fake it pokes the fake; for the Discord adapter it
// drives a fake transport (no network). Every method resolves once the adapter has processed the event.
export interface MessengerDriver {
  // The watched channel as a Thread: the primary Thread of a top-level post.
  channelThread(): ThreadKey;
  // A person posts. `inThread` omitted: a top-level post in the watched channel.
  personPosts(post: { text: string; addressed: boolean; inThread?: ThreadKey }): Promise<void>;
  // The bot's own account posts something. The extension must not turn it into a Trigger.
  botPosts(post: { text: string; inThread?: ThreadKey }): Promise<void>;
  deleteThread(threadKey: ThreadKey): Promise<void>;
  // What the platform shows Pivot posted into the Thread, oldest first.
  posts(threadKey: ThreadKey): Promise<readonly { readonly text: string }[]>;
  // The connection to the platform drops (false) or returns (true). Events posted while it is down are not delivered and
  // not replayed by the platform: the extension finds them by catching up from its cursors when the connection returns.
  setConnection(up: boolean): Promise<void>;
  // A new extension object over the same platform state, as after a crash: everything the old object kept in memory is
  // gone, what the platform shows stays. The old object is not used again. Omit it when the adapter cannot model that.
  restart?(): Promise<MessengerExtension>;
  // Resolves when every platform event so far has been processed, including catch-up and the retry of a Thread whose
  // delivery was rejected, so "nothing arrived" can be asserted.
  settle(): Promise<void>;
  // A text that points at `thread` the way a person would on this platform (a link, a mention). Omit it when the extension
  // has no extractReferences.
  referenceText?(thread: ThreadKey): string;
  // A Thread that is a channel stream and one that is a conversation (a Ticket's thread). Omit it when the extension has no attachable.
  attachableExamples?(): Promise<{ readonly stream: ThreadKey; readonly conversation: ThreadKey }>;
}

export interface MessengerContractAdapter {
  readonly extension: MessengerExtension;
  readonly driver: MessengerDriver;
  dispose?(): Promise<void> | void;
}

export type MakeMessengerAdapter = () => MessengerContractAdapter | Promise<MessengerContractAdapter>;

interface Session {
  readonly adapter: MessengerContractAdapter;
  readonly triggers: Trigger[];
  readonly cursors: MemoryCursors;
  readonly handle: ExtensionHandle | undefined;
  close(): Promise<void>;
}

// Plays the core's receive: the cursor moves only when the Trigger was taken.
function recording(cursors: MemoryCursors, receive: Receive): Receive {
  return async (trigger) => {
    await receive(trigger);
    cursors.record(trigger);
  };
}

async function startExtension(extension: MessengerExtension, receive: Receive, cursors: MemoryCursors): Promise<ExtensionHandle | undefined> {
  const result: StartResult = await extension.start(receive, { core: { report: async () => {} }, cursors });
  return result ?? undefined;
}

async function openSession(makeAdapter: MakeMessengerAdapter, receive?: Receive): Promise<Session> {
  const adapter = await makeAdapter();
  const cursors = createMemoryCursors();
  const triggers: Trigger[] = [];
  const collect: Receive = async (trigger) => {
    triggers.push(trigger);
  };
  const handle = await startExtension(adapter.extension, recording(cursors, receive ?? collect), cursors);
  return {
    adapter,
    triggers,
    cursors,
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
      name: "is a messenger extension with a name",
      async run() {
        const { extension } = await makeAdapter();
        assert.equal(extension.kind, "messenger");
        assert.equal(definePivotExtension(extension), extension);
      },
    },
    {
      name: "homeThread is the watched channel's Thread, the same on every call",
      async run() {
        const { extension, driver } = await makeAdapter();
        assert.equal(extension.homeThread(), driver.channelThread());
        assert.equal(extension.homeThread(), extension.homeThread());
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
          assert.ok(trigger.source.extension.length > 0 && trigger.source.instance.length > 0);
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
          assert.equal(await adapter.extension.send(thread, "my reply", "own-1"), "sent");
          await adapter.driver.settle();
          assert.deepEqual(triggers, []);
        }),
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
      name: "threadContext returns the newest messages oldest first and honours the limit",
      run: () =>
        inSession(makeAdapter, async ({ adapter, triggers }) => {
          const thread = adapter.driver.channelThread();
          for (const text of ["a", "b", "c"]) await adapter.driver.personPosts({ text, addressed: true, inThread: thread });
          await adapter.driver.settle();
          const delivered = triggers.length;
          const all = await adapter.extension.threadContext(thread);
          assert.deepEqual(all.map((t) => t.text).slice(-3), ["a", "b", "c"]);
          const limited = await adapter.extension.threadContext(thread, { limit: 2 });
          assert.deepEqual(limited.map((t) => t.text), ["b", "c"]);
          assert.ok(limited.every((t) => t.threadKeys[0] === thread));
          assert.equal(triggers.length, delivered);
        }),
    },
    {
      name: "keeps delivering after receive rejects once",
      run: () => {
        let calls = 0;
        const taken: string[] = [];
        const receive: Receive = async (trigger) => {
          if (++calls === 1) throw new Error("core unavailable");
          taken.push(trigger.text);
        };
        return inSession(
          makeAdapter,
          async ({ adapter }) => {
            await adapter.driver.personPosts({ text: "first", addressed: true });
            await adapter.driver.personPosts({ text: "second", addressed: true });
            await adapter.driver.settle();
            assert.deepEqual(taken, ["first", "second"]);
          },
          receive,
        );
      },
    },
    {
      name: "catches up on messages posted while it was stopped, from the cursors it is given",
      async run() {
        const adapter = await makeAdapter();
        const cursors = createMemoryCursors();
        const texts: string[] = [];
        const receive = recording(cursors, async (trigger) => void texts.push(trigger.text));
        try {
          const first = await startExtension(adapter.extension, receive, cursors);
          if (!first) return { skip: "start returned no handle" };
          await adapter.driver.personPosts({ text: "m1", addressed: true });
          await adapter.driver.settle();
          await first.stop();
          await adapter.driver.personPosts({ text: "m2", addressed: true });
          await adapter.driver.settle();
          const extension = adapter.driver.restart ? await adapter.driver.restart() : adapter.extension;
          const second = await startExtension(extension, receive, cursors);
          await adapter.driver.settle();
          await second?.stop();
          assert.deepEqual(texts, ["m1", "m2"]);
        } finally {
          await adapter.dispose?.();
        }
      },
    },
    {
      name: "catches up after a reconnect",
      run: () =>
        inSession(makeAdapter, async ({ adapter, triggers }) => {
          await adapter.driver.setConnection(false);
          await adapter.driver.personPosts({ text: "while down", addressed: true });
          await adapter.driver.settle();
          assert.equal(triggers.length, 0);
          await adapter.driver.setConnection(true);
          await adapter.driver.settle();
          assert.deepEqual(triggers.map((t) => t.text), ["while down"]);
        }),
    },
    {
      name: "seeds the watched channel on first start and does not ingest older history",
      async run() {
        const adapter = await makeAdapter();
        const cursors = createMemoryCursors();
        const texts: string[] = [];
        const receive = recording(cursors, async (trigger) => void texts.push(trigger.text));
        try {
          await adapter.driver.personPosts({ text: "before pivot", addressed: true });
          await adapter.driver.settle();
          const first = await startExtension(adapter.extension, receive, cursors);
          await adapter.driver.settle();
          assert.deepEqual(texts, []);
          await adapter.driver.personPosts({ text: "after the seed", addressed: true });
          await adapter.driver.settle();
          assert.deepEqual(texts, ["after the seed"]);
          if (!first) return;
          await first.stop();
          const extension = adapter.driver.restart ? await adapter.driver.restart() : adapter.extension;
          const second = await startExtension(extension, receive, cursors);
          await adapter.driver.settle();
          await second?.stop();
          assert.deepEqual(texts, ["after the seed"]);
        } finally {
          await adapter.dispose?.();
        }
      },
    },
    {
      name: "stops a thread at a message the core rejected and retries from it, never skipping ahead",
      run: () => {
        const attempts: { text: string; taken: boolean }[] = [];
        let rejected = false;
        const receive: Receive = async (trigger) => {
          if (!rejected && trigger.text === "m1") {
            rejected = true;
            attempts.push({ text: trigger.text, taken: false });
            throw new Error("core unavailable");
          }
          attempts.push({ text: trigger.text, taken: true });
        };
        return inSession(
          makeAdapter,
          async ({ adapter }) => {
            await adapter.driver.personPosts({ text: "m1", addressed: true });
            await adapter.driver.personPosts({ text: "m2", addressed: true });
            await adapter.driver.settle();
            const taken = attempts.filter((a) => a.taken).map((a) => a.text);
            assert.deepEqual(taken, ["m1", "m2"]);
            const firstM2 = attempts.findIndex((a) => a.text === "m2");
            const takenM1 = attempts.findIndex((a) => a.text === "m1" && a.taken);
            assert.ok(takenM1 < firstM2, "m2 was delivered before m1 was taken");
          },
          receive,
        );
      },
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
      name: "extractReferences returns the Thread a text points at, in order, without duplicates, and nothing for plain text",
      async run() {
        const adapter = await makeAdapter();
        try {
          const { extension, driver } = adapter;
          if (!extension.extractReferences || !driver.referenceText) return { skip: "no extractReferences" };
          const first = driver.channelThread();
          const second = (await driver.attachableExamples?.())?.conversation;
          const targets = second !== undefined && second !== first ? [first, second] : [first];
          const text = [...targets, first].map((t) => driver.referenceText!(t)).join(" and ");
          const extract = (body: string) => extension.extractReferences!(makeTrigger({ threadKeys: [first], text: body }));
          assert.deepEqual(extract(text), targets);
          assert.deepEqual(extract("plain words, nothing linked"), []);
        } finally {
          await adapter.dispose?.();
        }
      },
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
