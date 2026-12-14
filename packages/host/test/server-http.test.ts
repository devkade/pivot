import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Models } from "@earendil-works/pi-ai";
import { CoreError, type ConsoleCore } from "@pivot/core";
import { entryId, threadKey, verifyHmac, type WebhookAPI, type WebhookTrigger } from "@pivot/extension-api";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { probeGeneration } from "../src/supervisor-handover.ts";
import { startPivotHost } from "../src/assemble.ts";
import { startHostServer, type HostServer, type HostServerOptions } from "../src/server/index.ts";
import { EntryChangeError } from "../src/panels/entries-panel.ts";
import { InputChangeError } from "../src/panels/input-panel.ts";
import { ModelChangeError } from "../src/panels/models-panel.ts";
import { updateOff, type UpdateState } from "../src/panels/update-check.ts";
import { fauxModels, loopback, say, scripted, send } from "./kit.ts";

const SECRET = "webhook-secret-for-the-test";
const ENTRY = entryId("forge");

// What the job routes did, for the test to read back.
const jobCalls: string[] = [];
// The Inbox writes the routes handed the core.
const inboxCalls: unknown[] = [];
// What the core answers a write with, as it does: the whole Inbox plus the one mark that write changed, if any.
let inboxAnswer: { marks: Record<string, unknown>; asOf: number; changed?: unknown } = {
  marks: { T1: { seen: { seq: 1, receivedAt: 10 }, handled: null, aside: [] } },
  asOf: 1_001,
};

// Only what the routes under test call; anything else fails loudly rather than silently answering.
function fakeCore(): ConsoleCore {
  const unexpected = (name: string) => () => Promise.reject(new Error(`the test core has no ${name}`));
  return {
    read: async (query: { kind: string }) => {
      if (query.kind === "health") return [];
      if (query.kind === "tickets") return { items: [], total: 0, counts: {}, asOf: 0 };
      if (query.kind === "compaction") return { conversation: "main", tokens: 823_000, running: [] };
      if (query.kind === "inbox") return { marks: {}, asOf: 1_000 };
      return undefined;
    },
    entries: async () => ({ items: [], next: undefined }),
    watchEntries: async (_input: unknown, _listener: unknown) => ({ stop: async () => undefined, closed: new Promise<void>(() => undefined) }),
    receive: async () => ({ result: "accepted" }),
    jobs: async () => [{ id: "j1", command: "sleep 60", owner: { kind: "main" }, state: { kind: "running" }, startedAtMs: 1000, out: "/tmp/j1.out", pid: 4242 }],
    killJob: async (input: { jobId: string }) => void jobCalls.push(`kill ${input.jobId}`),
    abortMain: async () => void jobCalls.push("abortMain"),
    dismissReceipt: async (input: { messageId: string; by: string }) => {
      jobCalls.push(`dismiss ${input.messageId} by ${input.by}`);
      return { messageId: input.messageId, status: "failed", dismissedBy: input.by };
    },
    compact: async (input: { conversation: unknown; requestId: string; instructions?: string }) => {
      jobCalls.push(`compact ${JSON.stringify(input)}`);
      return { result: "busy", running: [{ trigger: "threshold", blocking: false, attempt: 1 }] };
    },
    abortCompaction: async (input: { conversation: unknown }) => {
      jobCalls.push(`abortCompaction ${JSON.stringify(input)}`);
      return { aborted: 1, blocking: 0 };
    },
    clearMain: async (input: { requestId: string }) => {
      jobCalls.push(`clear ${JSON.stringify(input)}`);
      return { result: "queued", at: 5_000 };
    },
    withdraw: async (input: unknown) => {
      jobCalls.push(`withdraw ${JSON.stringify(input)}`);
      return { result: "withdrawn" };
    },
    inbox: async (action: unknown) => {
      inboxCalls.push(action);
      return inboxAnswer;
    },
    // The core's own answer for a Ticket it does not know; any other id stops.
    stop: async (input: { ticketId: string }) => {
      jobCalls.push(`stop ${input.ticketId}`);
      if (input.ticketId !== "T1") throw new CoreError("unknown_ticket", `stop: no Ticket ${input.ticketId}`);
      return { result: "stopped", ticketId: input.ticketId };
    },
    setAgent: unexpected("setAgent"),
  } as unknown as ConsoleCore;
}

const fakeModels = (): Models => ({ getAvailable: async () => [], getModel: () => undefined }) as unknown as Models;

async function withServer(options: Partial<HostServerOptions>, body: (server: HostServer, url: (path: string) => string) => Promise<void>): Promise<void> {
  const server = await startHostServer({
    core: () => fakeCore(),
    models: fakeModels,
    identity: { instance: "test", home: "~", defaultHome: true },
    door: { kind: "loopback", port: 0 },
    ...options,
  });
  try {
    await body(server, (path) => `http://127.0.0.1:${server.port}${path}`);
  } finally {
    await server.close();
  }
}

test("usage routes require the person's door and report an absent panel", async () => {
  await withServer({}, async (server) => {
    for (const path of ["/api/usage/host", "/api/usage/models"]) {
      assert.equal((await send(server.port, path, { headers: { host: "rebind.example" } })).status, 403);
      assert.equal((await send(server.port, path, { headers: loopback(server) })).status, 503);
    }
  });
});

