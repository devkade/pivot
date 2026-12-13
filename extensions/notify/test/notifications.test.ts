import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import type { Activity, WebhookRequest } from "@pivot/extension-api";
import { createFakeHostServices, createFakeSourceContext } from "@pivot/extension-api/testing";
import { notifications } from "../src/index.ts";

function fixture() {
  const listeners = new Set<(event: Activity) => void>();
  const context = { ...createFakeSourceContext(), observe(listener: (event: Activity) => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  } };
  const paths: string[] = [];
  const send = {
    async desktop() { throw new Error("private"); },
    async broadcast(_store: unknown, message: string) { paths.push(JSON.parse(message).path); },
  };
  const emit = (event: Activity) => { for (const listener of listeners) listener(event); };
  const services = createFakeHostServices();
  return { context, send, emit, services, paths, listeners };
}

test("default events, duplicate delivery, stop and restart share one durable claim per event", async () => {
  const { context, send, emit, services, paths, listeners } = fixture();
  for (let generation = 0; generation < 2; generation++) {
    const trigger = notifications({ mac: true }, services, send).trigger!;
    const handle = await trigger.start(async () => {}, context);
    for (const kind of ["question", "blocked", "ready", "failed", "faulted", "scheduled"] as const) {
      const event = { version: 1, kind, ticketId: "a/b", id: kind } as const;
      emit(event);
      emit(event);
    }
    await setImmediate();
    await handle?.stop();
    assert.equal(listeners.size, 0);
    assert.deepEqual(paths, Array(5).fill("#/ticket/a%2Fb"));
    if (!generation) {
      assert.equal(trigger.health?.().find((row) => row.key === "macOS")?.status, "degraded");
      assert.doesNotMatch(JSON.stringify(trigger.health?.()), /private/);
    }
  }
});

test("overnight quiet time suppresses delivery, opt-in events run once and release the timer", async () => {
  const { context, send, emit, services, paths } = fixture();
  let hour = 23;
  let timer: (() => void) | undefined;
  const clock = { now: () => Date.UTC(2026, 0, 1, hour), every(_ms: number, fn: () => void) {
    timer = fn;
    return { cancel() { timer = undefined; } };
  } };
  const trigger = notifications({ update: true, scheduled: true, quiet: "22:00-07:00", failed: false }, {
    ...services, clock, availableUpdate: async () => hour === 7 ? "v2" : "v1",
  }, send).trigger!;
  const handle = await trigger.start(async () => {}, context);
  emit({ version: 1, kind: "ready", ticketId: "x", id: "a" });
  await setImmediate();
  hour = 7;
  timer?.();
  await setImmediate();
  timer?.();
  emit({ version: 1, kind: "failed", ticketId: "x", id: "b" });
  emit({ version: 1, kind: "scheduled", id: "c" });
  await setImmediate();
  await handle?.stop();
  assert.equal(timer, undefined);
  assert.deepEqual(paths, ["#/main", "#/main"]);
});

test("only a same-origin device can register and remove a supported subscription, with no private keys in replies", async () => {
  const { context, services } = fixture();
  const api = notifications({}, services);
  const route = api.webhook!.routes[0]!;
  const request: WebhookRequest = { path: route.path, headers: { "x-pivot-device": "1", "sec-fetch-site": "same-origin" }, query: {}, raw: new Uint8Array(), method: "GET" };
  assert.equal((await route.handle(request)).status, 503);
  const handle = await api.trigger!.start(async () => {}, context);
  const key = await route.handle(request);
  assert.deepEqual(Object.keys(key.body as object), ["publicKey"]);
  const keys = { p256dh: createECDH("prime256v1").generateKeys().toString("base64url"), auth: randomBytes(16).toString("base64url") };
  const post = (endpoint: string): WebhookRequest => ({ ...request, method: "POST", raw: Buffer.from(JSON.stringify({ endpoint, keys })) });
  const valid = post("https://fcm.googleapis.com/fcm/send/test");
  assert.equal((await route.handle({ ...valid, headers: {} })).status, 403);
  assert.equal((await route.handle(post("https://127.0.0.1/test"))).status, 400);
  for (let i = 0; i < 2; i++) assert.equal((await route.handle(valid)).status, 200);
  const count = async () => ((await context.store.read("devices"))!.subscriptions as unknown[]).length;
  assert.equal(await count(), 1);
  await route.handle({ ...valid, query: { remove: "1" } });
  assert.equal(await count(), 0);
  await handle?.stop();
  assert.equal((await route.handle(request)).status, 503);
});
