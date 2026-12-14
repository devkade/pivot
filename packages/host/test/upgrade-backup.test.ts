// Exercise the checkout child at the supervisor's prepared/go boundary with a real pre-upgrade SQLite schema.
import assert from "node:assert/strict";
import { beginOpen, prepareRecovery, restoreRecovery } from "../src/update/recovery.ts";
import { populate } from "./person-kit.ts";
import { readStatusOf } from "../src/status.ts";
import { claimHome } from "../src/storage.ts";
import { fork, spawnSync } from "node:child_process";
import { cpSync, symlinkSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { SQLITE_MIGRATIONS } from "@earendil-works/pi-durable/storage/sqlite";

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "pivot-upgrade-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const state = join(home, "bot", "state");
  const pi = join(home, "pi");
  for (const dir of [state, pi, join(home, "agent")]) mkdirSync(dir, { recursive: true });
  const choice = { provider: "fixture", model: "local" };
  const config = join(home, "bot", "config.json");
  writeFileSync(config, JSON.stringify({ version: 1, instance: "sample", models: { main: choice, executor: choice }, extensions: {}, server: { enabled: true } }));
  writeFileSync(join(pi, "models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions", baseUrl: "http://127.0.0.1:1", apiKey: "fixture-key", models: [{ id: "local" }] } } }));
  const path = join(state, "pivot.sqlite");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE durable_schema(singleton INTEGER PRIMARY KEY, version INTEGER); INSERT INTO durable_schema VALUES(1,2)");
  for (const migration of SQLITE_MIGRATIONS.slice(0, 2)) for (const statement of migration.statements) db.exec(statement);
  db.close();
  const telemetry = join(state, "telemetry.sqlite");
  const spans = new DatabaseSync(telemetry);
  spans.exec("PRAGMA journal_mode=wal; CREATE TABLE marker(n); INSERT INTO marker VALUES(42)");
  t.after(() => spans.close());
  const backups = join(state, "backups");
  async function boot(onPrepared = () => {}, root = release) {
    const child = fork(join(root, "packages/host/src/main.ts"), [], {
      env: { HOME: home, PATH: process.env.PATH, PIVOT_HOME: home, PI_CODING_AGENT_DIR: pi, PIVOT_SUPERVISOR_PROTOCOL: "1",
        PIVOT_PROCESS_START: JSON.stringify({ generation: 1, cause: "first" }), PIVOT_PUBLIC_PORT: "4444" }, silent: true, execArgv: [], timeout: 30_000,
    });
    let output = "";
    let ready = false;
    child.stdout?.on("data", (chunk) => { output += chunk; });
    child.stderr?.on("data", (chunk) => { output += chunk; });
    child.on("message", (message: { type: string }) => {
      if (message.type === "prepared") {
        onPrepared();
        child.send({ type: "go" });
      } else if (message.type === "ready") {
        ready = true;
        child.send({ type: "release" });
      }
    });
    const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
    return { code, output, ready };
  }
  const bot = join(home, "bot");
  const backup = join(backups, "approved");
  const release = fileURLToPath(new URL("../../../", import.meta.url));
  async function prepare(approved = true, target = release) {
    mkdirSync(backup, { recursive: true });
    return prepareRecovery(bot, backup, target, release, approved);
  }
  function start(target = release) {
    const marker = join(state, "update-recovery.json");
    const record = JSON.parse(readFileSync(marker, "utf8"));
    writeFileSync(marker, JSON.stringify({ ...record, phase: "starting" }));
    return beginOpen(state, target, true)!;
  }
  return { bot, path, release, state, telemetry, config, backups, backup, boot, prepare, start };
}

function scalar(path: string, sql = "SELECT version FROM durable_schema"): unknown {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return Object.values(db.prepare(sql).get()!)[0]; } finally { db.close(); }
}

