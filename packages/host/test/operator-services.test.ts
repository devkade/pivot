import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { ConversationEntry, PivotProbe } from "@pivot/core";
import { startPivotHost } from "../src/assemble.ts";
import { connectOperator, OperatorCallError, type OperatorClient } from "../src/operator/client.ts";
import { call, fauxModels, observedTelemetry, parseTrigger, say, scripted, withTimeout } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const REPORT = /^\[report ticket (\S+)\] state: \w+; answer in plain text in this conversation\n([^\n]*)/;
const RESULT = "hello.txt written";

function countingStorage(base: Storage) {
  const commits: string[][] = [];
  const storage = new Proxy(base, {
    get(target, property) {
      if (property === "commit") {
        return (batches: readonly (readonly { type: string }[])[], receive: never, context: never) => {
          commits.push(batches.flat().map((write) => write.type));
          return target.commit(batches as never, receive, context);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as Storage;
  return { storage, commits };
}

class Feed {
  readonly entries: ConversationEntry[] = [];
  readonly #waiters: { predicate: (entry: ConversationEntry) => boolean; resolve: (entry: ConversationEntry) => void }[] = [];

  push = (update: unknown): void => {
    for (const entry of (update as { entries: ConversationEntry[] }).entries) {
      this.entries.push(entry);
      for (const waiter of [...this.#waiters]) {
        if (waiter.predicate(entry)) {
          this.#waiters.splice(this.#waiters.indexOf(waiter), 1);
          waiter.resolve(entry);
        }
      }
    }
  };

  until(predicate: (entry: ConversationEntry) => boolean, what: string): Promise<ConversationEntry> {
    const seen = this.entries.find(predicate);
    if (seen) return Promise.resolve(seen);
    return withTimeout(new Promise<ConversationEntry>((resolve) => this.#waiters.push({ predicate, resolve })), what);
  }
}

async function withOperator(
  body: (ctx: { client: OperatorClient; commits: string[][]; probe: PivotProbe; mainCalls: () => number; telemetry: ReturnType<typeof observedTelemetry> }) => Promise<void>,
  options: { readonly reasoning?: boolean } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "pivot-ops-"));
  const main = scripted((last) => {
    if (last.role === "toolResult") return say("started");
    const trigger = parseTrigger(last.text);
    if (trigger && last.text.includes("write hello.txt")) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" });
    const report = REPORT.exec(last.text);
    if (report) return say(`The result: ${report[2]}`);
    return say("ok");
  });
  const exec = scripted((last) => (last.role === "toolResult" ? say("finished") : call("report", { state: "ready", text: RESULT, evidence: "cat hello.txt printed hi" })));
  const telemetry = observedTelemetry();
  const { storage, commits } = countingStorage(new MemoryStorage());
  let probe: PivotProbe | undefined;
  const host = await startPivotHost({
    ...fauxModels(main, exec, options),
    openStorage: async () => storage,
    telemetry,
    extensions: [],
    messengers: [],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    operator: { socketPath: join(dir, "operator.sock"), instance: "test-instance" },
    testHooks: {
      onOpen(opened) {
        probe = opened;
      },
    },
  });
  const client = await connectOperator(join(dir, "operator.sock"));
  try {
    await body({ client, commits, probe: probe!, mainCalls: () => main.calls.length, telemetry });
  } finally {
    await client.close();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const codeOf = async (promise: Promise<unknown>): Promise<string | undefined> => promise.then(() => undefined, (error) => (error instanceof OperatorCallError ? error.code : String(error)));

test("say starts a Ticket on the built-in Executor and follow shows Main's plain-text answer; every read makes no write commit", OPTIONS, async () => {
  await withOperator(async ({ client, commits, probe, telemetry }) => {
    const feed = new Feed();
    await client.subscribe("chat", "follow", { conversation: "main" }, feed.push);

    const said = await client.call<{ result: string; disposition: { kind: string; started: string[] } }>("chat", "say", { text: "please write hello.txt", clientMessageId: "m1" });
    assert.equal(said.result, "accepted");
    assert.equal(said.disposition.kind, "main-session");

    await feed.until((entry) => entry.kind === "trigger" && entry.text === "please write hello.txt", "Main's trigger entry");
    const answer = await feed.until((entry) => entry.kind === "assistant" && entry.text === `The result: ${RESULT}`, "Main's answer in text");
    assert.ok(feed.entries.some((entry) => entry.kind === "tool_call" && entry.tool === "create_ticket"));
    assert.ok(feed.entries.some((entry) => entry.kind === "report"));
    assert.ok(feed.entries.indexOf(answer) > feed.entries.findIndex((entry) => entry.kind === "report"), "the answer follows the report");

    await telemetry.waitEnded("pivot.ticket");
    await probe.mainIdle();

    const list = await client.call<{ items: { ticketId: string; status: string }[]; total: number }>("tickets", "list", {});
    assert.equal(list.total, 1);
    assert.equal(list.items[0]!.status, "completed");
    const ticketId = list.items[0]!.ticketId;

    const before = commits.length;
    const view = await client.call<{ ticketId: string; outcome?: { text: string } }>("tickets", "get", { ticketId });
    assert.equal(view.outcome?.text, RESULT);
    assert.equal((await client.call<{ total: number }>("tickets", "list", { status: ["completed"] })).total, 1);
    assert.equal((await client.call<{ total: number }>("tickets", "list", { status: "working" })).total, 0);
    const inspected = await client.call<{ items: unknown[]; counts: Record<string, number> }>("tasks", "inspect", {});
    assert.deepEqual(inspected.items, [], "no Ticket is open");
    assert.equal(inspected.counts.completed, 1);
    assert.ok(Array.isArray((await client.call<{ entries: unknown[] }>("health", "read", {})).entries));
    const main = await client.call<{ items: ConversationEntry[]; next?: string }>("chat", "history", { conversation: "main", limit: 3 });
    assert.equal(main.items.length, 3);
    assert.ok(main.next !== undefined);
    const older = await client.call<{ items: ConversationEntry[] }>("chat", "history", { conversation: "main", limit: 3, before: main.next });
    assert.ok(older.items.length > 0 && Number(older.items[0]!.id.split(".")[0]) < Number(main.items.at(-1)!.id.split(".")[0]), "the next page is older");
    const executor = await client.call<{ items: ConversationEntry[] }>("chat", "history", { conversation: { ticketId } });
    assert.ok(executor.items.some((entry) => entry.kind === "tool_call" && entry.tool === "report"));
    const side = await client.subscribe("chat", "follow", { conversation: { ticketId }, after: "0" }, () => undefined);
    await side.cancel();
    assert.equal(commits.length, before, "no read, history or follow reached the storage");
  });
});

test("saying the same clientMessageId again changes nothing; a follow-up names the Ticket", OPTIONS, async () => {
  await withOperator(async ({ client, probe, mainCalls, telemetry }) => {
    const feed = new Feed();
    await client.subscribe("chat", "follow", { conversation: "main" }, feed.push);
    const first = await client.call<{ result: string; disposition: unknown }>("chat", "say", { text: "please write hello.txt", clientMessageId: "m1" });
    await feed.until((entry) => entry.kind === "assistant" && entry.text.startsWith("The result:"), "Main's answer");
    await telemetry.waitEnded("pivot.ticket");
    await probe.mainIdle();

    const calls = mainCalls();
    const seen = feed.entries.length;
    const again = await client.call<{ result: string; disposition: { kind: string; started: string[] } }>("chat", "say", { text: "please write hello.txt", clientMessageId: "m1" });
    await probe.mainIdle();
    assert.equal(again.result, "duplicate");
    assert.equal(again.disposition.kind, "main-session");
    assert.equal(again.disposition.started.length, 1, "the Disposition on record now names the Ticket");
    assert.notEqual(first.result, again.result);
    assert.equal((await client.call<{ total: number }>("tickets", "list", {})).total, 1, "still one Ticket");
    assert.equal(mainCalls(), calls, "Main was not asked again");
    assert.equal(feed.entries.length, seen, "the conversation did not grow");

    const ticketId = again.disposition.started[0]!;
    const followUp = await client.call<{ result: string; disposition: { candidates: string[] } }>("chat", "say", { text: "and one more thing", clientMessageId: "m2", ticketId });
    assert.equal(followUp.result, "accepted");
    assert.deepEqual(followUp.disposition.candidates, [ticketId], "the Ticket's core-made thread finds the Ticket");
    await feed.until((entry) => entry.kind === "assistant" && entry.text === "ok", "Main's answer to the follow-up");
  });
});

test("services refuse bad input and unknown names", OPTIONS, async () => {
  await withOperator(async ({ client }) => {
    assert.equal(await codeOf(client.call("chat", "say", { text: "", clientMessageId: "x" })), "invalid_input");
    assert.equal(await codeOf(client.call("chat", "say", { text: "hi" })), "invalid_input");
    assert.equal(await codeOf(client.call("chat", "say", { text: "hi", clientMessageId: "x", ticketId: "nope" })), "unknown_ticket");
    assert.equal(await codeOf(client.call("chat", "history", { conversation: "other" })), "invalid_input");
    assert.equal(await codeOf(client.call("chat", "history", { conversation: "main", limit: 1000 })), "invalid_input");
    assert.equal(await codeOf(client.call("chat", "history", { conversation: { ticketId: "nope" } })), "unknown_ticket");
    assert.equal(await codeOf(client.call("tickets", "get", { ticketId: "nope" })), "unknown_ticket");
    assert.equal(await codeOf(client.subscribe("chat", "follow", { conversation: { ticketId: "nope" } }, () => undefined)), "unknown_ticket");
    assert.equal(await codeOf(client.call("chat", "write", {})), "unknown_member");
    assert.equal(await codeOf(client.call("files", "read", {})), "unknown_service");
  });
});

test("chat.deliver types into a Ticket's Executor: a resumed Ticket runs it, and Main reads a system note", OPTIONS, async () => {
  await withOperator(async ({ client, probe, mainCalls, telemetry }) => {
    const feed = new Feed();
    await client.subscribe("chat", "follow", { conversation: "main" }, feed.push);
    await client.call("chat", "say", { text: "please write hello.txt", clientMessageId: "m1" });
    await feed.until((entry) => entry.kind === "assistant" && entry.text.startsWith("The result:"), "Main's answer");
    await telemetry.waitEnded("pivot.ticket");
    await probe.mainIdle();
    const list = await client.call<{ items: { ticketId: string }[] }>("tickets", "list", {});
    const ticketId = list.items[0]!.ticketId;

    const executor = new Feed();
    await client.subscribe("chat", "follow", { conversation: { ticketId } }, executor.push);

    const calls = mainCalls();
    const delivered = await client.call<{ result: string; delivery: string; ticketId: string; status: string; disposition: { kind: string; ticketId: string } }>("chat", "deliver", {
      ticketId,
      text: "and write bye.txt",
      clientMessageId: "d1",
    });
    assert.equal(delivered.result, "accepted");
    assert.equal(delivered.delivery, "resumed", "the Ticket had ended, so this resumes it");
    assert.equal(delivered.ticketId, ticketId);
    assert.deepEqual(delivered.disposition, { kind: "ticket", ticketId });
    assert.ok(typeof delivered.status === "string" && delivered.status.length > 0, "the Ticket's status after the call");

    const typed = await executor.until((entry) => entry.kind === "trigger" && entry.text.includes("and write bye.txt"), "the Executor's input");
    assert.ok(typed.text.includes("wrote in thread"), "it arrives as the core's own delivery, not as a brief");
    const note = await feed.until((entry) => entry.kind === "system" && entry.text.includes(`ticket ${ticketId} took it`), "Main's note");
    assert.ok(note.text.startsWith("[trigger operator:test-instance:d1]"), "Main reads a system line naming the Trigger");
    assert.equal(mainCalls(), calls, "Main's conversation grew and it was still not asked to speak");

    const again = await client.call<{ result: string; delivery: string }>("chat", "deliver", { ticketId, text: "and write bye.txt", clientMessageId: "d1" });
    assert.equal(again.result, "duplicate");
    assert.equal(again.delivery, "resumed", "the recorded delivery answers a repeat");
    assert.equal(await codeOf(client.call("chat", "deliver", { ticketId: "nope", text: "hi", clientMessageId: "d2" })), "unknown_ticket");
    assert.equal(await codeOf(client.call("chat", "deliver", { ticketId, text: "", clientMessageId: "d3" })), "invalid_input");
  });
});

test("agent.configure clamps the level to the model, and the catalogue offers what a picker can choose", OPTIONS, async () => {
  await withOperator(
    async ({ client }) => {
      const catalogue = await client.call<{ items: { provider: string; model: string; contextWindow: number; thinkingLevels: string[]; cost: { input: number; output: number } }[] }>("agent", "catalogue", {});
      const byName = new Map(catalogue.items.map((item) => [`${item.provider}/${item.model}`, item]));
      assert.ok(byName.has("faux-main/main-1") && byName.has("faux-exec/exec-1"), "every model with a credential is offered");
      assert.deepEqual(byName.get("faux-main/main-1")!.thinkingLevels, ["off", "minimal", "low", "medium", "high"], "the levels this model takes");
      assert.ok(byName.get("faux-main/main-1")!.contextWindow > 0);
      assert.deepEqual(byName.get("faux-main/main-1")!.cost, { input: 3, output: 15 }, "a model that has a price carries it, per million tokens");
      assert.deepEqual(byName.get("faux-exec/exec-1")!.cost, { input: 0, output: 0 }, "a model with no price set still carries the field, at zero");

      assert.deepEqual(await client.call("agent", "settings", { conversation: "main" }), { model: { provider: "faux-main", model: "main-1" }, thinkingLevel: "medium" });
      assert.deepEqual(
        await client.call("agent", "configure", { conversation: "main", thinkingLevel: "xhigh" }),
        { model: { provider: "faux-main", model: "main-1" }, thinkingLevel: "high" },
        "a level this model does not take is clamped to the nearest one it does",
      );
      assert.deepEqual(
        await client.call("agent", "configure", { conversation: "main", model: { provider: "faux-exec", model: "exec-1" }, thinkingLevel: "minimal" }),
        { model: { provider: "faux-exec", model: "exec-1" }, thinkingLevel: "minimal" },
        "a level the model takes is kept as asked",
      );
      assert.deepEqual(await client.call("agent", "settings", { conversation: "main" }), { model: { provider: "faux-exec", model: "exec-1" }, thinkingLevel: "minimal" });

      assert.equal(await codeOf(client.call("agent", "configure", { conversation: "main", model: { provider: "faux-main", model: "nope" } })), "invalid_input");
      assert.equal(await codeOf(client.call("agent", "configure", { conversation: "main", thinkingLevel: "loud" })), "invalid_input");
      assert.equal(await codeOf(client.call("agent", "configure", { conversation: "other" })), "invalid_input");
      assert.equal(await codeOf(client.call("agent", "settings", { conversation: { ticketId: "nope" } })), "unknown_ticket");
    },
    { reasoning: true },
  );
});
