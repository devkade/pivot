// #545: with `models.cacheKeeper` on, the host builds the provider limit gate itself — the keeper asks it without
// waiting (`tryBegin`) — and the core keeps that instance and adds its notice listener. An isolated host, a faux provider
// that answers 429 once: the notice reaches the person through the gate the host built, and the reply still arrives.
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
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function lastText(message: Message): { role: string; text: string } {
  const content = message.content as string | { type: string; text?: string }[];
  return {
    role: message.role,
    text: typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join(""),
  };
}

test("with the cache keeper on, the gate the host built is the gate the core uses: one 429 is announced and the answer still arrives", { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-545-"));
  const messenger = createFakeMessenger();
  const events: PivotEvent[] = [];
  const models = createModels();
  const faux = fauxProvider({ provider: PROVIDER, api: PROVIDER, models: [{ id: "main-1" }] });
  models.setProvider(faux.provider);
  let limited = true;
  faux.setResponses(
    Array.from({ length: 50 }, () => (context: { readonly messages: readonly Message[] }) => {
      const last = lastText(context.messages.at(-1) as Message);
      if (limited) {
        limited = false;
        return fauxAssistantMessage([], { stopReason: "error", errorMessage: RATE_LIMITED });
      }
      if (last.role === "toolResult") return fauxAssistantMessage([fauxText("")]);
      const thread = / in thread (\S+)/.exec(last.text)?.[1] ?? "fake:channel";
      return fauxAssistantMessage([fauxToolCall("reply", { threadKey: thread, text: "answer after the limit" })], { stopReason: "toolUse" });
    }),
  );
  const host = await startPivotHost({
    models,
    cacheKeeper: true,
    cacheKeeperTimings: { warmDelayMs: 5_000 },
    mainModel: { provider: PROVIDER, modelId: "main-1" },
    executorModel: { provider: PROVIDER, modelId: "main-1" },
    openStorage: () => openNodeSqliteStorage(join(dir, "pivot.sqlite")),
    extensions: [{ name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) }],
    messengers: [messenger.name],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    providerGate: { baseDelayMs: 50, maxDelayMs: 100, releaseSpacingMs: 20, maxHintWaitMs: 60_000, maxWaits: 10, refuseForMs: 2_000 },
    onEvent: (event) => events.push(event),
  });
  try {
    await messenger.emit({ text: "hello" });
    await within(
      (async () => {
        while (!messenger.sent.some((message) => message.text === "answer after the limit")) await sleep(10);
      })(),
      "the answer after the limit",
    );
    // The notice only exists if the gate the host built is in the request path and the core installed its listener on it.
    assert.equal(events.filter((event) => event.kind === "provider-limited").length, 1);
    assert.equal(events.filter((event) => event.kind === "provider-recovered").length, 1);
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});