test("the server answers a person's reads on loopback and refuses a write with no Origin", async () => {
  await withServer({}, async (server) => {
    const health = await send(server.port, "/api/health", { headers: loopback(server) });
    assert.equal(health.status, 200);
    assert.deepEqual(health.json(), { entries: [] });

    const access = await send(server.port, "/api/access", { headers: loopback(server) });
    assert.deepEqual(access.json(), { reportLookup: true, state: "off", identity: { instance: "test", home: "~", defaultHome: true } });

    const body = JSON.stringify({ text: "hi", clientMessageId: "m1" });
    const noOrigin = await send(server.port, "/api/say", { method: "POST", headers: loopback(server, { "content-type": "application/json" }), body });
    assert.equal(noOrigin.status, 403);
    assert.equal((noOrigin.json() as { error: string }).error, "forbidden");

    const origin = { "content-type": "application/json", origin: `http://127.0.0.1:${server.port}` };
    const withOrigin = await send(server.port, "/api/say", { method: "POST", headers: loopback(server, origin), body });
    assert.equal(withOrigin.status, 200);
    assert.deepEqual(withOrigin.json(), { result: "accepted" });

    const bad = await send(server.port, "/api/say", { method: "POST", headers: loopback(server, origin), body: JSON.stringify({ clientMessageId: "m1" }) });
    assert.equal(bad.status, 400);
    assert.equal((bad.json() as { error: string }).error, "invalid_input");

    assert.equal((await send(server.port, "/api/nope", { headers: loopback(server) })).status, 404);
    assert.equal((await send(server.port, "/api/health", { headers: { host: "rebind.example" } })).status, 403, "a Host that is not the loopback authority");
    assert.equal((await send(server.port, "/api/health", { headers: loopback(server, { "x-forwarded-for": "100.64.0.2" }) })).status, 403, "a forwarded request on a local-only door");
  });
});

test("the Inbox routes read the marks and take one action at a time, as a person's write", async () => {
  inboxCalls.length = 0;
  await withServer({}, async (server) => {
    const marks = await send(server.port, "/api/inbox", { headers: loopback(server) });
    assert.equal(marks.status, 200);
    assert.deepEqual(marks.json(), { marks: {}, asOf: 1_000 });

    const write = (path: string, body: unknown) =>
      send(server.port, path, { method: "POST", headers: loopback(server, { "content-type": "application/json", origin: `http://127.0.0.1:${server.port}` }), body: JSON.stringify(body) });
    assert.equal((await send(server.port, "/api/inbox/T1/seen", { method: "POST", headers: loopback(server, { "content-type": "application/json" }), body: "{}" })).status, 403, "a write with no Origin");

    assert.equal((await write("/api/inbox/T1/seen", { report: { seq: 2, receivedAt: 10 } })).status, 200);
    assert.equal((await write("/api/inbox/T1/handle", { how: "reply", report: { seq: 2, receivedAt: 10 } })).status, 200);
    assert.equal((await write("/api/inbox/T1/unhandle", {})).status, 200);
    assert.equal((await write("/api/inbox/T1/unread", {})).status, 200);
    assert.equal((await write("/api/inbox/T1/aside", { questionId: "q1" })).status, 200);
    assert.equal((await write("/api/inbox/T1/unaside", { questionId: "q1" })).status, 200);
    assert.deepEqual(inboxCalls, [
      { kind: "seen", ticketId: "T1", report: { seq: 2, receivedAt: 10 } },
      { kind: "handle", ticketId: "T1", how: "reply", report: { seq: 2, receivedAt: 10 } },
      { kind: "unhandle", ticketId: "T1" },
      { kind: "unread", ticketId: "T1" },
      { kind: "aside", ticketId: "T1", questionId: "q1" },
      { kind: "unaside", ticketId: "T1", questionId: "q1" },
    ]);

    assert.equal((await write("/api/inbox/T1/handle", { how: "later" })).status, 400, "an unknown how");
    assert.equal((await write("/api/inbox/T1/aside", {})).status, 400, "an aside with no question");
    assert.equal((await write("/api/inbox/T1/seen", { report: { receivedAt: 0 } })).status, 400, "a Report with no accept time");
    assert.equal((await send(server.port, "/api/inbox/T1/seen", { headers: loopback(server) })).status, 404, "a GET is no Inbox write");
  });
});

test("a write that changed nothing still answers the mark the Ticket has to a page that asked for one", async () => {
  // A Report opened twice: the second write is a no-op, so the core answers `changed: null` and the Ticket keeps its mark.
  const stored = { seen: { seq: 2, receivedAt: 10 }, handled: { seq: 2, receivedAt: 10, state: "ready", text: "done", at: 7, how: "read" }, aside: [] };
  inboxAnswer = { marks: { T1: stored }, asOf: 1_002, changed: null };
  try {
    await withServer({}, async (server) => {
      const answer = await send(server.port, "/api/inbox/T1/seen?mark=1", {
        method: "POST",
        headers: loopback(server, { "content-type": "application/json", origin: `http://127.0.0.1:${server.port}` }),
        body: JSON.stringify({ report: { seq: 2, receivedAt: 10 } }),
      });
      assert.equal(answer.status, 200);
      // A null here would erase the mark the page already drew: a no-op answers the mark the Ticket has (#493).
      assert.deepEqual(answer.json(), { mark: stored, asOf: 1_002 });
    });
  } finally {
    // The fake core is shared with the other Inbox routes, so a failed assertion here must not answer them differently.
    inboxAnswer = { marks: { T1: { seen: { seq: 1, receivedAt: 10 }, handled: null, aside: [] } }, asOf: 1_001 };
  }
});

test("the job routes read the jobs, kill one and stop Main, and a failed Receipt is dismissed, each as a person's write", async () => {
  jobCalls.length = 0;
  await withServer({}, async (server) => {
    const listed = await send(server.port, "/api/jobs", { headers: loopback(server) });
    assert.equal(listed.status, 200);
    assert.equal((listed.json() as { items: { id: string }[] }).items[0]?.id, "j1");

    const origin = { "content-type": "application/json", origin: `http://127.0.0.1:${server.port}` };
    assert.equal((await send(server.port, "/api/jobs/j1/kill", { method: "POST", headers: loopback(server, { "content-type": "application/json" }), body: "{}" })).status, 403, "a write with no Origin");
    assert.equal((await send(server.port, "/api/jobs/j1/kill", { method: "POST", headers: loopback(server, origin), body: "{}" })).status, 200);
    assert.equal((await send(server.port, "/api/abort", { method: "POST", headers: loopback(server, origin), body: JSON.stringify({ target: "main" }) })).status, 200);
    assert.deepEqual(jobCalls, ["kill j1", "abortMain"]);

    assert.equal((await send(server.port, "/api/receipts/r_1/dismiss", { method: "POST", headers: loopback(server, { "content-type": "application/json" }), body: "{}" })).status, 403, "a dismissal with no Origin");
    const dismissed = await send(server.port, "/api/receipts/r_1/dismiss", { method: "POST", headers: loopback(server, origin), body: "{}" });
    assert.equal(dismissed.status, 200);
    assert.equal((dismissed.json() as { dismissedBy: string }).dismissedBy, "a person through the HTTP API");
    assert.deepEqual(jobCalls.slice(2), ["dismiss r_1 by a person through the HTTP API"]);

    const malformed = await send(server.port, "/api/jobs/%ZZ/kill", { method: "POST", headers: loopback(server, origin), body: "{}" });
    assert.equal(malformed.status, 400);
    assert.equal((malformed.json() as { error: string }).error, "invalid_input");
    const ticket = await send(server.port, "/api/tickets/%E0%A4%A", { headers: loopback(server) });
    assert.equal(ticket.status, 400);
    assert.equal((ticket.json() as { error: string }).error, "invalid_input");
  });
});

