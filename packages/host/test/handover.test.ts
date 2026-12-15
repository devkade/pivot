import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { SourceContext, TriggerAPI } from "@pivot/extension-api";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { commitScheduleState, createSchedule, fireIdOf } from "@pivot/extension-schedule";
import { createManualClock, NOTIFY_THREAD } from "@pivot/extension-schedule/testing";
import { runMigrate } from "../src/migrate.ts";
import { handoverFiles } from "../src/supervisor-handover.ts";
import { claimHome } from "../src/storage.ts";
import { preparePivotHost } from "../src/assemble.ts";
import { deferred, fauxModels, say, scripted } from "./kit.ts";

test("a missing PID does not authorize migration while another writer holds the home", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "handover-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bot = join(home, "bot");
  await mkdir(bot);
  const release = claimHome(bot);
  try {
    assert.throws(() => claimHome(bot), /another process owns/);
    const errors: string[] = [];
    assert.equal(await runMigrate({ home, env: { PIVOT_HOME: home }, log() {}, error: (line) => errors.push(line) }), 1);
    assert.match(errors.join(""), /exclusive access/);
  } finally {
    release();
  }
  claimHome(bot)();
});

test("refreshing only the UI keeps the server sources of the recovery generation", async t => {
  const parent = await mkdtemp(join(tmpdir(), "web-recovery-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const repo = join(parent, "repo");
  const app = "packages/console/dist/app.js";
  const server = "extensions/sync/src/index.ts";
  for (const dir of ["packages/console/dist", "extensions/sync/src", "node_modules/.pnpm"]) await mkdir(join(repo, dir), { recursive: true });
  for (const file of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "node_modules/.pnpm/lock.yaml", app, server]) await writeFile(join(repo, file), "{}");
  const files = await handoverFiles(repo, parent, "base", 5001);
  await writeFile(join(repo, server), "unapplied");
  await writeFile(join(repo, app), "new UI");
  await files.refresh?.(false);
  assert.equal(await readFile(join(files.backup, app), "utf8"), "new UI");
  assert.equal(await readFile(join(files.backup, server), "utf8"), "{}");
  await files.close();
});

test("a diagnostic journal append failure leaves the stage record standing and is reported", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "journal-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const repo = join(parent, "repo");
  for (const dir of ["packages", "packages/console/dist", "extensions", "extensions/sync/src", "node_modules/.pnpm"]) await mkdir(join(repo, dir), { recursive: true });
  for (const file of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "node_modules/.pnpm/lock.yaml", "packages/console/dist/app.js", "extensions/sync/src/index.ts"]) await writeFile(join(repo, file), "{}");
  const reported: string[] = [];
  // The journal's own error surface is what the fix adds; the signature below is that call shape.
  const withJournalReport = handoverFiles as unknown as (
    repo: string, parent: string, version: string, port: number | undefined, checkout: string, onJournalError: (line: string) => void,
  ) => ReturnType<typeof handoverFiles>;
  const files = await withJournalReport(repo, parent, "base", undefined, repo, (line) => reported.push(line));
  // Something unusable stands where the journal file goes, so every append fails while the stage record still writes.
  await mkdir(join(parent, "handover-journal.jsonl"));
  const gate = { target: "next", ok: true, output: "" };
  const discard = files.stage(gate.target);
  await files.record("preparing", 1, gate);
  assert.equal(JSON.parse(await readFile(join(parent, "handover.json"), "utf8")).stage, "preparing", "the authoritative stage record was written");
  assert.match(reported.join("\n"), /handover journal.*preparing/, "the failed append is reported with its stage");
  await files.record("active", 2, gate);
  assert.equal(JSON.parse(await readFile(join(parent, "handover.json"), "utf8")).stage, "active");
  assert.equal(reported.length, 2, "each failed append is reported once");
  await discard();
  await files.close();
});

test("the private install survives cancellation and follows the activated recovery tree", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "rollback-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const repo = join(parent, "repo");
  for (const dir of ["packages", "extensions", "node_modules/.pnpm"]) await mkdir(join(repo, dir), { recursive: true });
  for (const file of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "node_modules/.pnpm/lock.yaml"]) await writeFile(join(repo, file), "{}");
  const files = await handoverFiles(repo, parent, "base", undefined);
  const initial = files.backup;
  await writeFile(join(initial, "node_modules", "private"), "saved");
  const gate = { target: "next", ok: true, output: "" };
  const stale = files.stage("earlier");
  for (const end of ["cancelled", "active"] as const) {
    const discard = files.stage(gate.target);
    if (end === "cancelled") await stale();
    await files.record("preparing", 1, gate);
    await files.record("draining", 1, gate);
    await files.record(end, 2, gate);
    await discard();
    assert.equal((await readdir(parent)).filter((name) => name.startsWith("generation-")).length, 1);
    assert.equal(files.backup === initial, end === "cancelled");
    assert.equal(await readFile(join(files.backup, "node_modules", "private"), "utf8"), "saved");
  }
  await files.close();
});

