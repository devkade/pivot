// Provider failures reach the person in Console Main and in the messenger without relying on a working model.
//
// #723 announced a 429 or overload only in the messenger's home thread. An Anthropic 403 permission refusal (dev
// telemetry, 2026-12-15: five Main requests, oauth_not_allowed_for_organization) is not a limit: it was not announced
// at all, and the Console's Main view drew nothing for a failed run. These tests script each failure separately in an
// isolated host and read what reached Console Main (the core's entries for `main`) and the messenger.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { PivotEvent, PivotProbe } from "@pivot/core";
import { entryId, threadKey, type Trigger } from "@pivot/extension-api";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createFakeMessenger, waitUntil, within } from "@pivot/extension-api/testing";
import { startPivotHost } from "../src/assemble.ts";

const PROVIDER = "anthropic";
const PERMISSION =
  '403 {"type":"error","error":{"type":"permission_error","message":"OAuth authentication is currently not allowed for this organization (oauth_not_allowed_for_organization)"},"request_id":"req_secret_403"}';
const RATE_LIMITED = '429 {"type":"error","error":{"type":"rate_limit_error","message":"Too many requests"}}';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A message a person sends in the Console's home view: source `user`, thread `user:home`. */
function consoleHome(id: string, text: string): Trigger {
  return { source: { entry: entryId("user") }, triggerId: id, threadKeys: [threadKey("user:home")], author: { id: "user" }, text, addressed: true, receivedAt: 1_000, raw: {} };
}

const providerLine = (text: string): boolean => text.startsWith("Pivot: the model provider ");

async function boot(respond: (attempt: number) => AssistantMessage, options: { readonly messenger?: boolean; readonly gate?: Parameters<typeof startPivotHost>[0]["providerGate"] } = {}) {
  const models = createModels();
  const faux = fauxProvider({ provider: PROVIDER, api: PROVIDER, models: [{ id: "main-1" }] });
  models.setProvider(faux.provider);
  let attempts = 0;
  faux.setResponses(
    Array.from({ length: 200 }, () => () => {
      attempts += 1;
      return respond(attempts);
    }),
  );
  const messenger = createFakeMessenger();
  const events: PivotEvent[] = [];
  let probe!: PivotProbe;
  const useMessenger = options.messenger !== false;
  const dir = await mkdtemp(join(tmpdir(), "pivot-provider-failure-"));
  const host = await startPivotHost({
    models,
    mainModel: { provider: PROVIDER, modelId: "main-1" },
    executorModel: { provider: PROVIDER, modelId: "main-1" },
    openStorage: async () => new MemoryStorage(),
    extensions: useMessenger ? [{ name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) }] : [],
    messengers: useMessenger ? [messenger.name] : [],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    providerGate: options.gate ?? { baseDelayMs: 60, maxDelayMs: 120, releaseSpacingMs: 20, maxHintWaitMs: 60_000, maxWaits: 5, refuseForMs: 2_000 },
    testHooks: { onOpen: (opened) => void (probe = opened) },
    onEvent: (event) => events.push(event),
  });
  const entries = async () => {
    const running = host.current();
    assert.ok(running, "the host is open");
    return (await running.core.entries({ conversation: "main", limit: 200 })).items;
  };
  // Entries come newest first; notices are compared in the order the person reads them.
  const notices = async () => (await entries()).filter((entry) => (entry.kind as string) === "notice").map((entry) => entry.text).reverse();
  const sentNotices = () => messenger.sent.filter((message) => providerLine(message.text)).map((message) => message.text);
  const close = async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  };
  return { host, messenger, events, entries, notices, sentNotices, attempts: () => attempts, probe: () => probe, close };
}

test("a 403 permission refusal reaches Console Main and the messenger once, is not retried, and recovers", { timeout: 20_000 }, async () => {
  let refusal: string | undefined = PERMISSION;
  const world = await boot(() => (refusal ? fauxAssistantMessage([], { stopReason: "error", errorMessage: refusal }) : fauxAssistantMessage([fauxText("answered after access was fixed")])));
  try {
    const core = world.host.current()!.core;
    await core.receive(consoleHome("f1", "first"));
    await within(world.probe().mainIdle(), "the failed Main run to end");
    await waitUntil(async () => (await world.notices()).some((text) => text.includes("refused the request")), "Console Main to show the 403 failure notice", { ms: 4_000 });

    const failures = (await world.notices()).filter((text) => text.includes("refused the request"));
    assert.equal(failures.length, 1, `one failure notice on Console Main: ${JSON.stringify(await world.notices())}`);
    assert.equal(
      failures[0],
      'Pivot: the model provider "anthropic" refused the request: this account or organization does not allow the current sign-in. Affected: Main. Check the provider login or API key in Pi, then send a new message. This request is not retried automatically.',
    );
    for (const raw of ["OAuth", "permission_error", "req_secret_403", "403"]) {
      assert.ok(!failures[0]!.includes(raw), `the notice is sanitized: no ${raw}`);
    }
    assert.equal(world.attempts(), 1, "a 403 is not retried or waited out like a 429");
    assert.deepEqual(world.sentNotices(), failures, "the same sanitized notice reaches the messenger home");
    assert.equal(world.events.filter((event) => (event.kind as string) === "provider-failed").length, 1);

    // Another message while the same refusal lasts gets no second notice.
    await core.receive(consoleHome("f2", "second"));
    await within(world.probe().mainIdle(), "the second failed Main run to end");
    await waitUntil(() => world.attempts() >= 2, "the second provider attempt");
    assert.equal((await world.notices()).filter((text) => text.includes("refused the request")).length, 1, "the failure episode is announced once");
    assert.equal(world.sentNotices().length, 1, "no second messenger notice for the same episode");

    // An unrelated error ends the request but does not confirm that the provider can answer again.
    refusal = "400 invalid request";
    await core.receive(consoleHome("other", "another attempt"));
    await within(world.probe().mainIdle(), "the unrelated failure to settle");
    assert.deepEqual(await world.notices(), failures);
    assert.deepEqual(world.sentNotices(), failures);

    refusal = undefined;
    await core.receive(consoleHome("f3", "third"));
    await waitUntil(async () => (await world.entries()).some((entry) => entry.kind === "assistant" && entry.text === "answered after access was fixed"), "the next answer", { ms: 5_000 });
    await waitUntil(async () => (await world.notices()).some((text) => text.includes("is answering again")), "the recovery notice in Console Main", { ms: 4_000 });
    await waitUntil(() => world.sentNotices().some((text) => text.includes("is answering again")), "the recovery notice in the messenger", { ms: 4_000 });
    assert.deepEqual(await world.notices(), [...failures, `Pivot: the model provider "${PROVIDER}" is answering again. Work that was waiting continues.`]);
    assert.equal(world.sentNotices().length, 2, "one failure notice and one recovery notice");
    assert.equal(world.events.filter((event) => (event.kind as string) === "provider-recovered").length, 1);
    const rendered = (await world.entries()).map((entry) => entry.text).join("\n");
    assert.ok(!rendered.includes("OAuth authentication") && !rendered.includes("req_secret_403"), "the raw provider error never renders in Console Main");
  } finally {
    await world.close();
  }
});

