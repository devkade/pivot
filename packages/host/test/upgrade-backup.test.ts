// Exercise the checkout child at the supervisor's prepared/go boundary with a real pre-upgrade SQLite schema.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
  writeFileSync(config, JSON.stringify({ version: 1, instance: "sample", models: { main: choice, executor: choice }, extensions: {}, server: { enabled: false } }));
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
  async function boot(onPrepared = () => {}) {
    const child = fork(new URL("../src/main.ts", import.meta.url), [], {
      env: { HOME: home, PATH: process.env.PATH, PIVOT_HOME: home, PI_CODING_AGENT_DIR: pi }, silent: true, execArgv: [], timeout: 30_000,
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
  return { path, telemetry, config, backups, boot };
}

function scalar(path: string, sql = "SELECT version FROM durable_schema"): unknown {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return Object.values(db.prepare(sql).get()!)[0]; } finally { db.close(); }
}

test("checkout saves the pre-go databases and settings once before Durable upgrades", async (t) => {
  const f = fixture(t);
  const first = await f.boot();
  assert.ok(first.ready, first.output);
  assert.equal(scalar(f.path), 3);
  const dirs = readdirSync(f.backups);
  assert.equal(dirs.length, 1);
  const dir = join(f.backups, dirs[0]!);
  assert.ok(first.output.includes(dir));
  assert.equal(scalar(join(dir, "pivot.sqlite")), 2);
  assert.equal(scalar(join(dir, "telemetry.sqlite"), "SELECT n FROM marker"), 42);
  assert.equal(scalar(join(dir, "telemetry.sqlite"), "SELECT count(*) FROM sqlite_master WHERE name='telemetry_spans'"), 0);
  assert.deepEqual(readFileSync(join(dir, "config.json")), readFileSync(f.config));
  const second = await f.boot();
  assert.ok(second.ready, second.output);
  assert.deepEqual(readdirSync(f.backups), dirs);
});

test("a checkout with no writable backup location refuses to migrate", async (t) => {
  const f = fixture(t);
  writeFileSync(f.backups, "occupied");
  const result = await f.boot();
  assert.equal(result.ready, false, result.output);
  assert.equal(result.code, 78, result.output);
  assert.match(result.output, /backup/i);
  assert.equal(scalar(f.path), 2);
});

test("an integrity failure in telemetry leaves the original schema and no published backup", async (t) => {
  const f = fixture(t);
  const db = new DatabaseSync(f.telemetry);
  db.exec("CREATE TABLE broken(n INTEGER CHECK(n>0)); PRAGMA ignore_check_constraints=ON; INSERT INTO broken VALUES(-1)");
  db.close();
  const result = await f.boot();
  assert.equal(result.code, 78, result.output);
  assert.equal(result.ready, false);
  assert.match(result.output, /integrity_check/);
  assert.equal(scalar(f.path), 2);
  assert.deepEqual(readdirSync(f.backups), []);
});

test("a settings edit between preparation and handover prevents a stale upgrade", async (t) => {
  const f = fixture(t);
  const result = await f.boot(() => writeFileSync(f.config, JSON.stringify({ version: 1, instance: "changed" })));
  assert.equal(result.ready, false, result.output);
  assert.equal(result.code, 78, result.output);
  assert.equal(scalar(f.path), 2);
  assert.ok(!existsSync(f.backups) || readdirSync(f.backups).length === 0);
});
