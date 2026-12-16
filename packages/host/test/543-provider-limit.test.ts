// #543: a provider that answers 429 to Main and to two Tickets at once. One shared backoff per provider holds every
// conversation until the window opens; the person is told once and once more on recovery; the queued Main messages
// and the Tickets finish afterwards, with nothing lost. An isolated host (temp SQLite, fake messenger, built-in
// Executor) with a scripted provider.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { PivotEvent } from "@pivot/core";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createFakeMessenger, within } from "@pivot/extension-api/testing";
import { startPivotHost } from "../src/assemble.ts";

const PROVIDER = "mock-provider";
const RATE_LIMITED = '429 {"type":"error","error":{"type":"rate_limit_error","message":"Too many requests"}}';

function lastText(message: Message): { role: string; text: string } {
  const content = message.content as string | { type: string; text?: string }[];
  return {
    role: message.role,
    text: typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join(""),
  };
}

const say = (text: string) => fauxAssistantMessage([fauxText(text)]);
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const REPORT = /^\[report ticket (\S+)\] state: \w+; reply in thread (\S+)\n(?:reportRef=\S+ threadKey=\S+\n)?([^\n]*)/;
const OPENED = /^(?:ticket \S+ created; its thread is (\S+);|\[ticket \S+ created from \S+; its thread is (\S+)\])/;

// Main and the two Executor conversations, scripted to the shape the core's tools expect.
function mainReply(last: { role: string; text: string }) {
  const report = REPORT.exec(last.text);
  if (report) return call("reply", { threadKey: report[2]!, text: report[3]! });
  const opened = OPENED.exec(last.text);
  if (opened) return call("reply", { threadKey: (opened[1] ?? opened[2])!, text: "started on it" });
  if (last.text.startsWith("[trigger ")) {
    const thread = / in thread (\S+)/.exec(last.text)?.[1] ?? "fake:channel";
    const body = last.text.trimEnd().split("\n").at(-1) ?? "";
    if (body.startsWith("please write")) return call("create_ticket", { triggerRef: /^\[trigger (\S+)\]/.exec(last.text)?.[1] ?? "", brief: body });
    return call("reply", { threadKey: thread, text: `answer to ${body}` });
  }
  return say("");
}

