import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { connectOperator, startPivotHost } from "@pivot/host";
import { withTimeout } from "../discord-fake.ts";
import { call, fauxModels, parseTrigger, say, scripted } from "../kit.ts";
import { ASK, INSTANCE, RESULT_TEXT, socketPath } from "./shared.ts";

test("with no messenger and no Executor extension, a client says a task over the socket and sees Main's answer through follow", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-operator-e2e-"));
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
  const host = await startPivotHost({
    ...fauxModels(main, exec).config,
    openStorage: () => openNodeSqliteStorage(join(dir, "pivot.sqlite")),
    extensions: [],
    messengers: [],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    operator: { socketPath: socketPath(dir), instance: INSTANCE },
  });
  try {
    const client = await connectOperator(socketPath(dir));
    let resolveAnswer!: (text: string) => void;
    const answered = new Promise<string>((resolve) => {
      resolveAnswer = resolve;
    });
    await client.subscribe("chat", "follow", { conversation: "main" }, (update) => {
      for (const entry of (update as { entries: { kind: string; text: string }[] }).entries) {
        if (entry.kind === "assistant" && entry.text.startsWith("The result:")) resolveAnswer(entry.text);
      }
    });
    const said = await client.call<{ result: string }>("chat", "say", { text: ASK, clientMessageId: "m1" });
    assert.equal(said.result, "accepted");
    assert.equal(await withTimeout(answered, "Main's answer through follow"), `The result: ${RESULT_TEXT}`);

    const list = await client.call<{ items: { ticketId: string; status: string }[] }>("tickets", "list", {});
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0]!.status, "completed");
    assert.ok(existsSync(join(dir, "work", list.items[0]!.ticketId)), "the Ticket ran on the built-in Executor in its work directory");
    await client.close();
  } finally {
    await host.close();
  }
  assert.equal(existsSync(socketPath(dir)), false, "close removed the socket");
  rmSync(dir, { recursive: true, force: true });
});
