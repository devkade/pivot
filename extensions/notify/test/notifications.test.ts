import assert from "node:assert/strict";
import { createECDH, createHash, randomBytes } from "node:crypto";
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

async function enroll(api: ReturnType<typeof notifications>, name = "test") {
  const route = api.webhook!.routes[0]!;
  const keys = { p256dh: createECDH("prime256v1").generateKeys().toString("base64url"), auth: randomBytes(16).toString("base64url") };
  const reply = await route.handle({
    path: route.path, method: "POST", query: {}, headers: { "x-pivot-device": "1", "sec-fetch-site": "same-origin" },
    raw: Buffer.from(JSON.stringify({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys })),
  });
  assert.equal(reply.status, 200);
}

test("bounded claims leave space for enrollment and new delivery after turnover and reopen", async () => {
  const { context, send, emit, services, paths } = fixture();
  const api = notifications({}, services, send);
  const handle = await api.trigger!.start(async () => {}, context);
  const report = (id: string) => emit({ version: 1, kind: "ready", ticketId: id, id });
  report("no-device");
  await setImmediate();
  assert.deepEqual(context.stored.keys, []);
  await enroll(api);
  // Exercise one bucket past capacity, while all other buckets are full too.
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  for (const prefix of alphabet) {
    await context.store.commit(`sent-${prefix}`, () => ({ version: 1, tags: Array.from({ length: 128 }, (_, i) => prefix + String(i).padStart(21, "0")) }));
  }
  let last = "";
  for (let i = 0, sent = 0; sent < 130; i++) {
    const id = String(i);
    if (!createHash("sha256").update(JSON.stringify(["ready", id])).digest("base64url").startsWith("A")) continue;
    report(id);
    last = id;
    sent++;
  }
  await setImmediate();
  assert.equal(paths.length, 130);
  assert.equal(((await context.store.read("sent-A"))!.tags as string[]).length, 128);
  await enroll(api, "another");
  await handle?.stop();
  const reopened = await notifications({}, services, send).trigger!.start(async () => {}, context);
  report(last);
  report("new");
  await setImmediate();
  assert.equal(paths.length, 131);
  assert.equal(paths.at(-1), "#/ticket/new");
  await reopened?.stop();
});

test("default events, duplicate delivery, stop and restart share one durable claim per event", async () => {
  const { context, send, emit, services, paths, listeners } = fixture();
  for (let generation = 0; generation < 2; generation++) {
    const api = notifications({ mac: true }, services, send);
    const trigger = api.trigger!;
    const handle = await trigger.start(async () => {}, context);
    await enroll(api);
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
  const api = notifications({ update: true, scheduled: true, quiet: "22:00-07:00", failed: false }, {
    ...services, clock, availableUpdate: async () => hour === 7 ? "v2" : "v1",
  }, send);
  const handle = await api.trigger!.start(async () => {}, context);
  await enroll(api);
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
  const count = async () => ((await context.store.read("devices"))!.subscriptions as unknown[]).length;
  const check = (auth = keys.auth) => route.handle({ ...valid, query: { check: "1" },
    raw: Buffer.from(JSON.stringify({ subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/test", keys: { ...keys, auth } } })),
  });
  assert.deepEqual((await check()).body, { registered: false });
  assert.equal(await count(), 0);
  for (let i = 0; i < 2; i++) assert.equal((await route.handle(valid)).status, 200);
  assert.deepEqual((await check()).body, { registered: true });
  assert.deepEqual((await check(randomBytes(16).toString("base64url"))).body, { registered: false });
  assert.equal(await count(), 1);
  await route.handle({ ...valid, query: { remove: "1" } });
  assert.deepEqual((await check()).body, { registered: false });
  assert.equal(await count(), 0);
  await handle?.stop();
  assert.equal((await route.handle(request)).status, 503);
});