test("an ordinary boot and an unapproved switch both leave the old schema intact", async (t) => {
  const f = fixture(t);
  const first = await f.boot();
  assert.equal(first.code, 78, first.output);
  assert.match(first.output, /blocked and idle.*lose.*backup/i);
  assert.equal(existsSync(f.backups), false);
  await assert.rejects(f.prepare(false), /approve-migration/);
  assert.equal(scalar(f.path), 2);
});

async function recordedHome(t: TestContext, secondState: "ready" | "idle" | "blocked") {
  const f = fixture(t);
  const tickets = await populate(f.path, { secondState });
  // v2 stored the indexed columns as JSON strings. Recreate that encoding on real Ticket records.
  const db = new DatabaseSync(f.path);
  db.exec(`UPDATE tasks SET kind=json_quote(kind);
    UPDATE documents SET kind=json_quote(kind), key_value=json_quote(key_value);
    UPDATE submissions SET request_id=json_quote(request_id) WHERE request_id IS NOT NULL;
    UPDATE durable_schema SET version=2`);
  db.close();
  return { ...f, tickets };
}

for (const status of ["idle", "blocked"] as const) {
  test(`an open ${status} Ticket blocks an approved switch`, async (t) => {
    const f = await recordedHome(t, status);
    assert.equal((await readStatusOf(f.path)).open[0]?.status, status);
    await assert.rejects(f.prepare(), /1 open Tickets.*lose/);
    assert.equal(scalar(f.path), 2);
  });
}

test("a stopped home rehearses on a copy and isolates a failed candidate before restoring", async (t) => {
  const f = await recordedHome(t, "ready");
  const release = claimHome(f.bot);
  await assert.rejects(f.prepare(), /another process/);
  release();
  await f.prepare();
  assert.equal(scalar(f.path), 2);
  assert.equal(scalar(join(f.backup, "trial/pivot.sqlite")), 3);
  assert.equal(scalar(join(f.backup, "pivot.sqlite")), 2);
  assert.equal(scalar(join(f.backup, "telemetry.sqlite"), "SELECT n FROM marker"), 42);
  const compacted = "SELECT record FROM entries WHERE record LIKE '%retain across migration%'";
  const summary = scalar(f.path, compacted);
  assert.equal(scalar(join(f.backup, "trial/pivot.sqlite"), compacted), summary);
  const original = readFileSync(f.config);
  f.start();
  writeFileSync(f.config, "{}");
  const db = new DatabaseSync(f.path);
  db.exec("UPDATE durable_schema SET version=3");
  db.close();
  const unlock = claimHome(f.bot);
  await assert.rejects(restoreRecovery(f.bot, f.backup, () => {}), /another process/);
  unlock();
  let linked = false;
  await restoreRecovery(f.bot, f.backup, () => { linked = true; });
  assert.ok(linked);
  assert.equal(scalar(join(f.backup, "isolated/pivot.sqlite")), 3);
  assert.equal(scalar(f.path), 2);
  assert.equal(scalar(f.telemetry, "SELECT n FROM marker"), 42);
  assert.deepEqual(readFileSync(f.config), original);
  assert.equal(scalar(f.path, compacted), summary);
  assert.deepEqual((await readStatusOf(f.path)).recent.map((ticket) => ticket.ticketId).sort(), [f.tickets.completed, f.tickets.open].sort());
});

test("the offline checkout command requires explicit consent and a retained reader", (t) => {
  const f = fixture(t);
  const previous = join(f.bot, "previous");
  mkdirSync(join(previous, "packages"), { recursive: true });
  symlinkSync(join(f.release, "packages/host"), join(previous, "packages/host"), "dir");
  const run = (...args: string[]) => spawnSync(process.execPath, [join(f.release, "packages/host/src/cli/migrate-cli.ts"), "--previous-checkout", previous, ...args], {
    encoding: "utf8", env: { HOME: join(f.bot, ".."), PIVOT_HOME: join(f.bot, ".."), PATH: process.env.PATH, TMPDIR: tmpdir() },
  });
  assert.notEqual(run().status, 0);
  assert.equal(scalar(f.path), 2);
  const result = run("--approve-migration");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Start the supervisor separately/);
  assert.equal(scalar(f.path), 3);
  assert.equal(existsSync(join(f.state, "update-recovery.json")), false);
});

