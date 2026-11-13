// The token split is read from Pivot's own database: prove it separates Main from an Executor even when both ran the
// same model, and that a Ticket's Executor conversation is found through the task that owns it.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { usageFromPivotDatabase } from "./usage.ts";

const assistant = (usage: { input: number; output: number; cacheRead?: number; cacheWrite?: number; cost?: number }, content: unknown[] = [{ type: "text", text: "ok" }]) =>
  JSON.stringify({
    kind: "pi.assistant",
    model: [{ role: "assistant", content, usage: { input: usage.input, output: usage.output, cacheRead: usage.cacheRead ?? 0, cacheWrite: usage.cacheWrite ?? 0, totalTokens: usage.input + usage.output, cost: { total: usage.cost ?? 0 } } }],
  });

const toolCallOnly = [{ type: "toolCall", name: "bash", id: "call_1", arguments: {} }];

test("tokens split by conversation, sharing one model", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bench-usage-"));
  const path = join(dir, "pivot.sqlite");
  try {
    const db = new DatabaseSync(path);
    db.exec(`
      CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER, record TEXT);
      CREATE TABLE conversations (id INTEGER PRIMARY KEY, owner_conversation_id INTEGER, owner_task_id INTEGER, record TEXT);
      CREATE TABLE tasks (id INTEGER PRIMARY KEY, conversation_id INTEGER, kind TEXT, record TEXT);
    `);
    const conversation = db.prepare("INSERT INTO conversations (id, owner_conversation_id, owner_task_id, record) VALUES (?, ?, ?, ?)");
    conversation.run(1, null, null, JSON.stringify({ id: 1 }));
    conversation.run(21, 1, 17, JSON.stringify({ id: 21, owner: { conversationId: 1, taskId: 17 } }));
    // A retried Ticket period opens a second conversation owned by another task under the Ticket's task.
    conversation.run(22, 1, 19, JSON.stringify({ id: 22, owner: { conversationId: 1, taskId: 19 } }));
    const task = db.prepare("INSERT INTO tasks (id, conversation_id, kind, record) VALUES (?, ?, ?, ?)");
    task.run(17, 1, "pivot.ticket", JSON.stringify({ id: 17, kind: "pivot.ticket", input: { ticketId: "t1" } }));
    task.run(19, 1, "pi.retry", JSON.stringify({ id: 19, kind: "pi.retry", owner: 17 }));
    const entry = db.prepare("INSERT INTO entries (conversation_id, record) VALUES (?, ?)");
    // Main: a text turn and a tool-call-only turn (the one a rendered entry cannot cost).
    entry.run(1, assistant({ input: 100, output: 10, cost: 0.5 }));
    entry.run(1, assistant({ input: 50, output: 5, cacheRead: 40 }, toolCallOnly));
    // Executor, same model: two turns, one of them the retried period.
    entry.run(21, assistant({ input: 300, output: 30 }));
    entry.run(21, assistant({ input: 200, output: 20 }, toolCallOnly));
    entry.run(22, assistant({ input: 7, output: 1 }));
    entry.run(21, JSON.stringify({ kind: "pi.user", model: [{ role: "user", content: "no usage here" }] }));
    db.close();

    const split = usageFromPivotDatabase(path);
    assert.deepEqual(split.main, { requests: 2, input: 150, output: 15, cacheRead: 40, cacheWrite: 0, cost: 0.5 });
    assert.deepEqual(split.executor, { requests: 3, input: 507, output: 51, cacheRead: 0, cacheWrite: 0, cost: 0 });
    assert.deepEqual(split.tickets, { t1: { requests: 3, input: 507, output: 51, cacheRead: 0, cacheWrite: 0, cost: 0 } });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a conversation that names no Ticket still counts as an Executor's", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bench-usage-"));
  const path = join(dir, "pivot.sqlite");
  try {
    const db = new DatabaseSync(path);
    db.exec(`
      CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER, record TEXT);
      CREATE TABLE conversations (id INTEGER PRIMARY KEY, owner_conversation_id INTEGER, owner_task_id INTEGER, record TEXT);
      CREATE TABLE tasks (id INTEGER PRIMARY KEY, conversation_id INTEGER, kind TEXT, record TEXT);
    `);
    db.prepare("INSERT INTO conversations (id, owner_conversation_id, owner_task_id, record) VALUES (?, ?, ?, ?)").run(1, null, null, "{}");
    db.prepare("INSERT INTO conversations (id, owner_conversation_id, owner_task_id, record) VALUES (?, ?, ?, ?)").run(5, 1, 3, "{}");
    db.prepare("INSERT INTO tasks (id, conversation_id, kind, record) VALUES (?, ?, ?, ?)").run(3, 1, "pi.other", "{}");
    db.prepare("INSERT INTO entries (conversation_id, record) VALUES (?, ?)").run(5, assistant({ input: 9, output: 3 }));
    db.close();

    const split = usageFromPivotDatabase(path);
    assert.equal(split.main.requests, 0);
    assert.deepEqual(split.executor, { requests: 1, input: 9, output: 3, cacheRead: 0, cacheWrite: 0, cost: 0 });
    assert.deepEqual(split.tickets, {});
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