test("a Ticket's stop route reaches the core's stop once, answers 404 for an unknown Ticket, and is refused on a foreign Origin", async () => {
  jobCalls.length = 0;
  await withServer({}, async (server) => {
    const post = (path: string, origin: string) => send(server.port, path, { method: "POST", headers: loopback(server, { "content-type": "application/json", origin }), body: "{}" });
    const own = `http://127.0.0.1:${server.port}`;
    assert.equal((await post("/api/tickets/T1/stop", "http://evil.example")).status, 403, "a foreign Origin");
    assert.deepEqual(jobCalls, [], "refused before the core");

    const stopped = await post("/api/tickets/T1/stop", own);
    assert.equal(stopped.status, 200);
    assert.deepEqual(stopped.json(), { result: "stopped", ticketId: "T1" });
    assert.deepEqual(jobCalls, ["stop T1"], "one stop");

    const unknown = await post("/api/tickets/T404/stop", own);
    assert.equal(unknown.status, 404);
    assert.equal((unknown.json() as { error: string }).error, "unknown_ticket");
  });
});

test("before admission a release can prove health, generation and exact Console bytes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pivot-probe-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dist = join(root, "packages/console/dist");
  await mkdir(dist, { recursive: true });
  await writeFile(join(dist, "app.js"), "console.log(1)");
  await writeFile(join(root, "app.js"), "console.log(2)");
  await withServer({ generation: 7, accepting: () => false, staticDir: dist }, async ({ port }) => {
    await probeGeneration(port, port, 7, root);
    await assert.rejects(probeGeneration(port, port, 6, root), /wrong generation/);
  });
  await withServer({ generation: 7, accepting: () => false, staticDir: root }, async ({ port }) => {
    await assert.rejects(probeGeneration(port, port, 7, root), /wrong Console bundle/);
  });
});

