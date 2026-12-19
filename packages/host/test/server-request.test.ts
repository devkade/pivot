import assert from "node:assert/strict";
import { test } from "node:test";
import { entryId, type WebhookAPI } from "@pivot/extension-api";
import fc from "fast-check";
import { BOUNDS, parseRequest, statusOf, WRITES } from "../src/server/request.ts";
import { mountWebhooks, WebhookMountError, webhookUrlOf } from "../src/server/webhooks.ts";
import { formatStatus, type StatusServer } from "../src/status.ts";
import type { PivotStatus } from "@pivot/core";

const get = (path: string, query = ""): ReturnType<typeof parseRequest> => parseRequest({ method: "GET", path, query: new URLSearchParams(query) });
const post = (path: string, body: unknown): ReturnType<typeof parseRequest> => parseRequest({ method: "POST", path, query: new URLSearchParams(), body });

test("say accepts image-only messages and bounds image fields before preparing", () => {
  const image = { data: "YWJj", mimeType: "image/png" };
  assert.deepEqual(post("/api/say", { images: [image], clientMessageId: "image-only" }), {
    ok: true,
    request: { kind: "say", text: "", images: [image], clientMessageId: "image-only" },
  });
  for (const images of [[], [image, image, image, image, image], [{}], [{ data: 1 }], "image"]) {
    assert.equal(post("/api/say", { images, clientMessageId: "bad" }).ok, false);
  }
  assert.equal(post("/api/say", { text: "x", images: [{}], clientMessageId: "bad" }).ok, false);
  assert.equal(post("/api/say", { text: "", clientMessageId: "empty" }).ok, false);
});