for (const mode of [undefined, "handover"] as const) test(`${mode ?? "reload"} waits for the schedule commit, then the next owner deduplicates the uncommitted slot`, { timeout: 15000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "handover-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const due = 1765000000000;
  const clock = createManualClock(due);
  const ids: string[] = [];
  const committing = deferred();
  const finish = deferred();
  const reply = deferred();
  const main = scripted(() => say("done"));
  const models = fauxModels({ ...main, factory: async (...args) => {
    const answer = await main.factory(...args);
    await reply.promise;
    return answer;
  } });
  async function boot(first: boolean) {
    const executor = createFakeExecutor();
    let store: SourceContext["store"] | undefined;
    const schedule = createSchedule({ entry: "schedule", clock, notifyThread: NOTIFY_THREAD });
    const source: TriggerAPI = {
      ...schedule,
      start(receive, context) {
        store = context.store;
        return schedule.start(async (trigger) => {
          ids.push(trigger.triggerId);
          await receive(trigger);
        }, { ...context, store: first ? {
          read: store.read,
          async commit() {
            committing.resolve();
            await finish.promise;
            throw new Error("lost the commit after delivery");
          },
        } : store });
      },
    };
    const prepared = await preparePivotHost({
      ...models, replyNudge: false,
      openStorage: () => openNodeSqliteStorage(join(dir, "pivot.sqlite")),
      extensions: [
        { name: "@pivot/test-schedule", facet: definePivotExtensionFacet({ kind: "surface", name: "schedule", triggerApi: source }, { entryId: "schedule" }) },
        { name: "@pivot/test-executor", facet: definePivotExtensionFacet(executor, { entryId: executor.name }) },
      ],
      executors: { test: { extension: executor.name } }, defaultExecutor: "test", messengers: ["schedule"],
    });
    const host = await prepared.go(true);
    const running = host.current()!;
    assert.equal(clock.pending(), 0);
    await running.activate();
    assert.equal(clock.pending(), 1);
    return { host, running, schedule, store: store! };
  }
  const old = await boot(true);
  try {
    await commitScheduleState(old.store, (state) => ({ ...state, seq: 1, items: [{
      id: "s1", name: "one", request: "scheduled", zone: "UTC", brief: "check", target: { kind: "main" },
      state: "active", failures: 0, createdAt: due, updatedAt: due, nextDueMs: due,
      rule: { kind: "interval", everyMs: 600000, anchorMs: due },
    }] }));
    const sweep = old.schedule.sweep();
    await Promise.all([committing.promise, main.whenCalls(1)]);
    let drained = false;
    const drain = old.running.drain(AbortSignal.timeout(5000), mode).then(() => { drained = true; });
    await assert.rejects(old.running.core.compact({ requestId: "later", conversation: "main" }), { code: "unavailable", retryable: true });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(drained, false);
    finish.resolve();
    assert.equal((await sweep).status, "store-failed");
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (mode) await drain;
    assert.equal(drained, mode === "handover");
    if (mode) {
      assert.ok(Array.isArray(await old.running.core.read({ kind: "health" })));
      await assert.rejects(old.running.core.read({ kind: "tickets" }), { code: "unavailable" });
    }
    if (!mode) reply.resolve();
    await drain;
  } finally {
    finish.resolve();
    const closing = old.host.close();
    reply.resolve();
    await closing;
  }
  const next = await boot(false);
  try {
    if (mode) await main.whenCalls(2);
    assert.equal((await next.schedule.sweep()).fired, 1);
    assert.equal((await next.schedule.sweep()).due, 0);
    await next.running.drain(AbortSignal.timeout(5000));
    assert.deepEqual(ids, [fireIdOf("s1", due), fireIdOf("s1", due)]);
    assert.equal(main.calls.length, mode ? 2 : 1, "only a cut-off turn restarts, never the duplicate delivery");
  } finally {
    await next.host.close();
  }
});

test("every handover stage appends a journal line naming its swap, timing, generations and failure", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "handover-journal-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const repo = join(parent, "repo");
  for (const dir of ["packages", "extensions", "node_modules/.pnpm"]) await mkdir(join(repo, dir), { recursive: true });
  for (const file of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "node_modules/.pnpm/lock.yaml"]) await writeFile(join(repo, file), "{}");
  const files = await handoverFiles(repo, parent, "base", undefined);
  const gate = { target: "next", ok: true, output: "" };
  await files.record("preparing", 1, gate);
  await files.record("draining", 1, gate);
  await files.record("cancelled", 1, gate, "drain failed or cancelled");
  await files.close();

  const lines = (await readFile(join(parent, "handover-journal.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.deepEqual(
    lines.map((line) => line.stage),
    ["preparing", "draining", "cancelled"],
  );
  assert.equal(lines[0]?.swap, lines[2]?.swap, "one staged swap shares its id across its phases");
  assert.ok((lines[2]?.elapsedMs as number) >= (lines[0]?.elapsedMs as number), "elapsed is measured from the swap's first phase");
  assert.equal(lines[2]?.failure, "drain failed or cancelled");
  assert.equal(lines[0]?.candidate, "next");
  assert.equal(lines[0]?.previous, "base");
  assert.equal(typeof lines[0]?.at, "number");
});
