// A signed webhook end to end: an outside system POSTs to the host's own HTTP server, the extension verifies the
// sender, the Trigger it emits reaches the core, Main hands the work over and a Ticket runs it. Real host assembly,
// real core, the built-in Executor with a real shell in a temp directory, faux models.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { request as httpRequest } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { startPivotHost } from "@pivot/host";
import { entryId, threadKey, verifyHmac, type WebhookAPI, type WebhookTrigger } from "@pivot/extension-api";
import { call, fauxModels, observedTelemetry, parseReport, parseTrigger, say, scripted } from "../kit.ts";

const OPTIONS = { timeout: 60_000 };
const SECRET = "pivot-e2e-webhook-secret";
const ENTRY = entryId("forge");
const RESULT = "the build log says the disk filled up";

interface Answer {
  readonly status: number;
  readonly body: string;
}

function post(port: number, path: string, body: string, headers: Record<string, string>): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "POST", headers: { host: `127.0.0.1:${port}`, ...headers }, setHost: false }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

const sign = (body: string): string => `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

// The extension a package would ship: one public route that authenticates its own sender, then emits a Trigger.
function forgeWebhook(): WebhookAPI {
  return {
    kind: "webhook",
    routes: [
      {
        trust: "public",
        path: "/build",
        methods: ["POST"],
        async handle(request) {
          const sender = verifyHmac(request.raw, request.headers["x-forge-signature"], SECRET);
          if (sender === undefined) return { status: 401, body: { error: "bad signature" } };
          const event = JSON.parse(Buffer.from(request.raw).toString("utf8")) as { id: string; text: string };
          await request.emit?.({
            triggerId: event.id,
            threadKeys: [threadKey(`forge:build-${event.id}`)],
            author: { id: "forge-ci" },
            text: event.text,
            addressed: true,
            receivedAt: Date.now(),
            raw: { id: event.id },
          } as WebhookTrigger);
          return { status: 202, verified: sender, body: { taken: event.id } };
        },
      },
    ],
  };
}

test("a signed webhook becomes a Trigger and a Ticket; an unsigned one becomes nothing", OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-webhook-e2e-"));
  const main = scripted((messages) => {
    const last = messages.at(-1)!;
    const report = parseReport(last.text);
    if (report) return say(`done: ${report.body}`);
    const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
    if (trigger && trigger.body.includes("build failed")) return call("create_ticket", { triggerRef: trigger.ref, brief: trigger.body });
    return say("ok");
  });
  const exec = scripted((messages) => {
    const results = messages.filter((m) => m.role === "toolResult");
    if (results.length === 0) return call("report", { state: "ready", text: RESULT, evidence: "read the build log" });
    return say("done");
  });
  const telemetry = observedTelemetry();
  const storage = new MemoryStorage();
  const { config: models } = fauxModels(main, exec);
  const host = await startPivotHost({
    ...models,
    openStorage: async () => storage,
    telemetry,
    extensions: [],
    messengers: [],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    server: {
      identity: { instance: "test-instance", home: "~", defaultHome: true },
      door: { kind: "loopback", port: 0 },
      webhooks: new Map([[ENTRY, forgeWebhook()]]),
    },
  });
  const port = host.serverPort!;
  try {
    assert.ok(port > 0, "the server bound a port");

    const payload = JSON.stringify({ id: "build-41", text: "build failed on main: see the log" });
    const unsigned = await post(port, "/webhooks/forge/build", payload, { "content-type": "application/json" });
    assert.equal(unsigned.status, 401, "an unsigned sender gets no 2xx");

    const signed = await post(port, "/webhooks/forge/build", payload, { "content-type": "application/json", "x-forge-signature": sign(payload) });
    assert.equal(signed.status, 202);
    assert.deepEqual(JSON.parse(signed.body), { taken: "build-41" });

    await telemetry.waitEnded("pivot.ticket");
    const core = host.current()!.core;
    const tickets = await core.read({ kind: "tickets", limit: 25 });
    assert.equal(tickets.total, 1, "the signed webhook started exactly one Ticket");
    const view = (await core.read({ kind: "ticket", ticketId: tickets.items[0]!.ticketId }))!;
    assert.equal(view.start.source.entry, ENTRY, "the Trigger was written under the entry the route is mounted on");
    assert.equal(view.start.triggerId, "build-41", "the Trigger id the route gave");
    assert.match(view.brief, /build failed on main/, "the webhook's text is what Main handed over");
    assert.equal(view.outcome?.text, RESULT);

    const again = await post(port, "/webhooks/forge/build", payload, { "content-type": "application/json", "x-forge-signature": sign(payload) });
    assert.equal(again.status, 202, "the same delivery again is taken");
    assert.equal((await core.read({ kind: "tickets", limit: 25 })).total, 1, "and starts nothing twice: the core dedupes by entry and triggerId");
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});
