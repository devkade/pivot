// A person takes a message back before it runs, over the host's own HTTP API and against the real core: the message never
// reaches the model, neither in Main nor in a Ticket's Executor, and the answer says when a message is already too far in
// to take back. The models are faux (a turn is held open), everything else is the host, the core and the built-in Executor.
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { startPivotHost } from "@pivot/host";
import { call, deferred, fauxModels, parseTrigger, say, scripted, withTimeout } from "../kit.ts";

const OPTIONS = { timeout: 60_000 };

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

async function hostOf(dir: string, main: ReturnType<typeof scripted>, exec: ReturnType<typeof scripted>) {
  return startPivotHost({
    ...fauxModels(main, exec).config,
    openStorage: () => openNodeSqliteStorage(join(dir, "pivot.sqlite")),
    extensions: [],
    messengers: [],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    replyNudge: false,
    server: { identity: { instance: "withdraw-e2e", home: "~", defaultHome: true }, door: { kind: "loopback", port: 0 } },
  } as never);
}

// The kit records the last message of every model call: a message the model read is that call's last message.
const seen = (model: ReturnType<typeof scripted>, text: string): boolean => model.calls.some((message) => message.text.includes(text));

for (const mode of ["queue", "steer"] as const) {
test(`Main never reads a withdrawn ${mode} message`, OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-withdraw-main-"));
  const gate = deferred();
  const started = deferred();
  const main = scripted(async (messages) => {
    if (main.calls.length === 1) {
      started.resolve();
      await gate.promise;
      return call("read_tickets", {});
    }
    const trigger = parseTrigger(messages.at(-1)?.text ?? "");
    return say(trigger === undefined ? "done" : `done: ${trigger.body}`);
  });
  const exec = scripted(() => say("idle"));
  const host = await hostOf(dir, main, exec);
  const port = host.serverPort!;
  try {
    const first = await request(port, "POST", "/api/say", JSON.stringify({ text: "first message", clientMessageId: "m1" }));
    assert.equal(first.status, 200);
    await withTimeout(started.promise, "Main's first request");

    const second = await request(port, "POST", "/api/say", JSON.stringify({ text: "take this one back", clientMessageId: "m2", mode }));
    assert.equal(second.status, 200);
    assert.equal((JSON.parse(second.body) as { inputMode?: string }).inputMode, mode);

    const withdrawn = await request(port, "POST", "/api/withdraw", JSON.stringify({ clientMessageId: "m2" }));
    assert.equal(withdrawn.status, 200);
    assert.deepEqual(JSON.parse(withdrawn.body), { result: "withdrawn" });

    // A retry of the same withdrawal says the same thing and changes nothing.
    const again = await request(port, "POST", "/api/withdraw", JSON.stringify({ clientMessageId: "m2" }));
    assert.deepEqual(JSON.parse(again.body), { result: "withdrawn" });

    gate.resolve();
    await main.whenCalls(2);
    // A message that already ran cannot be taken back, and the answer says so.
    const done = await request(port, "POST", "/api/say", JSON.stringify({ text: "this one runs", clientMessageId: "m3" }));
    assert.equal(done.status, 200);
    await withTimeout(
      (async () => {
        while (!seen(main, "this one runs")) await new Promise((resolve) => setTimeout(resolve, 25));
      })(),
      "the third message to reach the model",
    );
    assert.equal(seen(main, "take this one back"), false);
    const late = await request(port, "POST", "/api/withdraw", JSON.stringify({ clientMessageId: "m3" }));
    assert.equal(late.status, 200);
    assert.ok(["placed", "settled"].includes((JSON.parse(late.body) as { result: string }).result), `a message the model read is not withdrawn, got ${late.body}`);
  } finally {
    gate.resolve();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});

}

for (const [mode, answering] of [["queue", false], ["steer", false], ["queue", true]] as const) {
test(`the Executor never reads a withdrawn ${mode} ${answering ? "answer" : "delivery"}`, OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-withdraw-ticket-"));
  const execGate = deferred();
  const execStarted = deferred();
  const main = scripted(async (messages) => {
    const trigger = parseTrigger(messages.at(-1)?.text ?? "");
    if (trigger !== undefined && /make a ticket/.test(trigger.body)) return call("create_ticket", { triggerRef: trigger.ref, brief: "make a ticket" });

    return say("ok");
  });
  const exec = scripted(async () => {
    if (exec.calls.length === 1 && answering) return call("report", { state: "progress", text: "Need scope", question: "Which branch?", blocking: true });
    if (exec.calls.length === (answering ? 2 : 1)) {
      execStarted.resolve();
      await execGate.promise;
      return say("finished without reporting");
    }
    return call("report", { state: "ready", text: "done again", evidence: "ok" });
  });
  const host = await hostOf(dir, main, exec);
  const port = host.serverPort!;
  try {
    await request(port, "POST", "/api/say", JSON.stringify({ text: "make a ticket please", clientMessageId: "t1" }));
    let ticketId = "";
    await withTimeout(
      (async () => {
        while (ticketId === "") {
          const list = JSON.parse((await request(port, "GET", "/api/tickets")).body) as { items: { ticketId: string }[] };
          ticketId = list.items[0]?.ticketId ?? "";
          if (ticketId === "") await new Promise((resolve) => setTimeout(resolve, 25));
        }
      })(),
      "the Ticket to open",
    );
    await withTimeout(execStarted.promise, "the Executor's first request");

    const text = "ticket message to take back";
    const message = answering ? { answers: [{ questionId: "q1", text }] } : { text };
    const ticket = () => host.current()!.core.read({ kind: "ticket", ticketId });
    const before = await ticket();
    const delivered = await request(port, "POST", answering ? "/api/answer" : "/api/deliver", JSON.stringify({ ticketId, ...message, clientMessageId: "d1", mode }));
    assert.equal(delivered.status, 200, delivered.body);
    assert.deepEqual((await ticket())?.questions, []);
    const withdrawn = await request(port, "POST", "/api/withdraw", JSON.stringify({ ticketId, clientMessageId: "d1" }));
    assert.equal(withdrawn.status, 200);
    assert.deepEqual(JSON.parse(withdrawn.body), { result: "withdrawn" }, "the delivery was still waiting, so the Executor gave it back");

    if (answering) {
      assert.equal(before?.status, "blocked");
      assert.deepEqual((await ticket())?.questions, before.questions);
      assert.equal((await ticket())?.status, "blocked");
      const replacement = await request(port, "POST", "/api/answer", JSON.stringify({ ticketId, answers: [{ questionId: "q1", text: "use replacement branch" }], clientMessageId: "d2", mode }));
      assert.equal(replacement.status, 200, replacement.body);
      assert.deepEqual((await ticket())?.questions, []);
    }
    execGate.resolve();
    await exec.whenCalls(answering ? 3 : 2);
    assert.equal(seen(exec, text), false);
    if (answering) assert.match(exec.calls[2]!.text, /use replacement branch/);
    else assert.match(exec.calls[1]!.text, /report/i, "the original run still gets its self-check");
  } finally {
    execGate.resolve();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});
}
