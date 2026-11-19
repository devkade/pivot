import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createFakeExecutor, createFakeMessenger } from "@pivot/extension-api/testing";
import { CoreError } from "../src/index.ts";
import { openingMessageId, ticketIdOf } from "../src/ids.ts";
import { readPrompt } from "../src/prompt-files.ts";
import { createCoreExtensions } from "../src/tools.ts";
import { call, observedTelemetry, parseTrigger, say, scripted, SOURCE, startPivot, withPivot, withTimeout } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

function mainThatStartsWork() {
  return scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger && last.text.endsWith("do the thing")) return call("create_ticket", { triggerRef: trigger.ref, brief: "the thing" });
    return say("ok");
  });
}

test("createTicket repeated through the tool, the host and a replayed Trigger yields one Ticket", OPTIONS, async () => {
  const main = mainThatStartsWork();
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ core, messenger }) => {
    const trigger = await messenger.emit({ text: "do the thing" });
    await telemetry.waitFor(async () => (await core.read({ kind: "open-tickets" })).length === 1, "the Ticket");
    const [ticket] = await core.read({ kind: "open-tickets" });
    assert.ok(ticket);
    assert.equal(ticket.ticketId, ticketIdOf(SOURCE, trigger.triggerId, 0));

    const again = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "the thing" });
    assert.deepEqual(again, { ticketId: ticket.ticketId, created: false, startThread: ticket.startThread });

    await messenger.replay([trigger]);
    const sentinel = await messenger.emit({ text: "hello" });
    await withTimeout(main.whenCalls(3), "the sentinel's Main call");
    const relayed = main.calls.flatMap((last) => parseTrigger(last.text)?.ref ?? []);
    assert.deepEqual(relayed, [`fake-messenger:${trigger.triggerId}`, `fake-messenger:${sentinel.triggerId}`]);

    assert.equal((await core.read({ kind: "open-tickets" })).length, 1);
    assert.equal(messenger.openedThreads.length, 1);
    assert.deepEqual(messenger.posts(ticket!.startThread), [], "creating a Ticket posts nothing in its thread");
    assert.deepEqual(await core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId }), {
      kind: "main-session",
      candidates: [],
      started: [ticket.ticketId],
      delivered: [],
    });
  });
});

test("concurrent createTicket calls yield one Ticket and one thread", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  await withPivot({ main: mainThatStartsWork(), executor: createFakeExecutor(), telemetry }, async ({ core, messenger }) => {
    const trigger = await messenger.emit({ text: "quiet", addressed: false });
    const input = { source: SOURCE, triggerId: trigger.triggerId, brief: "work" };
    const results = await Promise.all(Array.from({ length: 6 }, () => core.createTicket(input)));

    assert.equal(results.filter((result) => result.created).length, 1);
    assert.equal(new Set(results.map((result) => result.ticketId)).size, 1);
    assert.equal(new Set(results.map((result) => result.startThread)).size, 1);
    assert.equal(messenger.openedThreads.length, 1);
    assert.deepEqual(messenger.posts(results[0]!.startThread), [], "six creates and one Ticket still post nothing");
    assert.equal((await core.read({ kind: "open-tickets" })).length, 1);
  });
});

test("a triggerRef with a literal entry: prefix is refused with the shape to copy, and the card's own ref then opens the Ticket", OPTIONS, async () => {
  // What Main sent on the verify host: the description's `entry:` read as a prefix. The answer must name the shape, never
  // send Main looking for a `receive` tool, and must not open a Ticket on a guess.
  const results: string[] = [];
  let ref = "";
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger && last.text.endsWith("do the thing")) {
      ref = trigger.ref;
      return call("create_ticket", { triggerRef: `entry:${trigger.ref}`, brief: "the thing" });
    }
    if (last.role === "toolResult" && results.length === 0) {
      results.push(last.text);
      return call("create_ticket", { triggerRef: ref, brief: "the thing" });
    }
    return say("ok");
  });
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ core, messenger }) => {
    await messenger.emit({ text: "do the thing" });
    await telemetry.waitFor(async () => (await core.read({ kind: "open-tickets" })).length === 1, "the Ticket");
    const [refused] = results;
    assert.ok(refused?.startsWith("unknown_trigger: no message \"entry:fake-messenger:"), refused);
    assert.match(refused!, /use the triggerRef shown on the trigger card, entry:triggerId as the trigger card shows it \(e\.g\. chat:1234567890\)$/);
    assert.doesNotMatch(refused!, /\breceive\b/, "no tool named receive exists");
    assert.equal((await core.read({ kind: "open-tickets" })).length, 1, "the card's own ref opened exactly one Ticket");
  });
});

