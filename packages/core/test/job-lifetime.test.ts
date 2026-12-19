import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import { JobDoc, JobIndexDoc } from "../src/docs.ts";
import { createJobTask } from "../src/job-task.ts";
import { deleteDroppedFiles, processStartedAt } from "../src/jobs.ts";
import { ctx } from "./kit.ts";

const task = { input: { jobId: "j1" } };

test("#789: a watcher checks ps once per second and notices an exit between checks", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "watch-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const exit = join(dir, "exit");
  const job = { pid: process.pid, startedAt: await processStartedAt(process.pid), exit, out: "" };
  assert.ok(job.startedAt);
  let now = 0;
  const checks: number[] = [];
  const spawn = channel("tracing:child_process.spawn:start");
  const count = (event: unknown) => {
    if ((event as { options: { file: string } }).options.file === "ps") checks.push(now);
  };
  spawn.subscribe(count);
  t.after(() => { spawn.unsubscribe(count); });
  const record = { process: job, state: { kind: "running" } };
  const tx = { doc: (doc: unknown) => doc === JobDoc ? record : { running: ["j1"], recent: [] } };
  const rt = {
    signal: new AbortController().signal, now: () => now,
    snapshot: () => ({ ...record, process: { ...job } }),
    commit: (change: (tx: unknown) => unknown) => change(tx),
    setTimer(callback: () => void, ms: number) {
      assert.equal(ms, 200);
      now += ms;
      assert.ok(now <= 1200);
      if (now === 1200) void writeFile(exit, "7").then(callback);
      else callback();
    },
  };
  await createJobTask(() => assert.fail()).definition.phases.watch(task as never, rt as never, ctx);
  assert.deepEqual(record.state, { kind: "finished", exitCode: 7 });
  assert.equal(now, 1200, "the first exit-file poll after 1 s takes the exit code");
  assert.deepEqual(checks, [0, 1000]);
});

test("#790: interrupted cleanup retries both paths and leaves concurrent evictions pending", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cleanup-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = join(dir, "out");
  const exit = join(dir, "exit");
  await writeFile(out, "expired");
  await writeFile(exit, "0");
  const index = { dropped: ["j1"] };
  // A directory refuses non-recursive removal, leaving one pair for another delivery to retry.
  const blocked = { out: dir, exit: join(dir, "other-exit") };
  const tx = { doc: (doc: unknown, id: string) => doc === JobIndexDoc ? index : { id, process: id === "j3" ? blocked : { out, exit } } };
  let commits = 0;
  const harness = {
    async commit(change: (tx: unknown) => unknown) {
      const result = await change(tx);
      if (++commits === 1) throw new Error("interrupted after commit");
      if (commits === 2) index.dropped.push("j2");
      return result;
    },
  };
  const cleanup = () => deleteDroppedFiles({ harness } as never);
  await assert.rejects(cleanup, /interrupted/);
  assert.deepEqual(index.dropped, ["j1"], "a restart still sees the pending pair");
  await rm(exit);
  index.dropped.push("j3");
  await cleanup();
  assert.equal(existsSync(out), false);
  assert.deepEqual(index.dropped, ["j3", "j2"]);
});

test("#746: a person queued immediately before admission stays ahead of a Main job", async () => {
  const record = { state: { kind: "finished", exitCode: 0 }, owner: { kind: "main" }, origin: { kind: "none" }, process: { out: "" } };
  const items: { mode: string; requestId: string }[] = [];
  const doc = (token: unknown) => token === JobDoc ? record : token === InboxDoc ? { items: [...items] } : token === LiveDoc ? { run: { first: 1 } } : {};
  const entry = () => ({ model: [{ timestamp: 0 }] });
  const tx = { doc, entry };
  const person = () => { if (items.length === 0) items.push({ mode: "followUp", requestId: "person" }); };
  const submit = ({ whenBusy, requestId }: { whenBusy: string; requestId: string }) => {
    person();
    items.push({ mode: whenBusy, requestId });
  };
  const root = { id: 1, submit, admit: (_tx: unknown, input: Parameters<typeof submit>[0]) => submit(input) };
  const rt = {
    conversationId: 1, conversation: () => root, snapshot: doc, entry, now: () => 20_000,
    commit(change: (tx: unknown) => unknown) { person(); return change(tx); },
  };
  const admissions: unknown[] = [];
  const runtime = { root, harness: rt, observations: { admitted(request: string, facts: unknown) { admissions.push({ request, facts }); } } };
  await createJobTask(() => runtime as never).definition.phases.deliver(task as never, rt as never, ctx);
  assert.deepEqual(items, [{ mode: "followUp", requestId: "person" }, { mode: "followUp", requestId: "job:j1" }]);
  assert.deepEqual(admissions, [{ request: "job:j1", facts: { whenBusy: "followUp" } }]);
});