test("parseRequest: the routes a person has, and the bounds on each", () => {
  assert.deepEqual(get("/api/health"), { ok: true, request: { kind: "health" } });
  assert.deepEqual(get("/api/update"), { ok: true, request: { kind: "update" } }, "the checkout's stand against its origin is a read");
  assert.equal(post("/api/update", {}).ok, false, "and nothing is written to it");
  const requestId = crypto.randomUUID();
  const range = { requestId, base: "a".repeat(40), target: "b".repeat(40) };
  assert.deepEqual(get("/api/update", `requestId=${requestId}`), { ok: true, request: { kind: "update", requestId } });
  assert.deepEqual(post("/api/update", { action: "dev-v2", ...range }), { ok: true, request: { kind: "update-write", action: { kind: "dev-v2", ...range } } });
  assert.equal(get("/api/update", "requestId=../latest").ok, false);
  assert.equal(post("/api/update", { action: "dev-v2", requestId }).ok, false);
  assert.equal(post("/api/update", { action: "dev-v2", ...range, target: "dev" }).ok, false);
  assert.deepEqual(get("/api/tickets/t-1"), { ok: true, request: { kind: "ticket", ticketId: "t-1" } });
  assert.deepEqual(get("/api/tickets/t-1/file", "path=out/report.html"), { ok: true, request: { kind: "file", ticketId: "t-1", path: "out/report.html" } });
  assert.equal(get("/api/tickets/t-1/file").ok, false, "a file read names its path");
  assert.equal(get(`/api/tickets/t-1/file?path=${"x".repeat(BOUNDS.path + 1)}`).ok, false, "a path past its bound");
  assert.deepEqual(get("/api/history", "conversation=main&limit=3"), { ok: true, request: { kind: "history", conversation: "main", limit: 3 } });
  assert.deepEqual(get("/api/follow", "conversation=t-1"), { ok: true, request: { kind: "follow", conversation: { ticketId: "t-1" } } });
  assert.deepEqual(get("/api/follow", "conversation=t-1&blocks=1"), { ok: true, request: { kind: "follow", conversation: { ticketId: "t-1" }, blocks: true } });

  const tooBig = get("/api/history", `conversation=main&limit=${BOUNDS.history + 1}`);
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.ok === false && tooBig.error.code, "invalid_input");
  assert.equal(get("/api/history").ok, false, "a history with no conversation");

  const selected = { mainQuestionId: "m1", mainOptionKey: "ship", text: "선택: Ship", clientMessageId: "card" };
  assert.deepEqual(post("/api/say", selected), { ok: true, request: { kind: "say", ...selected } });
  assert.equal(post("/api/say", { ...selected, ticketId: "t-1" }).ok, false);
  const ticketAnswer = { ticketId: "t-1", answers: [{ questionId: "q1", text: "note" }], reportSeq: 4, clientMessageId: "answer" };
  assert.deepEqual(post("/api/answer", ticketAnswer), { ok: true, request: { kind: "answer", ...ticketAnswer } });
  assert.equal(post("/api/answer", { ...ticketAnswer, reportSeq: 0 }).ok, false);
  const say = post("/api/say", { text: "x".repeat(BOUNDS.text + 1), clientMessageId: "m1" });
  assert.equal(say.ok === false && say.error.code, "invalid_input", "text past its bound");
  assert.deepEqual(post("/api/say", { text: "hi", clientMessageId: "m1" }), { ok: true, request: { kind: "say", text: "hi", clientMessageId: "m1" } });

  assert.deepEqual(get("/api/jobs"), { ok: true, request: { kind: "jobs" } });
  assert.deepEqual(post("/api/answer", { ticketId: "t-1", answers: [{ questionId: "q1", text: "main" }], clientMessageId: "a1" }), {
    ok: true,
    request: { kind: "answer", ticketId: "t-1", answers: [{ questionId: "q1", text: "main" }], clientMessageId: "a1" },
  });
  for (const body of [
    {},
    { ticketId: "t-1", answers: [], clientMessageId: "a1" },
    { ticketId: "t-1", answers: [{ questionId: "q1" }], clientMessageId: "a1" },
    { ticketId: "t-1", answers: Array.from({ length: BOUNDS.answers + 1 }, () => ({ questionId: "q1", text: "x" })), clientMessageId: "a1" },
    { ticketId: "t-1", answers: [{ questionId: "q1", text: "x" }], clientMessageId: "" },
  ]) {
    const refused = post("/api/answer", body);
    assert.equal(refused.ok === false && refused.error.code, "invalid_input", JSON.stringify(body).slice(0, 80));
  }
  assert.deepEqual(post("/api/jobs/j1/kill", {}), { ok: true, request: { kind: "kill-job", jobId: "j1" } });
  assert.deepEqual(post("/api/receipts/r_1/dismiss", {}), { ok: true, request: { kind: "dismiss-receipt", messageId: "r_1" } });
  const longDismiss = post(`/api/receipts/${"r".repeat(BOUNDS.id + 1)}/dismiss`, {});
  assert.equal(longDismiss.ok === false && longDismiss.error.code, "invalid_input", "a Receipt id past its bound");
  assert.equal(get("/api/receipts/r_1/dismiss").ok, false, "a dismissal is a POST");
  assert.deepEqual(post("/api/abort", { target: "main" }), { ok: true, request: { kind: "abort", target: "main" } });
  const target = post("/api/abort", { target: "everything" });
  assert.equal(target.ok === false && target.error.code, "invalid_input", "only Main's run can be stopped from the page");
  assert.deepEqual(post("/api/clear", { requestId: "c1" }), { ok: true, request: { kind: "clear", requestId: "c1" } }, "a person starts Main over");
  for (const body of [{}, { requestId: "" }, { requestId: "c".repeat(BOUNDS.id + 1) }]) {
    const refused = post("/api/clear", body);
    assert.equal(refused.ok === false && refused.error.code, "invalid_input", JSON.stringify(body).slice(0, 60));
  }
  assert.equal(get("/api/clear").ok, false, "a clear is a POST");
  assert.deepEqual(post("/api/withdraw", { ticketId: "t1", clientMessageId: "m1" }), { ok: true, request: { kind: "withdraw", ticketId: "t1", clientMessageId: "m1" } });
  for (const body of [{}, { clientMessageId: "" }, { clientMessageId: "m", ticketId: "" }]) {
    assert.equal(post("/api/withdraw", body).ok, false);
  }
  assert.deepEqual(post("/api/tickets/t-1/stop", {}), { ok: true, request: { kind: "stop-ticket", ticketId: "t-1" } });

  assert.deepEqual(get("/api/compaction"), { ok: true, request: { kind: "compaction", conversation: "main" } }, "Main by default");
  assert.deepEqual(get("/api/compaction", "conversation=t-1"), { ok: true, request: { kind: "compaction", conversation: { ticketId: "t-1" } } });
  assert.deepEqual(post("/api/compaction", { requestId: "c1" }), { ok: true, request: { kind: "compact", conversation: "main", requestId: "c1" } });
  assert.deepEqual(post("/api/compaction", { conversation: "t-1", requestId: "c1", instructions: "keep the ids" }), {
    ok: true,
    request: { kind: "compact", conversation: { ticketId: "t-1" }, requestId: "c1", instructions: "keep the ids" },
  });
  for (const body of [{}, { requestId: "" }, { requestId: "c1", instructions: "k".repeat(2001) }, { requestId: "c1", conversation: 7 }]) {
    const refused = post("/api/compaction", body);
    assert.equal(refused.ok === false && refused.error.code, "invalid_input", JSON.stringify(body).slice(0, 60));
  }
  assert.deepEqual(post("/api/compaction/abort", {}), { ok: true, request: { kind: "abort-compaction", conversation: "main" } });
  assert.deepEqual(post("/api/compaction/abort", { conversation: "t-1" }), { ok: true, request: { kind: "abort-compaction", conversation: { ticketId: "t-1" } } });
  assert.equal(get("/api/compaction/abort").ok, false, "an abort is a POST");
  assert.deepEqual(post("/api/tickets/t%2D1/stop", {}), { ok: true, request: { kind: "stop-ticket", ticketId: "t-1" } }, "the id decodes");
  const longStop = post(`/api/tickets/${"t".repeat(BOUNDS.id + 1)}/stop`, {});
  assert.equal(longStop.ok === false && longStop.error.code, "invalid_input", "a Ticket id past its bound");
  const emptyStop = post("/api/tickets//stop", {});
  assert.equal(emptyStop.ok === false && emptyStop.error.code, "not_found", "no Ticket id: no such route");
  assert.equal(get("/api/tickets/t-1/stop").ok, false, "a stop is a POST");

  // A GET outside /api/ is an asset request; the allowlist, not the parser, decides whether that file exists.
  assert.deepEqual(get("/app.js"), { ok: true, request: { kind: "asset", name: "app.js" } });
  assert.deepEqual(get("/parts/composer.js"), { ok: true, request: { kind: "asset", name: "parts/composer.js" } }, "one of the page's layers");
  for (const path of ["/static/../secret", "/parts/../secret", "/a/b/c.js", "/.hidden", "/parts/.hidden", "//x.js"]) {
    const refused = get(path);
    assert.equal(refused.ok === false && refused.error.code, "not_found", `${path}: an asset name is one directory deep at most and never climbs`);
  }
  assert.equal(post("/api/health", {}).ok, false, "a read route does not take a POST");
});