test("create_ticket's result names the thread, and the rule for replying lives in the tool's own description", OPTIONS, async () => {
  // Issue 04 and Kade's 2026-11-20 note: a rule for using a tool belongs with the tool, not in main.md, which is Main's
  // own job. The result carries only what no prompt can name for it, the thread key, plus a pointer to that rule.
  assert.match(readPrompt("tools/create_ticket.md"), /Once it returns, reply once in the new ticket's thread before you do anything else: one short line in the person's language/);
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    if (trigger && last.text.endsWith("do the thing")) return call("create_ticket", { triggerRef: trigger.ref, brief: "the thing", title: "hello work" });
    return say("ok");
  });
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ messenger }) => {
    await messenger.emit({ text: "do the thing" });
    await withTimeout(main.whenCalls(2), "the call after create_ticket returned");
    await withTimeout(new Promise((resolve) => setTimeout(resolve, 100)), "the tool result to settle");
    const seen = main.conversations.flat().map((message) => message.text);
    const result = seen.find((text) => text.startsWith("ticket ") && text.includes("reply in "));
    assert.ok(result, "the tool's own result reaches Main");
    assert.match(result, /its thread is fake:thread:msg-1;/);
    assert.match(result, /\nreply in fake:thread:msg-1 with one line before anything else, as the tool's description says\.$/);
  });
});

test("both tools that take a triggerRef show its shape by a made-up example", () => {
  const main = createCoreExtensions(() => {
    throw new Error("not called");
  }, {} as never).main as unknown as { tools: { name: string; parameters: { properties?: Record<string, { description?: string }> } }[] };
  for (const name of ["create_ticket", "deliver"]) {
    const description = main.tools.find((tool) => tool.name === name)?.parameters.properties?.triggerRef?.description ?? "";
    assert.match(description, /entry:triggerId as the trigger card shows it \(e\.g\. chat:1234567890\)$/, name);
  }
});

test("createTicket for a Trigger that was never received rejects unknown_trigger", OPTIONS, async () => {
  await withPivot({ main: mainThatStartsWork(), executor: createFakeExecutor() }, async ({ core, messenger }) => {
    await assert.rejects(
      core.createTicket({ source: SOURCE, triggerId: "never-seen", brief: "work" }),
      (error: unknown) => error instanceof CoreError && error.code === "unknown_trigger" && !error.retryable,
    );
    assert.equal(messenger.openedThreads.length, 0);
    assert.deepEqual(await core.read({ kind: "open-tickets" }), []);
  });
});