test("a 429 shared by Main and two Tickets waits out one window, tells the person twice, and finishes everything", { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-543-"));
  const messenger = createFakeMessenger();
  const events: PivotEvent[] = [];
  const models = createModels();
  const faux = fauxProvider({ provider: PROVIDER, api: PROVIDER, models: [{ id: "main-1" }, { id: "exec-1" }] });
  models.setProvider(faux.provider);
  let limited = false;
  const startedExec = { count: 0 };
  const attempts: { at: number; model: string; limited: boolean }[] = [];
  const factory = async (context: { readonly messages: readonly Message[] }, _options: unknown, _state: unknown, model: { readonly id: string }) => {
    const startedAt = Date.now();
    const last = lastText(context.messages.at(-1) as Message);
    if (model.id === "exec-1") {
      startedExec.count += 1;
      // Both Tickets' first requests are in flight before the window closes, so the three conversations meet the 429
      // together.
      if (startedExec.count <= 2) await hold.promise;
      attempts.push({ at: startedAt, model: model.id, limited });
      if (limited) return fauxAssistantMessage([], { stopReason: "error", errorMessage: RATE_LIMITED });
      if (last.role === "toolResult") return say("finished");
      return call("report", { state: "ready", text: "hello.txt written", evidence: "checked" });
    }
    attempts.push({ at: startedAt, model: model.id, limited });
    if (limited) return fauxAssistantMessage([], { stopReason: "error", errorMessage: RATE_LIMITED });
    return mainReply(last);
  };
  const hold = (() => {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  })();
  faux.setResponses(Array.from({ length: 400 }, () => factory));

  const host = await startPivotHost({
    models,
    mainModel: { provider: PROVIDER, modelId: "main-1" },
    executorModel: { provider: PROVIDER, modelId: "exec-1" },
    openStorage: () => openNodeSqliteStorage(join(dir, "pivot.sqlite")),
    extensions: [{ name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) }],
    messengers: [messenger.name],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    providerGate: { baseDelayMs: 100, maxDelayMs: 200, releaseSpacingMs: 40, maxHintWaitMs: 60_000, maxWaits: 10, refuseForMs: 2_000 },
    onEvent: (event) => events.push(event),
  });
  try {
    await messenger.emit({ text: "please write hello.txt" });
    await messenger.emit({ text: "please write second.txt" });
    await within(
      (async () => {
        while (events.filter((event) => event.kind === "ticket-opened").length < 2) await sleep(10);
      })(),
      "two Tickets to open",
    );
    // Both Tickets' Executors start and hold their first model request; wait until both are in flight.
    await within(
      (async () => {
        while (startedExec.count < 2) await sleep(10);
      })(),
      "both Executors to reach the provider",
    );

    limited = true;
    hold.resolve();
    await sleep(40);
    // Two more questions arrive while the provider is refusing: both wait in Main's inbox until the window opens.
    await messenger.emit({ text: "third question" });
    await messenger.emit({ text: "fourth question" });
    const limitedAt = Date.now();
    await sleep(450);
    limited = false;

    await within(
      (async () => {
        for (;;) {
          const finished = events.filter((event) => event.kind === "ticket-finished" && event.outcome === "completed").length;
          const sent = messenger.sent.map((message) => message.text);
          if (finished === 2 && sent.includes("answer to third question") && sent.includes("answer to fourth question")) return;
          await sleep(20);
        }
      })(),
      "both Tickets and the queued questions to finish after recovery",
    );
    const finished = events.filter((event) => event.kind === "ticket-finished");
    assert.deepEqual(finished.map((event) => (event.kind === "ticket-finished" ? event.outcome : "")), ["completed", "completed"]);

    // The person is told once when the provider stops and once when it answers again, in the home thread.
    const notices = messenger.sent.filter((message) => message.text.startsWith("Pivot: the model provider"));
    assert.equal(notices.length, 2);
    assert.match(notices[0]!.text, /^Pivot: the model provider "mock-provider" is rate-limited\. Affected: a Ticket\. The next try is at \d\d:\d\d\. Waiting work resumes then; nothing is lost\.$/);
    assert.match(notices[1]!.text, /^Pivot: the model provider "mock-provider" is answering again\. Work that was waiting continues\.$/);
    assert.ok(messenger.posts(messenger.channel).some((post) => post.text === notices[0]!.text), "the notice reached the home thread");
    assert.equal(events.filter((event) => event.kind === "provider-limited").length, 1);
    assert.equal(events.filter((event) => event.kind === "provider-recovered").length, 1);

    // One window for the provider: after the two requests already in flight failed, the gate sent one probe per wait
    // (at least the base delay apart), not one retry per conversation, and Main's queued messages waited on it too.
    assert.ok(limitedAt > 0);
    const limitedTimes = attempts.filter((attempt) => attempt.limited).map((attempt) => attempt.at).sort();
    assert.ok(limitedTimes.length >= 2);
    const probes = limitedTimes.filter((at) => at > limitedTimes[0]! + 50);
    assert.ok(probes.length >= 1, "the gate probed the window at least once");
    assert.ok(limitedTimes.length <= 6, `expected a few probes, saw ${limitedTimes.length} limited attempts: ${JSON.stringify(limitedTimes.map((at) => at - limitedTimes[0]!))}`);
    for (let i = 1; i < probes.length; i += 1) {
      assert.ok(probes[i]! - probes[i - 1]! >= 80, `probes were spaced by the gate: ${JSON.stringify(probes.map((at) => at - limitedTimes[0]!))}`);
    }
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});