test("parseRequest: a path id that is not valid percent-encoding is the caller's invalid_input, not a thrown fault", () => {
  const refused = (parsed: ReturnType<typeof parseRequest>) => parsed.ok === false && parsed.error.code;
  assert.equal(refused(get("/api/tickets/%E0%A4%A")), "invalid_input");
  assert.equal(refused(post("/api/jobs/%ZZ/kill", {})), "invalid_input");
  assert.equal(refused(post("/api/entries/%E0%A4%A", { enabled: true })), "invalid_input");
  assert.deepEqual(get("/api/tickets/t%2D1"), { ok: true, request: { kind: "ticket", ticketId: "t-1" } }, "a valid escape still decodes");
});

test("parseRequest classifies malformed encodings as input errors (a94f3328)", () => {
  fc.assert(fc.property(
    fc.stringMatching(/^[a-z0-9-]{1,12}$/),
    fc.constantFrom("%", "%A", "%G0"),
    (id, bad) => {
      assert.deepEqual(get(`/api/tickets/${id}%2D1`), { ok: true, request: { kind: "ticket", ticketId: `${id}-1` } });
      const result = get(`/api/tickets/${id}${bad}`);
      assert.equal(result.ok === false && result.error.code, "invalid_input");
    },
  ), { seed: 61, numRuns: 40 });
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
  ({ asOf: 0, counts: {}, open: [], recent: [], pendingReceipts: [], failedReceipts: [], threads: { latest: [], total: 0 }, jobs: [] }) as unknown as PivotStatus;

test("status says whether the server runs", () => {
  const line = (server: { enabled: boolean; port?: number } | undefined): string | undefined => formatStatus(emptyStatus(), "/tmp/pivot.sqlite", "UTC", server)[1];
  assert.match(line({ enabled: false })!, /^server: off/);
  assert.match(line({ enabled: true })!, /^server: on, port chosen at startup/);
  assert.equal(line({ enabled: true, port: 4780 }), "server: on, http://127.0.0.1:4780/");
  assert.ok(!line(undefined)?.startsWith("server:"), "a caller that read no settings prints no server line");
});

test("status says what the settings ask of the tailnet, and whose it is to publish", () => {
  const line = (server: StatusServer | undefined): string | undefined => formatStatus(emptyStatus(), "/tmp/pivot.sqlite", "UTC", server)[2];
  assert.match(line({ enabled: true })!, /^tailnet: off/);
  assert.match(line({ enabled: true, tailscale: { enabled: false } })!, /^tailnet: off/);
  assert.match(line({ enabled: true, port: 4780, tailscale: { enabled: true } })!, /^tailnet: on for the machine owner's login on port 4780; the supervisor publishes it/);
  assert.match(line({ enabled: true, port: 4780, tailscale: { enabled: true, allow: ["alice@example.com"] } })!, /tailnet: on for alice@example\.com on port 4780/);
  assert.ok(
    !formatStatus(emptyStatus(), "/tmp/pivot.sqlite", "UTC").some((text) => text.startsWith("tailnet:")),
    "a caller that read no settings prints no tailnet line",
  );
});

test("parseRequest: the Extensions panel accepts enabled, scope and a channel id on activation", () => {
  assert.deepEqual(get("/api/entries"), { ok: true, request: { kind: "entries" } });
  assert.deepEqual(post("/api/entries/tool-codemode", { scope: "executor" }), { ok: true, request: { kind: "entry", id: "tool-codemode", scope: "executor" } });
  assert.deepEqual(post("/api/entries/room", { enabled: false }), { ok: true, request: { kind: "entry", id: "room", enabled: false } });
  const refused = (body: unknown) => {
    const parsed = post("/api/entries/room", body);
    return parsed.ok === false ? parsed.error.code : "accepted";
  };
  assert.equal(refused({}), "invalid_input", "a change that says nothing");
  assert.equal(refused({ enabled: "no" }), "invalid_input");
  assert.equal(refused({ scope: "everyone" }), "invalid_input");
  assert.equal(refused({ enabled: true, package: "another-package" }), "invalid_input");
  assert.equal(refused({ enabled: true, settings: { notify: "chat" } }), "invalid_input");
  assert.equal(refused({ enabled: false, notify: "chat" }), "invalid_input");
  assert.equal(refused({ enabled: true, notify: "../path" }), "invalid_input");
  assert.deepEqual(post("/api/entries/schedule", { enabled: true, notify: "chat" }), { ok: true, request: { kind: "entry", id: "schedule", enabled: true, notify: "chat" } });
  assert.equal(refused({ settings: { room: "r2" } }), "invalid_input", "any other setting is not the panel's to change");
  assert.equal(get("/api/entries/room").ok, false, "one entry is read from the list, not its own route");
});

test("parseRequest: the Models view reads both roles and changes one, and a role's model is never cleared", () => {
  assert.deepEqual(get("/api/models"), { ok: true, request: { kind: "models" } });
  assert.deepEqual(post("/api/models", { role: "main", model: { provider: "p", model: "m2" } }), {
    ok: true,
    request: { kind: "model", role: "main", model: { provider: "p", model: "m2" } },
  });
  assert.deepEqual(post("/api/models", { role: "executor", model: { provider: "p", model: "m2" }, thinkingLevel: "high" }), {
    ok: true,
    request: { kind: "model", role: "executor", model: { provider: "p", model: "m2" }, thinkingLevel: "high" },
  });
  const refused = (body: unknown) => {
    const parsed = post("/api/models", body);
    return parsed.ok === false ? parsed.error.code : "accepted";
  };
  assert.equal(refused({ model: { provider: "p", model: "m2" } }), "invalid_input", "no role");
  assert.equal(refused({ role: "executorx", model: { provider: "p", model: "m2" } }), "invalid_input", "an unknown role");
  assert.equal(refused({ role: "main" }), "invalid_input", "the settings file requires a model for each role");
  assert.deepEqual(post("/api/models", { role: "main", thinkingLevel: "high" }), { ok: true, request: { kind: "model", role: "main", thinkingLevel: "high" } }, "Main's level alone: the host keeps the model it holds");
  assert.deepEqual(post("/api/models", { role: "main", thinkingLevel: null }), { ok: true, request: { kind: "model", role: "main", thinkingLevel: null } }, "an explicit clear is a level too");
  assert.deepEqual(post("/api/models", { role: "executor", thinkingLevel: "high" }), { ok: true, request: { kind: "model", role: "executor", thinkingLevel: "high" } });
  assert.deepEqual(post("/api/models", { role: "executor", thinkingLevel: null }), { ok: true, request: { kind: "model", role: "executor", thinkingLevel: null } });
  assert.equal(refused({ role: "main", model: null }), "invalid_input");
  assert.equal(refused({ role: "main", model: { provider: "", model: "m2" } }), "invalid_input");
  assert.equal(refused({ role: "main", model: { provider: "p", model: "m2" }, thinkingLevel: "loud" }), "invalid_input");
});

test("parseRequest: the Input view reads and writes the one key it owns, and refuses any other word", () => {
  assert.deepEqual(get("/api/input"), { ok: true, request: { kind: "input" } });
  assert.deepEqual(post("/api/input", { mode: "steer" }), { ok: true, request: { kind: "input-mode", mode: "steer" } });
  assert.deepEqual(post("/api/input", { mode: "queue" }), { ok: true, request: { kind: "input-mode", mode: "queue" } });
  const refused = (body: unknown) => {
    const parsed = post("/api/input", body);
    return parsed.ok === false ? parsed.error.code : "accepted";
  };
  assert.equal(refused({ mode: "join" }), "invalid_input");
  assert.equal(refused({}), "invalid_input");
});

test("parseRequest: a message names its own mode, or `other` for the opposite of the setting", () => {
  assert.deepEqual(post("/api/say", { text: "hi", clientMessageId: "m1", mode: "steer" }), { ok: true, request: { kind: "say", text: "hi", clientMessageId: "m1", mode: "steer" } });
  assert.deepEqual(post("/api/deliver", { ticketId: "t-1", text: "hi", clientMessageId: "m1", mode: "other" }), {
    ok: true,
    request: { kind: "deliver", ticketId: "t-1", text: "hi", clientMessageId: "m1", mode: "other" },
  });
  assert.deepEqual(post("/api/answer", { ticketId: "t-1", answers: [{ questionId: "q1", text: "x" }], clientMessageId: "m1", mode: "queue" }), {
    ok: true,
    request: { kind: "answer", ticketId: "t-1", answers: [{ questionId: "q1", text: "x" }], clientMessageId: "m1", mode: "queue" },
  });
  assert.equal(post("/api/say", { text: "hi", clientMessageId: "m1" }).ok, true, "a message without one takes the settings file's mode");
  const refused = post("/api/deliver", { ticketId: "t-1", text: "hi", clientMessageId: "m1", mode: "later" });
  assert.equal(refused.ok === false ? refused.error.code : "accepted", "invalid_input");
});

test("usage is read-only and rejects unsupported windows", () => {
  for (const days of ["0", "2", "31", "x"]) assert.equal(get(`/api/usage/models?days=${days}`).ok, false);
  assert.equal(post("/api/usage/host", {}).ok, false);
  assert.equal(post("/api/usage/models", {}).ok, false);
});

// The route table, as a table: every route a person has, in one place. The parser may be split across files, but this
// list is what a reader checks against `WRITES` — a Record over every kind, so a new kind fails here until it has a row.
// A split that drops a route, or lets a broader pattern shadow a narrower one, fails this test.
test("parseRequest: one row per route, and every kind in the union has one", () => {
  const rows: readonly (readonly [string, string, unknown, string])[] = [
    ["GET", "/app.js", undefined, "asset"],
    ["GET", "/api/entries", undefined, "entries"],
    ["GET", "/api/extensions/chat/settings", undefined, "settings"],
    ["POST", "/api/extensions/chat/settings", {}, "settings-write"],
    ["GET", "/api/extensions/chat/panels/status", undefined, "panel"],
    ["GET", "/api/extensions/chat/panels/status/requests/123", undefined, "intent-status"],
    ["POST", "/api/extensions/chat/panels/status/approve", {}, "approve"],
    ["POST", "/api/extensions/chat/panels/status/request", {}, "request"],
    ["POST", "/api/entries/tool-codemode", { enabled: false }, "entry"],
    ["GET", "/api/access", undefined, "access"],
    ["GET", "/api/update", undefined, "update"],
    ["POST", "/api/update", { action: "apply" }, "update-write"],
    ["GET", "/api/health", undefined, "health"],
    ["GET", "/api/tickets", undefined, "tickets"],
    ["GET", "/api/inbox", undefined, "inbox"],
    ["POST", "/api/inbox/t-1/seen", {}, "inbox-write"],
    ["GET", "/api/tickets/t-1/reports/1", undefined, "report"],
    ["GET", "/api/tickets/t-1", undefined, "ticket"],
    ["GET", "/api/tickets/t-1/file?path=out/report.html", undefined, "file"],
    ["GET", "/api/main/file?path=out/report.html", undefined, "main-file"],
    ["GET", "/api/tasks", undefined, "tasks"],
    ["GET", "/api/history?conversation=main", undefined, "history"],
    ["GET", "/api/follow?conversation=main", undefined, "follow"],
    ["GET", "/api/agents?conversation=main", undefined, "agents"],
    ["GET", "/api/agent?conversation=main", undefined, "agent"],
    ["GET", "/api/models", undefined, "models"],
    ["POST", "/api/models", { role: "main", model: { provider: "p", model: "m" } }, "model"],
    ["GET", "/api/usage/host", undefined, "host-usage"],
    ["GET", "/api/usage/models?days=7", undefined, "model-usage"],
    ["GET", "/api/input", undefined, "input"],
    ["POST", "/api/input", { mode: "steer" }, "input-mode"],
    ["GET", "/api/jobs", undefined, "jobs"],
    ["POST", "/api/jobs/j1/kill", {}, "kill-job"],
    ["POST", "/api/receipts/r1/dismiss", {}, "dismiss-receipt"],
    ["POST", "/api/abort", { target: "main" }, "abort"],
    ["POST", "/api/clear", { requestId: "c1" }, "clear"],
    ["GET", "/api/compaction?conversation=main", undefined, "compaction"],
    ["POST", "/api/compaction", { requestId: "c1" }, "compact"],
    ["POST", "/api/compaction/abort", {}, "abort-compaction"],
    ["POST", "/api/tickets/t-1/stop", {}, "stop-ticket"],
    ["POST", "/api/say", { text: "hi", clientMessageId: "m1" }, "say"],
    ["POST", "/api/deliver", { ticketId: "t-1", text: "hi", clientMessageId: "m1" }, "deliver"],
    ["POST", "/api/answer", { ticketId: "t-1", answers: [{ questionId: "q1", text: "x" }], clientMessageId: "m1" }, "answer"],
    ["POST", "/api/agent", { conversation: "main" }, "configure"],
    ["POST", "/api/withdraw", { clientMessageId: "m1" }, "withdraw"],
  ];
  const reached = new Set<string>();
  for (const [method, target, body, kind] of rows) {
    const [path, query = ""] = target.split("?");
    const parsed = parseRequest({ method, path: path!, query: new URLSearchParams(query), ...(body === undefined ? {} : { body }) });
    assert.equal(parsed.ok === true ? parsed.request.kind : `refused:${parsed.error.code}`, kind, `${method} ${target}`);
    reached.add(kind);
  }
  const expected = new Set(Object.keys(WRITES).filter((kind) => kind !== "webhook"));
  assert.deepEqual([...reached].sort(), [...expected].sort(), "every kind is reached by one row, and no kind is missing one");
});