test("the page is the allowlist and nothing else", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-assets-"));
  await writeFile(join(dir, "index.html"), "<!doctype html><title>pivot</title>");
  await writeFile(join(dir, "secret.txt"), "not served");
  try {
    await withServer({ staticDir: dir }, async (server) => {
      const page = await send(server.port, "/", { headers: loopback(server) });
      assert.equal(page.status, 200);
      assert.equal(page.headers["content-type"], "text/html; charset=utf-8");
      assert.match(page.text, /pivot/);
      assert.equal((await send(server.port, "/secret.txt", { headers: loopback(server) })).status, 404);
      assert.equal((await send(server.port, "/app.css", { headers: loopback(server) })).status, 404, "allowed by name, absent on disk");
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the page names the bundle it came with, so a console knows its own build without asking", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-assets-"));
  await writeFile(join(dir, "index.html"), '<!doctype html><script type="module" crossorigin src="/app.js"></script>');
  await writeFile(join(dir, "app.js"), "console.log(1)");
  try {
    await withServer({ staticDir: dir }, async (server) => {
      const served = await send(server.port, "/", { headers: loopback(server) });
      const etag = String((await send(server.port, "/app.js", { headers: loopback(server) })).headers.etag);
      assert.ok(served.text.includes(`src="/app.js?v=${etag.replace(/^"|"$/g, "")}"`), `the script URL carries the app.js digest: ${served.text}`);
      await writeFile(join(dir, "app.js"), "console.log(2)");
      const changed = await send(server.port, "/", { headers: loopback(server) });
      assert.notEqual(changed.text, served.text, "a rebuilt bundle changes the page's script URL");
      assert.equal((await send(server.port, "/", { headers: { ...loopback(server), "if-none-match": String(changed.headers.etag) } })).status, 304);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the page revalidates on every load and answers 304 to an unchanged file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-assets-"));
  await writeFile(join(dir, "app.js"), "console.log(1)");
  try {
    await withServer({ staticDir: dir }, async (server) => {
      const first = await send(server.port, "/app.js", { headers: loopback(server) });
      assert.equal(first.status, 200);
      assert.equal(first.headers["cache-control"], "no-cache");
      const etag = String(first.headers.etag);
      assert.equal((await send(server.port, "/app.js", { headers: { ...loopback(server), "if-none-match": etag } })).status, 304);
      await writeFile(join(dir, "app.js"), "console.log(2)");
      const changed = await send(server.port, "/app.js", { headers: { ...loopback(server), "if-none-match": etag } });
      assert.equal(changed.status, 200, "a rebuilt file is sent again");
      assert.notEqual(changed.headers.etag, etag);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a webhook route is mounted under its entry, verifies its own sender and emits a Trigger", async () => {
  const emitted: WebhookTrigger[] = [];
  const webhook: WebhookAPI = {
    kind: "webhook",
    routes: [
      {
        trust: "public",
        path: "/issue",
        methods: ["POST"],
        async handle(request) {
          const sender = verifyHmac(request.raw, request.headers["x-signature"], SECRET);
          if (sender === undefined) return { status: 401, body: { error: "bad signature" } };
          const payload = JSON.parse(Buffer.from(request.raw).toString("utf8")) as { title: string };
          await request.emit?.({
            triggerId: `issue-${payload.title}`,
            threadKeys: [threadKey("forge:issues")],
            author: { id: "forge" },
            text: payload.title,
            addressed: true,
            receivedAt: 0,
            raw: {},
          });
          return { status: 202, verified: sender, body: { taken: true } };
        },
      },
      { trust: "door", path: "/debug", methods: ["GET"], handle: async () => ({ status: 200, body: { ok: true } }) },
    ],
  };

  await withServer({ webhooks: new Map([[ENTRY, webhook]]), emit: async (_entry, trigger) => void emitted.push(trigger) }, async (server) => {
    assert.deepEqual(server.webhookPaths, ["/webhooks/forge/issue", "/webhooks/forge/debug"]);

    const body = JSON.stringify({ title: "a crash on boot" });
    const signature = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
    const signed = await send(server.port, "/webhooks/forge/issue", { method: "POST", headers: loopback(server, { "x-signature": signature }), body });
    assert.equal(signed.status, 202);
    assert.deepEqual(signed.json(), { taken: true });
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0]!.text, "a crash on boot");

    const unsigned = await send(server.port, "/webhooks/forge/issue", { method: "POST", headers: loopback(server), body });
    assert.equal(unsigned.status, 401, "no signature, no 2xx");
    assert.equal(emitted.length, 1, "and no Trigger");

    const tampered = await send(server.port, "/webhooks/forge/issue", { method: "POST", headers: loopback(server, { "x-signature": signature }), body: JSON.stringify({ title: "changed" }) });
    assert.equal(tampered.status, 401, "the signature is over the bytes the sender signed");

    assert.equal((await send(server.port, "/webhooks/forge/issue", { headers: loopback(server) })).status, 405, "a method the route does not serve");
    assert.equal((await send(server.port, "/webhooks/forge/missing", { method: "POST", headers: loopback(server), body })).status, 404);
    assert.equal((await send(server.port, "/webhooks/other/issue", { method: "POST", headers: loopback(server), body })).status, 404, "another entry's namespace");
    assert.equal((await send(server.port, "/webhooks/forge/debug", { headers: loopback(server) })).status, 200, "a door route from the door");
  });
});

test("a Funnel door serves a public webhook route and refuses every person route", async () => {
  const verified = verifyHmac(new Uint8Array(), `sha256=${createHmac("sha256", SECRET).update("").digest("hex")}`, SECRET)!;
  const webhook: WebhookAPI = {
    kind: "webhook",
    routes: [
      { trust: "public", path: "/push", methods: ["POST"], handle: async () => ({ status: 200, verified, body: { ok: true } }) },
      { trust: "door", path: "/inside", methods: ["POST"], handle: async () => ({ status: 200, body: { ok: true } }) },
    ],
  };
  await withServer({ door: { kind: "funnel", dns: "box.tail.ts.net" }, webhooks: new Map([[ENTRY, webhook]]) }, async (server) => {
    const funnel = { host: "box.tail.ts.net", "x-forwarded-for": "203.0.113.5" };
    assert.equal((await send(server.port, "/webhooks/forge/push", { method: "POST", headers: funnel, body: "" })).status, 200);
    assert.equal((await send(server.port, "/webhooks/forge/inside", { method: "POST", headers: funnel, body: "" })).status, 404, "a door-only route does not exist out here");
    assert.equal((await send(server.port, "/api/health", { headers: funnel })).status, 403, "a person route is not reachable over Funnel");
    assert.equal((await send(server.port, "/api/tickets", { headers: funnel })).status, 403);
    assert.equal((await send(server.port, "/", { headers: funnel })).status, 403, "not even the page");
    assert.equal((await send(server.port, "/webhooks/forge/push", { method: "POST", headers: { host: "evil.example" }, body: "" })).status, 403, "another authority");
  });
});

test("a tailnet door serves an allowed login over the published authority, and nothing else", async () => {
  const dns = "fox.tailnet-abc.ts.net";
  const port = 4780;
  const allowed = "alice@example.com";
  await withServer({ door: { kind: "tailnet", dns, port, allow: [allowed] }, access: () => ({ state: "ready", url: `https://${dns}:${port}`, allow: [allowed] }) }, async (server) => {
    // Serve sets the forwarding and identity headers itself; a client cannot put them there through the tailnet.
    const remote = { host: `${dns}:${port}`, "x-forwarded-for": "100.64.0.5", "x-forwarded-proto": "https" };

    const admitted = await send(server.port, "/api/health", { headers: { ...remote, "tailscale-user-login": allowed } });
    assert.equal(admitted.status, 200);
    const access = await send(server.port, "/api/access", { headers: { ...remote, "tailscale-user-login": allowed } });
    assert.deepEqual(access.json(), { reportLookup: true, state: "ready", url: `https://${dns}:${port}`, allow: [allowed], identity: { instance: "test", home: "~", defaultHome: true } });

    assert.equal((await send(server.port, "/api/health", { headers: { ...remote, "tailscale-user-login": "mallory@example.com" } })).status, 403, "a login outside the allowlist");
    assert.equal((await send(server.port, "/api/health", { headers: remote })).status, 403, "no login at all");
    assert.equal((await send(server.port, "/api/health", { headers: { ...remote, host: `other.ts.net:${port}`, "tailscale-user-login": allowed } })).status, 403, "another authority");
    assert.equal(
      (await send(server.port, "/api/health", { headers: { ...remote, host: `127.0.0.1:${port}`, "tailscale-user-login": allowed } })).status,
      403,
      "a forwarded request claiming the loopback authority is not local",
    );

    const body = JSON.stringify({ text: "from the phone", clientMessageId: "m1" });
    const write = { ...remote, "tailscale-user-login": allowed, "content-type": "application/json" };
    assert.equal((await send(server.port, "/api/say", { method: "POST", headers: { ...write, origin: `http://127.0.0.1:${port}` }, body })).status, 403, "a loopback Origin on the tailnet authority");
    assert.equal((await send(server.port, "/api/say", { method: "POST", headers: { ...write, origin: `https://${dns}:${port}` }, body })).status, 200);

    const local = await send(server.port, "/api/health", { headers: { host: `127.0.0.1:${port}` } });
    assert.equal(local.status, 200, "the same door still serves loopback, which is what the supervisor's proxy sends");
  });
});

test("a public route that answers 2xx without verifying its sender is a server fault, not an answer", async () => {
  const webhook: WebhookAPI = {
    kind: "webhook",
    routes: [{ trust: "public", path: "/sloppy", methods: ["POST"], handle: async () => ({ status: 200, body: { ok: true } }) as never }],
  };
  await withServer({ webhooks: new Map([[ENTRY, webhook]]) }, async (server) => {
    const answer = await send(server.port, "/webhooks/forge/sloppy", { method: "POST", headers: loopback(server), body: "" });
    assert.equal(answer.status, 500);
    assert.equal((answer.json() as { error: string }).error, "internal");
  });
});

test("a follow stream opens as SSE and is bounded by maxStreams", async () => {
  await withServer({ maxStreams: 1 }, async (server) => {
    const first = await send(server.port, "/api/follow?conversation=main", { headers: loopback(server), stream: true });
    assert.equal(first.status, 200);
    assert.equal(first.headers["content-type"], "text/event-stream");
    const second = await send(server.port, "/api/follow?conversation=main", { headers: loopback(server), stream: true });
    assert.equal(second.status, 429, "the second stream is over the bound");
    first.close?.();
    second.close?.();
  });
});

test("say refuses a missing Ticket; about another source's Ticket it reaches Main in the console's home Thread, naming it", async () => {
  const tickets: Record<string, { start: { source: { entry: string } }; startThread: string }> = {
    forge1: { start: { source: { entry: "forge" } }, startThread: "forge:t-forge1" },
    mine1: { start: { source: { entry: "user" } }, startThread: "user:t-mine1" },
  };
  const received: { threadKeys: string[]; text: string }[] = [];
  const core = {
    ...fakeCore(),
    read: async (query: { kind: string; ticketId?: string }) => {
      if (query.kind === "ticket") return tickets[query.ticketId!];
      if (query.kind === "health") return [];
      return undefined;
    },
    receive: async (trigger: { threadKeys: string[]; text: string }) => {
      received.push({ threadKeys: [...trigger.threadKeys], text: trigger.text });
      return { result: "accepted" };
    },
  } as unknown as ConsoleCore;
  await withServer({ core: () => core }, async (server) => {
    const origin = { "content-type": "application/json", origin: `http://127.0.0.1:${server.port}` };
    const post = (path: string, body: unknown) => send(server.port, path, { method: "POST", headers: loopback(server, origin), body: JSON.stringify(body) });

    const sayMissing = await post("/api/say", { text: "hi", clientMessageId: "m1", ticketId: "nope" });
    assert.equal(sayMissing.status, 404);
    assert.equal((sayMissing.json() as { error: string }).error, "unknown_ticket");

    // A Stopped Ticket's composer can only send to Main (#147), whichever source started the Ticket.
    const sayOther = await post("/api/say", { text: "why did it stop?", clientMessageId: "m2", ticketId: "forge1" });
    assert.equal(sayOther.status, 200);
    const sayMine = await post("/api/say", { text: "and this one?", clientMessageId: "m5", ticketId: "mine1" });
    assert.equal(sayMine.status, 200);
    // A follow-up from one Report's document names that Report, not only its Ticket: the Ticket may have sent several.
    assert.equal((await post("/api/say", { text: "add the old flags too", clientMessageId: "m6", ticketId: "mine1", report: { seq: 2, receivedAt: 1_700_000_000_000 } })).status, 200);
    assert.equal((await post("/api/say", { text: "and the docs", clientMessageId: "m7", ticketId: "forge1", report: { seq: 4, receivedAt: 1_700_000_000_000 } })).status, 200);
    const orphan = await post("/api/say", { text: "x", clientMessageId: "m8", report: { seq: 1, receivedAt: 1_700_000_000_000 } });
    assert.equal(orphan.status, 400, "a Report names the Ticket it belongs to");
    assert.deepEqual(received, [
      { threadKeys: ["user:home"], text: "About Ticket forge1:\nwhy did it stop?" },
      { threadKeys: ["user:t-mine1"], text: "and this one?" },
      { threadKeys: ["user:t-mine1"], text: "About Ticket mine1, Report #2:\nadd the old flags too" },
      { threadKeys: ["user:home"], text: "About Ticket forge1, Report #4:\nand the docs" },
    ], "Main never answers in a Thread another source owns; the console's own Ticket keeps its Thread");

    const deliverMissing = await post("/api/deliver", { text: "hi", clientMessageId: "m3", ticketId: "nope" });
    assert.equal(deliverMissing.status, 404);
    assert.equal((deliverMissing.json() as { error: string }).error, "unknown_ticket");

    const deliverOther = await post("/api/deliver", { text: "hi", clientMessageId: "m4", ticketId: "forge1" });
    assert.equal(deliverOther.status, 200, "deliver reaches a Ticket the user did not start");
  });
});

test("answer hands one message to the Ticket and closes every question id the card named", async () => {
  const calls: { readonly input: { readonly threadKeys: readonly string[]; readonly text: string }; readonly options: { readonly deliverTo?: string; readonly answers?: readonly string[] } }[] = [];
  const core = {
    ...fakeCore(),
    read: async (query: { kind: string; ticketId?: string }) => {
      if (query.kind === "ticket" && query.ticketId === "T1") return { startThread: "user:t-T1", start: { source: { entry: "user" } } };
      if (query.kind === "health") return [];
      return undefined;
    },
    receive: async (input: { threadKeys: readonly string[]; text: string }, options?: { deliverTo?: string; answers?: readonly string[] }) => {
      calls.push({ input, options: options ?? {} });
      return { result: "accepted", delivery: "delivered" };
    },
  } as unknown as ConsoleCore;
  await withServer({ core: () => core }, async (server) => {
    const origin = { "content-type": "application/json", origin: `http://127.0.0.1:${server.port}` };
    const post = (path: string, body: unknown) => send(server.port, path, { method: "POST", headers: loopback(server, origin), body: JSON.stringify(body) });

    const answered = await post("/api/answer", {
      ticketId: "T1",
      answers: [
        { questionId: "q1", text: "release/0.4" },
        { questionId: "q2", text: "a note" },
      ],
      clientMessageId: "a1",
    });
    assert.equal(answered.status, 200);
    assert.equal(calls.length, 1, "one request, one hand-over");
    assert.equal(calls[0]!.options.deliverTo, "T1");
    assert.deepEqual(calls[0]!.options.answers, ["q1", "q2"], "both questions close in the delivery's commit");
    assert.equal(calls[0]!.input.text, "- release/0.4\n- a note", "a multi-question answer keeps one line per answer");
    assert.deepEqual(calls[0]!.input.threadKeys, ["user:t-T1"]);

    const missing = await post("/api/answer", { ticketId: "nope", answers: [{ questionId: "q1", text: "x" }], clientMessageId: "a2" });
    assert.equal(missing.status, 404);
    assert.equal((missing.json() as { error: string }).error, "unknown_ticket");
    assert.equal(calls.length, 1, "an unknown Ticket writes nothing");
  });
});

test("no core open: every request that needs one answers unavailable, and access still answers", async () => {
  await withServer({ core: () => undefined }, async (server) => {
    const health = await send(server.port, "/api/health", { headers: loopback(server) });
    assert.equal(health.status, 503);
    assert.equal((health.json() as { error: string }).error, "unavailable");
    assert.equal((await send(server.port, "/api/access", { headers: loopback(server) })).status, 200, "access needs no core");
  });
});

test("a host assembled with no server config listens nowhere: that is what server.enabled false means", async () => {
  const main = scripted(() => say("ok"));
  const host = await startPivotHost({
    ...fauxModels(main),
    openStorage: async () => new MemoryStorage(),
    extensions: [],
    messengers: [],
    builtinExecutor: { workRoot: join(tmpdir(), "pivot-noserver-work"), agentHome: join(tmpdir(), "pivot-noserver-home") },
  });
  try {
    assert.equal(host.serverPort, undefined, "nothing bound a port");
  } finally {
    await host.close();
  }
});

test("the Extensions routes reach the panel, a change needs an Origin, and a refused change is a 400 with the reason", async () => {
  const calls: unknown[] = [];
  const entries = {
    list: async () => [{ id: "tool-read", package: "@pivot/coding-tools", enabled: true, scope: "both" as const, scopes: ["both", "main", "executor"] as const, builtin: true }],
    set: async (id: string, change: unknown) => {
      calls.push([id, change]);
      if (id === "nope") throw new EntryChangeError("not_found", "no extension entry nope");
      return { entry: { id, package: "@pivot/coding-tools", enabled: true, scope: "main" as const, scopes: ["both", "main", "executor"] as const, builtin: false }, applied: "swapping" as const };
    },
  };
  await withServer({ entries }, async (server) => {
    const list = await send(server.port, "/api/entries", { headers: loopback(server) });
    assert.equal(list.status, 200);
    assert.equal((list.json() as { items: { id: string }[] }).items[0]?.id, "tool-read");
    const body = JSON.stringify({ scope: "main" });
    const noOrigin = await send(server.port, "/api/entries/tool-read", { method: "POST", headers: loopback(server, { "content-type": "application/json" }), body });
    assert.equal(noOrigin.status, 403, "changing the settings file is a write: no Origin, no change");
    const origin = { "content-type": "application/json", origin: `http://127.0.0.1:${server.port}` };
    const changed = await send(server.port, "/api/entries/tool-read", { method: "POST", headers: loopback(server, origin), body });
    assert.equal(changed.status, 200);
    assert.equal((changed.json() as { applied: string }).applied, "swapping");
    const missing = await send(server.port, "/api/entries/nope", { method: "POST", headers: loopback(server, origin), body });
    assert.equal(missing.status, 404);
    assert.deepEqual(calls, [["tool-read", { scope: "main" }], ["nope", { scope: "main" }]]);
  });
  await withServer({}, async (server) => {
    assert.equal((await send(server.port, "/api/entries", { headers: loopback(server) })).status, 503, "a server with no settings file has no panel");
  });
});

test("the Models routes reach the panel, a change needs an Origin, and a refused model is a 400 that changed nothing", async () => {
  const calls: unknown[] = [];
  const row = (role: "main" | "executor", model: string) => ({ role, model: { provider: "faux-main", model }, source: "settings" as const, path: "/bot/config.json", inEffect: true });
  const roles = {
    list: async () => [row("main", "main-1"), { ...row("executor", "exec-1"), source: "settings" as const }],
    set: async (role: "main" | "executor", change: unknown) => {
      calls.push([role, change]);
      const chosen = (change as { model: { model: string } }).model.model;
      if (chosen === "main-9") throw new ModelChangeError("invalid_input", "the change was not written: models.main.model: the chosen model is not defined for the provider");
      return { row: row(role, chosen), applied: "live" as const };
    },
  };
  await withServer({ roles }, async (server) => {
    const list = await send(server.port, "/api/models", { headers: loopback(server) });
    assert.equal(list.status, 200);
    assert.deepEqual((list.json() as { roles: { role: string }[] }).roles.map((item) => item.role), ["main", "executor"]);
    const body = JSON.stringify({ role: "main", model: { provider: "faux-main", model: "main-2" } });
    const noOrigin = await send(server.port, "/api/models", { method: "POST", headers: loopback(server, { "content-type": "application/json" }), body });
    assert.equal(noOrigin.status, 403, "writing the settings file is a write: no Origin, no change");
    const origin = { "content-type": "application/json", origin: `http://127.0.0.1:${server.port}` };
    const changed = await send(server.port, "/api/models", { method: "POST", headers: loopback(server, origin), body });
    assert.equal(changed.status, 200);
    assert.equal((changed.json() as { applied: string }).applied, "live");
    assert.equal((changed.json() as { row: { model: { model: string } } }).row.model.model, "main-2");
    const refused = await send(
      server.port,
      "/api/models",
      { method: "POST", headers: loopback(server, origin), body: JSON.stringify({ role: "main", model: { provider: "faux-main", model: "main-9" } }) },
    );
    assert.equal(refused.status, 400);
    assert.match((refused.json() as { message: string }).message, /not written/);
    assert.deepEqual(calls, [
      ["main", { model: { provider: "faux-main", model: "main-2" } }],
      ["main", { model: { provider: "faux-main", model: "main-9" } }],
    ]);
  });
  await withServer({}, async (server) => {
    assert.equal((await send(server.port, "/api/models", { headers: loopback(server) })).status, 503, "a server with no settings file has no Models view");
  });
});

test("the Input route reads the mode and writes it back, needing an Origin; a refused mode is a 400 naming why", async () => {
  const calls: string[] = [];
  const row = (mode: "queue" | "steer") => ({ mode, source: "settings" as const, path: "/bot/config.json", inEffect: true });
  const input = {
    list: async () => row("queue"),
    set: async (mode: "queue" | "steer") => {
      calls.push(mode);
      if (mode === "queue") throw new InputChangeError("invalid_input", "the change was not written: /bot/config.json would not load");
      return { row: row(mode), applied: "live" as const };
    },
  };
  await withServer({ input }, async (server) => {
    const list = await send(server.port, "/api/input", { headers: loopback(server) });
    assert.equal(list.status, 200);
    assert.equal((list.json() as { input: { mode: string } }).input.mode, "queue");
    const body = JSON.stringify({ mode: "steer" });
    const noOrigin = await send(server.port, "/api/input", { method: "POST", headers: loopback(server, { "content-type": "application/json" }), body });
    assert.equal(noOrigin.status, 403, "writing the settings file is a write: no Origin, no change");
    const origin = { "content-type": "application/json", origin: `http://127.0.0.1:${server.port}` };
    const changed = await send(server.port, "/api/input", { method: "POST", headers: loopback(server, origin), body });
    assert.equal(changed.status, 200);
    assert.equal((changed.json() as { applied: string }).applied, "live");
    assert.equal((changed.json() as { row: { mode: string } }).row.mode, "steer");
    const refused = await send(server.port, "/api/input", { method: "POST", headers: loopback(server, origin), body: JSON.stringify({ mode: "queue" }) });
    assert.equal(refused.status, 400);
    assert.match((refused.json() as { message: string }).message, /not written/);
    const unknown = await send(server.port, "/api/input", { method: "POST", headers: loopback(server, origin), body: JSON.stringify({ mode: "join" }) });
    assert.equal(unknown.status, 400, "a mode that is neither of the two is refused before the panel is asked");
    assert.deepEqual(calls, ["steer", "queue"], "only a mode the file accepts reached the panel");
  });
  await withServer({}, async (server) => {
    assert.equal((await send(server.port, "/api/input", { headers: loopback(server) })).status, 503, "a server with no settings file has no Input view");
  });
});

test("a message's own mode reaches the core on every route that carries a person's words", async () => {
  const seen: { readonly path: string; readonly inputMode?: string }[] = [];
  const core = {
    ...fakeCore(),
    read: async (query: { kind: string; ticketId?: string }) => (query.kind === "ticket" ? { ticketId: query.ticketId, status: "working", startThread: "user:t", start: { source: { entry: "console" } } } : undefined),
    receive: async (_trigger: unknown, options?: { readonly inputMode?: string }) => {
      seen.push({ path: "receive", ...(options?.inputMode === undefined ? {} : { inputMode: options.inputMode }) });
      return { result: "accepted", disposition: { kind: "main-session", candidates: [], started: [], delivered: [] }, ...(options?.inputMode === undefined ? {} : { inputMode: options.inputMode }) };
    },
  } as unknown as ConsoleCore;
  await withServer({ core: () => core }, async (server) => {
    const origin = { "content-type": "application/json", origin: `http://127.0.0.1:${server.port}` };
    const post = (path: string, body: unknown) => send(server.port, path, { method: "POST", headers: loopback(server, origin), body: JSON.stringify(body) });
    const said = await post("/api/say", { text: "now please", clientMessageId: "m1", mode: "other" });
    assert.equal(said.status, 200);
    assert.equal((said.json() as { inputMode?: string }).inputMode, "other", "the answer says which mode the host resolved");
    assert.equal((await post("/api/deliver", { ticketId: "t-1", text: "and this", clientMessageId: "m2", mode: "steer" })).status, 200);
    assert.equal((await post("/api/answer", { ticketId: "t-1", answers: [{ questionId: "q1", text: "x" }], clientMessageId: "m3", mode: "queue" })).status, 200);
    assert.equal((await post("/api/say", { text: "as usual", clientMessageId: "m4" })).status, 200);
    assert.deepEqual(seen, [{ path: "receive", inputMode: "other" }, { path: "receive", inputMode: "steer" }, { path: "receive", inputMode: "queue" }, { path: "receive" }], "a message without a mode leaves the settings file to decide");
  });
});

test("the compaction routes: a read of the size, a request and an abort reach the core, and the writes need an Origin", async () => {
  jobCalls.length = 0;
  await withServer({}, async (server) => {
    const status = await send(server.port, "/api/compaction?conversation=main", { headers: loopback(server) });
    assert.equal(status.status, 200);
    assert.deepEqual(status.json(), { conversation: "main", tokens: 823_000, running: [] });

    const body = JSON.stringify({ requestId: "c1", instructions: "keep the ids" });
    const plain = { "content-type": "application/json" };
    assert.equal((await send(server.port, "/api/compaction", { method: "POST", headers: loopback(server, plain), body })).status, 403, "a write with no Origin");
    const origin = { ...plain, origin: `http://127.0.0.1:${server.port}` };
    const busy = await send(server.port, "/api/compaction", { method: "POST", headers: loopback(server, origin), body });
    assert.equal(busy.status, 200, "busy is the core's answer, not an HTTP error");
    assert.deepEqual(busy.json(), { result: "busy", running: [{ trigger: "threshold", blocking: false, attempt: 1 }] });
    const aborted = await send(server.port, "/api/compaction/abort", { method: "POST", headers: loopback(server, origin), body: JSON.stringify({ conversation: "T1" }) });
    assert.deepEqual(aborted.json(), { aborted: 1, blocking: 0 });
    assert.deepEqual(jobCalls, ['compact {"conversation":"main","requestId":"c1","instructions":"keep the ids"}', 'abortCompaction {"conversation":{"ticketId":"T1"}}']);
  });
});

test("POST /api/clear reaches the core, and needs an Origin like every write a person makes", async () => {
  jobCalls.length = 0;
  await withServer({}, async (server) => {
    const body = JSON.stringify({ requestId: "c1" });
    const plain = { "content-type": "application/json" };
    assert.equal((await send(server.port, "/api/clear", { method: "POST", headers: loopback(server, plain), body })).status, 403, "a write with no Origin");
    const origin = { ...plain, origin: `http://127.0.0.1:${server.port}` };
    const cleared = await send(server.port, "/api/clear", { method: "POST", headers: loopback(server, origin), body });
    assert.equal(cleared.status, 200);
    assert.deepEqual(cleared.json(), { result: "queued", at: 5_000 }, "the core's answer, queued or cleared, reaches the page");
    assert.deepEqual(jobCalls, ['clear {"requestId":"c1"}']);
  });
});

test("POST /api/withdraw reaches the core with the console's own source, for Main or for one Ticket", async () => {
  jobCalls.length = 0;
  await withServer({}, async (server) => {
    const plain = { "content-type": "application/json" };
    const body = JSON.stringify({ clientMessageId: "m2" });
    assert.equal((await send(server.port, "/api/withdraw", { method: "POST", headers: loopback(server, plain), body })).status, 403, "a write with no Origin");
    const origin = { ...plain, origin: `http://127.0.0.1:${server.port}` };
    const main = await send(server.port, "/api/withdraw", { method: "POST", headers: loopback(server, origin), body });
    assert.equal(main.status, 200);
    assert.deepEqual(main.json(), { result: "withdrawn" }, "the core's answer reaches the page");
    const ticket = await send(server.port, "/api/withdraw", { method: "POST", headers: loopback(server, origin), body: JSON.stringify({ ticketId: "T1", clientMessageId: "m3" }) });
    assert.equal(ticket.status, 200);
    assert.deepEqual(jobCalls, ['withdraw {"conversation":"main","source":{"entry":"user"},"triggerId":"m2"}', 'withdraw {"conversation":{"ticketId":"T1"},"source":{"entry":"user"},"triggerId":"m3"}']);
  });
});

// The console's update chip reads one route. With the check off the route still answers - a page asking it logs no
// failed request - and says `off`, which draws no chip, so the header is the one it drew before this existed.
test("GET /api/update carries the host's own update state, and says off where the check is switched off", async () => {
  const state: UpdateState = {
    kind: "checkout",
    channel: "dev",
    branch: "dev",
    behind: 2,
    ahead: 1,
    commits: [{ sha: "abc1234", subject: "fix(core): tell an Executor the handled report needs no reply" }],
    notes: ["새 항목"],
    needs: ["deps", "restart"],
    installOwed: true,
    buildOwed: false,
    versions: { installed: { version: "0.4.3", commit: "a".repeat(40) }, newest: { version: "0.4.4", commit: "b".repeat(40) } },
    restartNeeded: false,
    fetchedAt: 1_000,
    checkedAt: 2_000,
  };
  await withServer({ update: async () => state }, async (server) => {
    const read = await send(server.port, "/api/update", { headers: loopback(server) });
    assert.equal(read.status, 200);
    assert.deepEqual(read.json(), state, "the page draws exactly what the host counted");
  });
  await withServer({}, async (server) => {
    const off = await send(server.port, "/api/update", { headers: loopback(server) });
    assert.equal(off.status, 200, "switched off is an answer, so a page asking for it logs no failed request");
    assert.deepEqual(off.json(), updateOff());
    assert.equal((off.json() as UpdateState).kind, "off");
  });
});

// The chip's buttons are a write, so they carry an Origin and reach the host's own panel; a body that names no action, or
// one this host does not know, is refused before any work starts.
test("POST /api/update hands one action to the host, and refuses a body it cannot read", async () => {
  const asked: unknown[] = [];
  const origin = { "content-type": "application/json" };
  await withServer(
    {
      updateAction: async (action) => {
        asked.push(action);
        return { result: "started" };
      },
    },
    async (server) => {
      const post = (body: unknown, headers: Record<string, string> = {}) =>
        send(server.port, "/api/update", { method: "POST", headers: loopback(server, { ...origin, ...headers }), body: JSON.stringify(body) });
      const range = { base: "a".repeat(40), target: "b".repeat(40) };
      const headers = { origin: `http://127.0.0.1:${server.port}` };
      const applied = (await post({ action: "apply", ...range }, headers)).json() as { result: string };
      assert.equal(applied.result, "started");
      assert.deepEqual(asked, [{ kind: "apply", ...range }]);
      assert.equal((await post({ action: "apply", base: range.base }, headers)).status, 400);
      assert.equal((await post({ action: "apply", ...range, target: "origin/dev" }, headers)).status, 400);
      await post({ action: "restart", when: "after-work" }, { origin: `http://127.0.0.1:${server.port}` });
      assert.deepEqual(asked[1], { kind: "restart", when: "after-work" });
      await post({ action: "restart" }, { origin: `http://127.0.0.1:${server.port}` });
      assert.deepEqual(asked[2], { kind: "restart", when: "now" }, "a restart without a time is right now");
      await post({ action: "cancel" }, { origin: `http://127.0.0.1:${server.port}` });
      assert.deepEqual(asked[3], { kind: "cancel" });
      assert.equal((await post({ action: "apply" })).status, 403, "a write with no Origin");
      assert.equal((await post({ action: "install-everything" }, { origin: `http://127.0.0.1:${server.port}` })).status, 400);
      assert.equal((await post({ action: "restart", when: "tomorrow" }, { origin: `http://127.0.0.1:${server.port}` })).status, 400);
      assert.equal((await post({ action: "release-v1" }, headers)).status, 400);
      assert.equal(asked.length, 4, "a refused body starts nothing");
      await post({ action: "release-v1", pin: "chosen" }, headers);
      assert.deepEqual(asked[4], { kind: "release-v1", pin: "chosen" });
    },
  );
  await withServer({}, async (server) => {
    const refused = await send(server.port, "/api/update", { method: "POST", headers: loopback(server, { ...origin, origin: `http://127.0.0.1:${server.port}` }), body: JSON.stringify({ action: "apply" }) });
    assert.equal(refused.status, 503, "a host with no update panel answers unavailable rather than pretending");
  });
});
