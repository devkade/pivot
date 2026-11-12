// With no messenger and no Executor extension, a person says a task over the host's own HTTP server (POST /api/say)
// and reads Main's answer back through the same server (GET /api/tickets, GET /api/history). Real host assembly,
// real core, the built-in Executor with a real shell in a temp directory, faux models. The socket this suite drove
// until structure 11 is gone; every call here is a plain HTTP request.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { startPivotHost } from "@pivot/host";
import { call, fauxModels, observedTelemetry, parseTrigger, say, scripted } from "../kit.ts";
import { ASK, INSTANCE, RESULT_TEXT } from "./shared.ts";

interface Answer {
  readonly status: number;
  readonly body: string;
}

function request(port: number, method: string, path: string, body?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { host: `127.0.0.1:${port}` };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      headers.origin = `http://127.0.0.1:${port}`;
    }
    const req = httpRequest({ host: "127.0.0.1", port, path, method, headers, setHost: false }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

test("a person says a task over POST /api/say and reads Main's answer through GET /api/history", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-operator-e2e-"));
  const main = scripted((messages) => {
    const last = messages.at(-1)!;
    if (last.role === "toolResult") return say("started");
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" });
    const report = /^\[report ticket (\S+)\] state: \w+; answer in plain text in this conversation\n([^\n]*)/.exec(last.text);
    return say(report ? `The result: ${report[2]}` : "ok");
  });
  const exec = scripted((messages) =>
    messages.at(-1)!.role === "toolResult" ? say("finished") : call("report", { state: "ready", text: RESULT_TEXT, evidence: "cat hello.txt printed hi" }),
  );
  const telemetry = observedTelemetry();
  const host = await startPivotHost({
    ...fauxModels(main, exec).config,
    openStorage: () => openNodeSqliteStorage(join(dir, "pivot.sqlite")),
    telemetry,
    extensions: [],
    messengers: [],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    server: { identity: { instance: INSTANCE, home: "~", defaultHome: true }, door: { kind: "loopback", port: 0 } },
  });
  const port = host.serverPort!;
  try {
    assert.ok(port > 0, "the server bound a port");

    const said = await request(port, "POST", "/api/say", JSON.stringify({ text: ASK, clientMessageId: "m1" }));
    assert.equal(said.status, 200);
    assert.equal((JSON.parse(said.body) as { result: string }).result, "accepted");

    await telemetry.waitEnded("pivot.ticket");

    const tickets = await request(port, "GET", "/api/tickets");
    assert.equal(tickets.status, 200);
    const list = JSON.parse(tickets.body) as { items: { ticketId: string; status: string }[] };
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0]!.status, "completed");
    assert.ok(existsSync(join(dir, "work", list.items[0]!.ticketId)), "the Ticket ran on the built-in Executor in its work directory");

    const history = await request(port, "GET", "/api/history?conversation=main");
    assert.equal(history.status, 200);
    const page = JSON.parse(history.body) as { items: { kind: string; text: string }[] };
    assert.ok(page.items.some((entry) => entry.kind === "assistant" && entry.text === `The result: ${RESULT_TEXT}`), "Main's answer reached the history over HTTP");
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});
