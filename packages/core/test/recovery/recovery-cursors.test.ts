import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { threadKey, type SourceContext } from "@pivot/extension-api";
import { createFakeExecutor, createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import { say, scripted, SOURCE, startPivot, withPivot } from "../kit.ts";
import { crashAt, fell, shield, TEST_OPTIONS } from "../recovery-kit.ts";

const DAY = 24 * 3600_000;

function capturing(messenger: FakeMessenger): SourceContext[] {
  const contexts: SourceContext[] = [];
  const start = messenger.start.bind(messenger);
  messenger.start = async (receive, context) => {
    contexts.push(context);
    return start(receive, context);
  };
  return contexts;
}

const afterOf = async (context: SourceContext, key: string): Promise<string | undefined> =>
  (await context.cursors.list(SOURCE)).find((cursor) => cursor.threadKey === key)?.after;

test("receive moves the cursor in its own commit; a duplicate does not move it; createTicket seeds the new thread", TEST_OPTIONS, async () => {
  const messenger = createFakeMessenger();
  const contexts = capturing(messenger);
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), messenger }, async ({ core }) => {
    const context = contexts[0]!;
    assert.equal(await afterOf(context, messenger.channel), "0", "the first start seeded the watched channel (empty history)");
    const one = await messenger.emit({ text: "one", addressed: false });
    assert.equal(await afterOf(context, messenger.channel), one.triggerId);
    const two = await messenger.emit({ text: "two", addressed: false });
    assert.equal(await afterOf(context, messenger.channel), two.triggerId);

    await messenger.replay([one]);
    assert.equal(await afterOf(context, messenger.channel), two.triggerId, "a duplicate returns before the cursor write");

    await core.createTicket({ source: SOURCE, triggerId: two.triggerId, brief: "work" });
    const opened = messenger.openedThreads[0]!.threadKey;
    assert.equal(await afterOf(context, opened), "", "the new Ticket thread is seeded from its start");
  });
});

test("the cursor is in the receive commit: a crash right after it still leaves it behind", TEST_OPTIONS, async () => {
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  const crash = crashAt("receive.after-commit");
  const first = await startPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), messenger, storage: crash.wrap(base), testHooks: crash.hooks });
  const one = await messenger.emit({ text: "one", addressed: false });
  await fell(first, crash);

  const next = messenger.restart();
  const contexts = capturing(next);
  const second = await startPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), messenger: next, storage: shield(base) });
  try {
    assert.equal(await afterOf(contexts[0]!, messenger.channel), one.triggerId);
  } finally {
    await second.stop();
  }
});

test("seed writes only when absent, list is newest first, capped at 50, and pruned after 14 days", TEST_OPTIONS, async () => {
  const messenger = createFakeMessenger();
  const contexts = capturing(messenger);
  let clock = Date.now();
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), messenger, now: () => clock }, async () => {
    const { cursors } = contexts[0]!;
    await cursors.seed(SOURCE, messenger.channel, "other");
    assert.equal((await cursors.list(SOURCE)).find((cursor) => cursor.threadKey === messenger.channel)?.after, "0", "seed never moves an existing cursor");

    for (let index = 0; index < 60; index += 1) {
      clock += 1000;
      await cursors.seed(SOURCE, threadKey(`fake:t${index}`), `m${index}`);
    }
    const listed = await cursors.list(SOURCE);
    assert.equal(listed.length, 50, "capped");
    assert.equal(listed[0]!.threadKey, "fake:t59", "newest first");
    assert.equal(listed.at(-1)!.threadKey, "fake:t10");

    const list: (source: typeof SOURCE, watched?: readonly typeof messenger.channel[]) => ReturnType<typeof cursors.list> = cursors.list;
    const watched = await list(SOURCE, [messenger.channel]);
    assert.equal(watched.find((cursor) => cursor.threadKey === messenger.channel)?.after, "0");
    assert.equal(watched.length, 51);

    clock += 15 * DAY;
    assert.deepEqual(await cursors.list(SOURCE), [], "threads quiet for more than 14 days are not caught up");
    await cursors.seed(SOURCE, threadKey("fake:late"), "z");
    assert.deepEqual(await cursors.list(SOURCE), [{ threadKey: "fake:late", after: "z" }], "and the write pruned the old ones");
  });
});