test("only a supervised installed candidate opens a rehearsed upgrade and marks admission", async (t) => {
  const f = fixture(t);
  const target = join(f.backups, "releases/v1.0.0");
  const lock = join(f.backups, ".install-lock");
  const dist = join(target, "packages/console/dist");
  mkdirSync(lock, { recursive: true });
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "app.js"), "console.log(1)");
  const host = "packages/host";
  mkdirSync(join(target, host), { recursive: true });
  cpSync(join(f.release, host, "src"), join(target, host, "src"), { recursive: true });
  for (const name of ["packages/core", "packages/extension-api", "extensions", "packages/host/node_modules"]) {
    symlinkSync(join(f.release, name), join(target, name), "dir");
  }
  for (const name of ["package.json", "packages/host/package.json", "pnpm-lock.yaml"]) cpSync(join(f.release, name), join(target, name));
  const commit = "a".repeat(40);
  writeFileSync(join(target, "pivot-release.json"), JSON.stringify({ tag: "v1.0.0", commit }));
  await f.prepare(true, target);
  f.start(target);
  assert.throws(() => beginOpen(f.state, target, false), /Unfinished/);
  assert.throws(() => beginOpen(f.state, f.release, true), /Unfinished/);
  const result = await f.boot(() => {}, target);
  assert.ok(result.ready, result.output);
  assert.equal(readFileSync(join(lock, "ready"), "utf8"), `v1.0.0 ${commit}`);
  assert.equal(scalar(f.path), 3);
  assert.equal(JSON.parse(readFileSync(join(f.state, "update-recovery.json"), "utf8")).phase, "resumed");
});

test("a failure after admission preserves new writes and requires a separate decision", async (t) => {
  const f = fixture(t);
  await f.prepare();
  f.start()();
  const db = new DatabaseSync(f.path);
  db.exec("UPDATE durable_schema SET version=3");
  db.close();
  await assert.rejects(restoreRecovery(f.bot, f.backup, () => assert.fail()), /separate recovery decision.*lose/);
  assert.equal(scalar(f.path), 3);
});

for (const invalid of ["\0", "\ud800"]) {
  test(`a v2 indexed string containing ${JSON.stringify(invalid)} refuses the switch before opening the original`, async (t) => {
    const f = fixture(t);
    const db = new DatabaseSync(f.path);
    db.prepare("INSERT INTO tasks VALUES(1,1,?,'terminal',0,0,'{}')").run(JSON.stringify(invalid));
    db.close();
    await assert.rejects(f.prepare(), /surrogate or NUL/);
    assert.equal(scalar(f.path), 2);
    assert.equal(scalar(f.path, "SELECT kind FROM tasks"), JSON.stringify(invalid));
  });
}

test("an unwritable backup destination leaves the original schema intact", async (t) => {
  const f = fixture(t);
  writeFileSync(f.backups, "occupied");
  await assert.rejects(f.prepare());
  assert.equal(scalar(f.path), 2);
});

test("an integrity failure in telemetry leaves the original schema and no published backup", async (t) => {
  const f = fixture(t);
  const db = new DatabaseSync(f.telemetry);
  db.exec("CREATE TABLE broken(n INTEGER CHECK(n>0)); PRAGMA ignore_check_constraints=ON; INSERT INTO broken VALUES(-1)");
  db.close();
  await assert.rejects(f.prepare(), /integrity_check/);
  assert.equal(scalar(f.path), 2);
  assert.equal(existsSync(join(f.backup, "trial")), false);
});

test("a settings edit between preparation and handover prevents a stale upgrade", async (t) => {
  const f = fixture(t);
  const result = await f.boot(() => writeFileSync(f.config, JSON.stringify({ version: 1, instance: "changed" })));
  assert.equal(result.ready, false, result.output);
  assert.equal(result.code, 78, result.output);
  assert.equal(scalar(f.path), 2);
  assert.ok(!existsSync(f.backups));
});