function recordingStorage(base: Storage) {
  const commits: string[][] = [];
  let armed = false;
  const storage = new Proxy(base, {
    get(target, property) {
      if (property === "commit") {
        return (batches: readonly (readonly { type: string }[])[], receive: never, context: never) => {
          const types = batches.flat().map((write) => write.type);
          commits.push(types);
          if (armed && types.includes("task")) throw new Error("disk I/O error (injected)");
          return target.commit(batches as never, receive, context);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as Storage;
  return {
    storage,
    commits,
    arm: () => {
      armed = true;
    },
  };
}

test("an injected storage failure after the writes rolls back task, document and note together", OPTIONS, async () => {
  const directory = mkdtempSync(join(tmpdir(), "pivot-core-"));
  try {
    await rollbackScenario(join(directory, "pivot.sqlite"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function rollbackScenario(file: string): Promise<void> {
  const messenger = createFakeMessenger();
  const failing = recordingStorage(await openNodeSqliteStorage(file));

  const first = await startPivot({ main: mainThatStartsWork(), executor: createFakeExecutor(), messenger, storage: failing.storage });
  const trigger = await messenger.emit({ text: "quiet", addressed: false });
  failing.arm();
  const input = { source: SOURCE, triggerId: trigger.triggerId, brief: "work" };
  await assert.rejects(
    first.core.createTicket(input),
    (error: unknown) => error instanceof CoreError && error.code === "unavailable" && error.retryable,
  );
  assert.equal((await first.running.closed).kind, "failed");
  await first.stop();

  const second = recordingStorage(await openNodeSqliteStorage(file));
  const telemetry = observedTelemetry();
  const reopened = await startPivot({ main: mainThatStartsWork(), executor: createFakeExecutor(), messenger, storage: second.storage, telemetry });
  try {
    assert.deepEqual(await reopened.core.read({ kind: "open-tickets" }), [], "no task survived the failed commit");
    assert.equal(await reopened.core.read({ kind: "thread", threadKey: messenger.openedThreads[0]!.threadKey }), undefined, "no Subscription survived");
    assert.ok(await reopened.core.read({ kind: "disposition", source: SOURCE, triggerId: trigger.triggerId }), "the received Trigger did");

    const retried = await reopened.core.createTicket(input);
    assert.equal(retried.created, true);
    assert.equal(messenger.openedThreads.length, 1, "openThread is idempotent per start Trigger");
    assert.deepEqual(messenger.posts(retried.startThread), [], "the retried create posts nothing either");
    assert.equal((await reopened.core.read({ kind: "receipt", messageId: openingMessageId(retried.ticketId) }))?.status, "pending", "the opening line is held");

    const creating = second.commits.find((types) => types.includes("task"));
    assert.ok(creating, "the Ticket task was created by a commit");
    assert.ok(creating.includes("entry"), "the note is in that same commit");
    assert.ok(creating.includes("document.create"), "so are the documents");
  } finally {
    await reopened.stop();
  }
}

// The title is the person's language and names the thread; the id's readable half is English, from the English name Main
// passes. Before `slug`, a Korean title left no slug at all and the Ticket showed as a bare hex id. The held opening line
// is the only place the id may be printed (it is the fallback for a Main turn that answers nothing), so it is what C15
// to C17 read the wording from; nothing is posted.
test("C15: a Korean title names the thread while the English slug names the Ticket", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  await withPivot({ main: mainThatStartsWork(), executor: createFakeExecutor(), telemetry }, async ({ core, messenger }) => {
    const trigger = await messenger.emit({ text: "quiet", addressed: false });
    const result = await core.createTicket({
      source: SOURCE,
      triggerId: trigger.triggerId,
      brief: "스레드 제목을 사람의 언어로 정리\n본문은 무엇이든 된다",
      title: "스레드 제목 정리",
      slug: "thread title tidy",
    });

    assert.equal(messenger.openedThreads.length, 1);
    assert.equal(messenger.openedThreads[0]!.title, "스레드 제목 정리", "the messenger names the thread with the title as written");

    const shown = `thread-title-${result.ticketId}`;
    const held = await core.read({ kind: "receipt", messageId: openingMessageId(result.ticketId) });
    assert.equal(held?.text, `ticket ${shown} opened: 스레드 제목 정리`, "the held line carries the Korean title and the English slug");
    assert.deepEqual(messenger.posts(result.startThread), [], "and it is held, not posted");

    const view = await core.read({ kind: "ticket", ticketId: result.ticketId });
    assert.equal(view?.displayId, shown, "the listing and every card name it by the English slug");
    assert.equal(view?.title, "스레드 제목을 사람의 언어로 정리", "the brief's first line is the title a listing shows, in the person's language");
    const page = await core.read({ kind: "tickets" });
    assert.equal(page.items[0]?.displayId, shown);
  });
});

test("C16: a Korean title with no slug keeps the bare id, in the held line and in the listing", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  await withPivot({ main: mainThatStartsWork(), executor: createFakeExecutor(), telemetry }, async ({ core, messenger }) => {
    const trigger = await messenger.emit({ text: "quiet", addressed: false });
    const result = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "스레드 제목 정리", title: "스레드 제목 정리" });

    const held = await core.read({ kind: "receipt", messageId: openingMessageId(result.ticketId) });
    assert.equal(held?.text, `ticket ${result.ticketId} opened: 스레드 제목 정리`, "no English name, no slug: the bare id");
    assert.equal((await core.read({ kind: "ticket", ticketId: result.ticketId }))?.displayId, result.ticketId);
    assert.equal(messenger.openedThreads[0]!.title, "스레드 제목 정리");
  });
});

test("C17: the held opening line is the English line, byte for byte, whatever language the title is in", OPTIONS, async () => {
  await withPivot({ main: mainThatStartsWork(), executor: createFakeExecutor() }, async ({ core, messenger }) => {
    const trigger = await messenger.emit({ text: "quiet", addressed: false });
    const result = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "tidy up", title: "Tidy up" });
    const held = await core.read({ kind: "receipt", messageId: openingMessageId(result.ticketId) });
    assert.equal(held?.text, `ticket tidy-up-${result.ticketId} opened: Tidy up`, "the one line the core may print, id included");
    assert.equal(held?.status, "pending");
  });
});