test("a 429 notice with the next try reaches Console Main and the messenger before recovery", { timeout: 20_000 }, async () => {
  let limited = true;
  const world = await boot(() => (limited ? fauxAssistantMessage([], { stopReason: "error", errorMessage: RATE_LIMITED }) : fauxAssistantMessage([fauxText("answered after the limit")])));
  try {
    const core = world.host.current()!.core;
    const live: string[] = [];
    const watch = await core.watchEntries({ conversation: "main" }, (batch) => {
      for (const entry of batch) if ((entry.kind as string) === "notice") live.push(entry.text);
    });
    await core.receive(consoleHome("r1", "while limited"));
    await waitUntil(() => world.sentNotices().some((text) => text.includes("rate-limited")), "the limited notice in the messenger", { ms: 4_000 });
    await waitUntil(async () => (await world.notices()).some((text) => text.includes("rate-limited")), "the limited notice in Console Main", { ms: 4_000 });
    await waitUntil(() => live.some((text) => text.includes("rate-limited")), "the limited notice on Console Main's live follow", { ms: 4_000 });
    assert.equal(limited, true, "the notice reaches the person while the provider is still refusing");
    const limitedNotice = (await world.notices()).find((text) => text.includes("rate-limited"))!;
    assert.match(limitedNotice, /^Pivot: the model provider "anthropic" is rate-limited\. Affected: Main\. The next try is at \d\d:\d\d\. Waiting work resumes then; nothing is lost\.$/);
    assert.ok(!limitedNotice.includes("Too many requests"), "never the provider's own error text");
    assert.equal(world.attempts(), 1, "the first 429 has not recovered yet");

    // The gate probes again while the provider still answers 429; still one notice on both surfaces.
    await waitUntil(() => world.attempts() >= 2, "the gate probe", { ms: 4_000 });
    assert.equal(limited, true);
    assert.equal((await world.notices()).filter((text) => text.includes("rate-limited")).length, 1, "one notice per limit episode");
    assert.equal(world.sentNotices().filter((text) => text.includes("rate-limited")).length, 1);

    limited = false;
    await waitUntil(async () => (await world.notices()).some((text) => text.includes("is answering again")), "the recovery notice in Console Main", { ms: 5_000 });
    await waitUntil(() => world.sentNotices().some((text) => text.includes("is answering again")), "the recovery notice in the messenger", { ms: 4_000 });
    await waitUntil(async () => (await world.entries()).some((entry) => entry.kind === "assistant" && entry.text === "answered after the limit"), "the answer after the limit", { ms: 5_000 });
    assert.deepEqual(await world.notices(), [limitedNotice, `Pivot: the model provider "${PROVIDER}" is answering again. Work that was waiting continues.`]);
    assert.equal(world.sentNotices().length, 2, "one limited notice and one recovery notice");
    assert.equal(world.events.filter((event) => (event.kind as string) === "provider-limited").length, 1);
    assert.equal(world.events.filter((event) => (event.kind as string) === "provider-recovered").length, 1);
    assert.ok(live.some((text) => text.includes("is answering again")), "the recovery notice reached Console Main's live follow too");
    await watch.stop();
    await watch.closed;
  } finally {
    await world.close();
  }
});

test("a 429 notice reaches Console Main with no messenger configured", { timeout: 15_000 }, async () => {
  let limited = true;
  const world = await boot(() => (limited ? fauxAssistantMessage([], { stopReason: "error", errorMessage: RATE_LIMITED }) : fauxAssistantMessage([fauxText("answered")])), { messenger: false });
  try {
    const core = world.host.current()!.core;
    await core.receive(consoleHome("m1", "limited without a messenger"));
    await waitUntil(async () => (await world.notices()).some((text) => text.includes("rate-limited")), "the limited notice in Console Main", { ms: 4_000 });
    assert.equal(limited, true, "the Console notice does not depend on a messenger or on the model answering");
    const limitedNotice = (await world.notices()).find((text) => text.includes("rate-limited"))!;
    assert.match(limitedNotice, /The next try is at \d\d:\d\d\./);
    limited = false;
    await sleep(10);
  } finally {
    await world.close();
  }
});
