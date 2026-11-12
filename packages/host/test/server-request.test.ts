import assert from "node:assert/strict";
import { test } from "node:test";
import { entryId, type WebhookAPI } from "@pivot/extension-api";
import { BOUNDS, parseCall, parseRequest, statusOf } from "../src/server/request.ts";
import { mountWebhooks, WebhookMountError, webhookUrlOf } from "../src/server/webhooks.ts";
import { formatStatus } from "../src/status.ts";
import type { PivotStatus } from "@pivot/core";

const get = (path: string, query = ""): ReturnType<typeof parseRequest> => parseRequest({ method: "GET", path, query: new URLSearchParams(query) });
const post = (path: string, body: unknown): ReturnType<typeof parseRequest> => parseRequest({ method: "POST", path, query: new URLSearchParams(), body });

test("parseRequest: the routes a person has, and the bounds on each", () => {
  assert.deepEqual(get("/api/health"), { ok: true, request: { kind: "health" } });
  assert.deepEqual(get("/api/tickets/t-1"), { ok: true, request: { kind: "ticket", ticketId: "t-1" } });
  assert.deepEqual(get("/api/history", "conversation=main&limit=3"), { ok: true, request: { kind: "history", conversation: "main", limit: 3 } });
  assert.deepEqual(get("/api/follow", "conversation=t-1"), { ok: true, request: { kind: "follow", conversation: { ticketId: "t-1" } } });

  const tooBig = get("/api/history", `conversation=main&limit=${BOUNDS.history + 1}`);
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.ok === false && tooBig.error.code, "invalid_input");
  assert.equal(get("/api/history").ok, false, "a history with no conversation");

  const say = post("/api/say", { text: "x".repeat(BOUNDS.text + 1), clientMessageId: "m1" });
  assert.equal(say.ok === false && say.error.code, "invalid_input", "text past its bound");
  assert.deepEqual(post("/api/say", { text: "hi", clientMessageId: "m1" }), { ok: true, request: { kind: "say", text: "hi", clientMessageId: "m1" } });

  // A GET outside /api/ is an asset request; the allowlist, not the parser, decides whether that file exists.
  assert.deepEqual(get("/app.js"), { ok: true, request: { kind: "asset", name: "app.js" } });
  const nested = get("/static/../secret");
  assert.equal(nested.ok === false && nested.error.code, "not_found", "an asset name never holds a path");
  assert.equal(post("/api/health", {}).ok, false, "a read route does not take a POST");
});

test("parseCall: the socket's members land on the same Request union", () => {
  assert.deepEqual(parseCall("chat.say", { text: "hi", clientMessageId: "m1" }), { ok: true, request: { kind: "say", text: "hi", clientMessageId: "m1" } });
  assert.deepEqual(parseCall("chat.history", { conversation: { ticketId: "t-1" } }), { ok: true, request: { kind: "history", conversation: { ticketId: "t-1" }, limit: 20 } });
  assert.deepEqual(parseCall("agent.catalogue", {}), { ok: true, request: { kind: "agents" } });
  const unknown = parseCall("chat.write", {});
  assert.equal(unknown.ok === false && unknown.error.code, "not_found");
  const bad = parseCall("chat.history", { conversation: "other" });
  assert.equal(bad.ok === false && bad.error.code, "invalid_input");
});

test("statusOf maps each code to one status", () => {
  assert.equal(statusOf("invalid_input"), 400);
  assert.equal(statusOf("forbidden"), 403);
  assert.equal(statusOf("unknown_ticket"), 404);
  assert.equal(statusOf("not_found"), 404);
  assert.equal(statusOf("ticket_stopped"), 409);
  assert.equal(statusOf("too_many"), 429);
  assert.equal(statusOf("unavailable"), 503);
  assert.equal(statusOf("internal"), 500);
});

const routeApi = (paths: readonly string[]): WebhookAPI => ({
  kind: "webhook",
  routes: paths.map((path) => ({ trust: "door", path: path as `/${string}`, methods: ["POST"], handle: async () => ({ status: 200 }) })),
});

test("mountWebhooks: one namespace per entry, and a duplicate path fails the boot", () => {
  const mounted = mountWebhooks(new Map([[entryId("forge"), routeApi(["/issue", "/push"])]]));
  assert.deepEqual(mounted.paths, ["/webhooks/forge/issue", "/webhooks/forge/push"]);
  assert.equal(mounted.match("/webhooks/forge/issue")?.kind, "route");
  assert.deepEqual(mounted.match("/webhooks/forge/none"), { kind: "unmounted" });
  assert.equal(mounted.match("/api/health"), undefined, "a person route is not a webhook path");

  assert.throws(() => mountWebhooks(new Map([[entryId("forge"), routeApi(["/issue", "/issue"])]])), WebhookMountError);
  assert.throws(() => mountWebhooks(new Map([[entryId("forge"), { kind: "webhook", routes: [{ trust: "door", path: "issue" as `/${string}`, methods: ["POST"], handle: async () => ({ status: 200 }) }] }]])), WebhookMountError);
  assert.throws(() => mountWebhooks(new Map([["Forge Main", routeApi(["/issue"])]])), WebhookMountError, "an entry id is lowercase letters, digits and dashes");
});

test("webhookUrlOf names what a sender posts to", () => {
  assert.equal(webhookUrlOf("https://box.tail.ts.net", "forge", "/issue"), "https://box.tail.ts.net/webhooks/forge/issue");
  assert.equal(webhookUrlOf("https://box.tail.ts.net/", "forge"), "https://box.tail.ts.net/webhooks/forge");
});

const emptyStatus = (): PivotStatus =>
  ({ asOf: 0, counts: {}, open: [], recent: [], pendingReceipts: [], threads: { latest: [], total: 0 } }) as unknown as PivotStatus;

test("status says whether the server runs", () => {
  const line = (server: { enabled: boolean; port?: number } | undefined): string | undefined => formatStatus(emptyStatus(), "/tmp/pivot.sqlite", "UTC", server)[1];
  assert.match(line({ enabled: false })!, /^server: off/);
  assert.match(line({ enabled: true })!, /^server: on, port chosen at startup/);
  assert.equal(line({ enabled: true, port: 4780 }), "server: on, http://127.0.0.1:4780/");
  assert.ok(!line(undefined)?.startsWith("server:"), "a caller that read no settings prints no server line");
});
