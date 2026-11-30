// Reopen a saved job task at each checkpoint after its kill committed but before its process was signalled.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { test } from "node:test";
import type { DocumentId, TaskId } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { JobRecordValue } from "../src/docs.ts";
import { processStartedAt } from "../src/jobs.ts";
import { ctx, say, scripted, startPivot, withTimeout } from "./kit.ts";
import { profileExecutor, shield } from "./recovery-kit.ts";

async function saveInterruptedKill(storage: MemoryStorage, phase: "watch" | "handover" | "deliver", job: JobRecordValue) {
  const { items: [main] } = await storage.scanConversations({}, 1, undefined, ctx);
  assert.ok(main);
  const taskId = await storage.mintId<TaskId<null>>();
  await storage.commit([[
    {
      type: "document.create",
      record: { id: await storage.mintId<DocumentId>(), kind: "pivot.job", key: job.id, scope: { kind: "session" } },
      content: { kind: "base", version: 1, value: job },
    },
    {
      type: "task",
      value: {
        id: taskId, conversationId: main.id, kind: "pivot.job", version: 1, input: { jobId: job.id },
        background: true, abortRequested: false, state: { status: "running", checkpoint: { phase } },
      },
    },
  ]], () => {}, ctx);
}

for (const phase of ["watch", "handover", "deliver"] as const) {
  test(`reopening a killed job at ${phase} finishes the interrupted kill (#47)`, { timeout: 15_000 }, async (t) => {
    const storage = new MemoryStorage();
    const main = scripted(() => say("ok"));
    const options = { storage: shield(storage), main, executor: profileExecutor({ submit: true }).extension };
    const first = await startPivot(options);
    await first.stop();

    const child = spawn("/bin/sleep", ["60"], { detached: true, stdio: "ignore" });
    const exited = once(child, "exit");
    t.after(async () => {
      child.kill("SIGKILL");
      await exited;
    });
    assert.ok(child.pid);
    const startedAt = await processStartedAt(child.pid);
    assert.ok(startedAt);
    await saveInterruptedKill(storage, phase, {
      id: "j1", command: "sleep 60", process: { pid: child.pid, startedAt, out: "/dev/null", exit: join("/dev/null", "exit") },
      owner: { kind: "main" }, origin: { kind: "none" }, startedAtMs: 0, handoverAtMs: 0,
      state: { kind: "killed", reason: "test stop" },
    });

    const reopened = await startPivot(options);
    try {
      await withTimeout(main.whenCalls(1), "Main to receive the job result");
      assert.match(main.calls[0]!.text, /\[job j1 killed\] test stop/);
      const [, signal] = await withTimeout(exited, `the resumed ${phase} checkpoint to kill its process`, 2_000);
      assert.equal(signal, "SIGKILL");
    } finally {
      await reopened.stop();
    }
  });
}
