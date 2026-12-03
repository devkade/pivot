// The inbound half of what was messenger-contract.ts (issue 04): start, catch-up, references, context. The outbound
// half is channel-contract.ts; both share surface-driver.ts.
import assert from "node:assert/strict";
import type { Receive } from "../trigger.ts";
import { makeTrigger } from "./builders.ts";
import { createMemoryCursors, registerContract, type ContractCase } from "./contract.ts";
import { inSession, openSession, recording, startExtension, type MakeSurfaceAdapter } from "./surface-driver.ts";

export type { MakeSurfaceAdapter as MakeTriggerAdapter, SurfaceContractAdapter as TriggerContractAdapter, SurfaceDriver as TriggerDriver } from "./surface-driver.ts";

export function triggerContractCases(makeAdapter: MakeSurfaceAdapter): readonly ContractCase[] {
  return [
    {
      name: "has a start that resolves once listening",
      async run() {
        const session = await openSession(makeAdapter);
        await session.close();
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
          assert.ok(trigger.source.entry.length > 0);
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
          const sent = await adapter.extension.send(thread, "my reply", "own-1");
          assert.equal(typeof sent === "string" ? sent : sent.status, "sent");
          await adapter.driver.settle();
          assert.deepEqual(triggers, []);
        }),
    },
    {
      name: "context returns the newest messages oldest first and honours the limit",
      run: () =>
        inSession(makeAdapter, async ({ adapter, triggers }) => {
          const thread = adapter.driver.channelThread();
          for (const text of ["a", "b", "c"]) await adapter.driver.personPosts({ text, addressed: true, inThread: thread });
          await adapter.driver.settle();
          const delivered = triggers.length;
          if (!adapter.extension.context) return { skip: "adapter has no context" };
          const all = await adapter.extension.context(thread);
          assert.deepEqual(all.map((t) => t.text).slice(-3), ["a", "b", "c"]);
          const limited = await adapter.extension.context(thread, { limit: 2 });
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
      name: "references returns the Thread a text points at, in order, without duplicates, and nothing for plain text",
      async run() {
        const adapter = await makeAdapter();
        try {
          const { extension, driver } = adapter;
          if (!extension.references || !driver.referenceText) return { skip: "no references" };
          const first = driver.channelThread();
          const second = (await driver.attachableExamples?.())?.conversation;
          const targets = second !== undefined && second !== first ? [first, second] : [first];
          const text = [...targets, first].map((t) => driver.referenceText!(t)).join(" and ");
          const extract = (body: string) => extension.references!(makeTrigger({ threadKeys: [first], text: body }));
          assert.deepEqual(extract(text), targets);
          assert.deepEqual(extract("plain words, nothing linked"), []);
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

export function runTriggerContract(makeAdapter: MakeSurfaceAdapter, name = "trigger contract"): void {
  registerContract(name, triggerContractCases(makeAdapter));
}
