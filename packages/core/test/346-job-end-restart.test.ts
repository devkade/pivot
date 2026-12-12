// #346: a job's end handed to an Executor is a delivery of the open period: it is recorded in the ledger, so a restart that cuts
// the Executor's run short (the built-in Executor keeps its self-check and its provider-retry waits in memory) hands it over
// again with the same key, though the job itself is terminal.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DocumentId, TaskId } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { ExecutorExtension } from "@pivot/extension-api";
import { waitUntil } from "@pivot/extension-api/testing";
import type { JobRecordValue } from "../src/docs.ts";
import { ticketIdOf } from "../src/ids.ts";
import { CONSOLE_SOURCE, consoleTrigger, ctx, mainThatAnswersInText, startPivot } from "./kit.ts";
import { shield } from "./recovery-kit.ts";

async function saveJobAtDeliver(storage: MemoryStorage, job: JobRecordValue): Promise<void> {
  const { items: [main] } = await storage.scanConversations({}, 1, undefined, ctx);
  assert.ok(main);
  await storage.commit([[
    {
      type: "document.create",
      record: { id: await storage.mintId<DocumentId>(), kind: "pivot.job", key: job.id, scope: { kind: "session" } },
      content: { kind: "base", version: 1, value: job },
    },
    {
      type: "task",
      value: {
        id: await storage.mintId<TaskId<null>>(), conversationId: main.id, kind: "pivot.job", version: 1, input: { jobId: job.id },
        background: true, abortRequested: false, state: { status: "running", checkpoint: { phase: "deliver" } },
      },
    },
  ]], () => {}, ctx);
}

test("a job's end handed to an Executor is re-driven with its key after a restart, though the job is terminal", { timeout: 30_000 }, async () => {
  const storage = new MemoryStorage();
  const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
  const delivered: string[] = [];
  let started = 0;
  const executor: ExecutorExtension = {
    kind: "executor", name: "recording", description: "Records the keys it is handed",
    async start() { started += 1; },
    async deliver(_ticket, _text, _context, { key }) { delivered.push(key); },
    async stop() {},
  };
  const options = { main: mainThatAnswersInText(), executor, messengerless: true, storage: shield(storage) };

  const first = await startPivot(options);
  await first.core.receive(consoleTrigger("m1", "work"));
  await waitUntil(() => started > 0, "the Ticket's first start");
  await first.stop();

  await saveJobAtDeliver(storage, {
    id: "j1", command: "true", process: { pid: 2_000_000_000, startedAt: "0", out: "/dev/null", exit: "/dev/null" },
    owner: { kind: "ticket", ticketId }, origin: { kind: "none" }, startedAtMs: 0, state: { kind: "finished", exitCode: 0 }, endedAtMs: 1,
  } as JobRecordValue);

  // The second open runs the job's deliver phase: the job ends terminal, and the Executor was handed its end once.
  const second = await startPivot(options);
  try {
    await waitUntil(() => delivered.includes("job:j1"), "the job's end to reach the Executor");
  } finally {
    await second.stop();
  }
  const before = delivered.length;

  // The third has no job task left to run: only the period's ledger can hand it over again.
  const third = await startPivot(options);
  try {
    await waitUntil(() => delivered.length > before, "Recovery to hand the job's end over again");
    assert.equal(delivered.at(-1), "job:j1", "the same key, so the Executor treats it as one delivery");
  } finally {
    await third.stop();
  }
});
