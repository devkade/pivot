import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { before, after, test } from "node:test";
import { formatStatus, readStatusOf, StatusError } from "../src/status.ts";
import { withTimeout } from "./kit.ts";
import { populate, runScript, type Populated } from "./person-kit.ts";

const OPTIONS = { timeout: 60_000 };
const dir = await mkdtemp(join(tmpdir(), "pivot-status-test-"));
const dbPath = join(dir, "pivot.sqlite");
const holdScript = fileURLToPath(new URL("./hold-db.ts", import.meta.url));
const cliScript = fileURLToPath(new URL("../src/cli/status-cli.ts", import.meta.url));
let fixture: Populated;

before(async () => {
  fixture = await populate(dbPath);
});
after(() => rm(dir, { recursive: true, force: true }));

async function fingerprint(path: string) {
  return { bytes: await readFile(path), mtimeMs: (await stat(path)).mtimeMs };
}

test("status: open and recent Tickets, pending Receipts and the last Trigger per Thread", OPTIONS, async () => {
  const status = await readStatusOf(dbPath);
  assert.deepEqual(status.open.map((ticket) => [ticket.ticketId, ticket.status, ticket.stage]), [[fixture.open, "working", "open"]]);
  assert.deepEqual(status.recent.map((ticket) => [ticket.ticketId, ticket.status]), [[fixture.completed, "completed"]]);
  assert.equal(status.counts.working, 1);
  assert.equal(status.counts.completed, 1);
  assert.deepEqual(status.pendingReceipts.map((receipt) => [receipt.messageId, receipt.attempts]), [[fixture.startPending, 1]]);
  assert.deepEqual(status.failedReceipts, [], "no answer was given up on in this run");
  assert.equal(status.threads.total, 1);
  const [thread] = status.threads.latest;
  assert.equal(thread?.triggerId, fixture.chatter);
  assert.equal(thread?.trigger?.addressed, false);
  assert.equal(thread?.trigger?.disposition, "filtered");

  const text = formatStatus(status, dbPath).join("\n");
  assert.match(text, /T-2 {2}open\/working {2}"/);
  assert.match(text, /T-1 {2}completed\/completed {2}"/);
  assert.match(text, new RegExp(`${fixture.startPending}  thread \\S+; attempts 1;`));
  assert.match(text, /undelivered answers \(0\):/);
  assert.match(text, new RegExp(`trigger ${fixture.chatter} from \\S+; \\S+; addressed no; filtered`));
});

test("status: show a requested model and thinking level for open and ended Tickets, leaving default text unchanged", OPTIONS, async () => {
  const status = await readStatusOf(dbPath);
  const before = formatStatus(status, dbPath).join("\n");
  const model = { provider: "test-provider", model: "requested-model" };
  const chosen = formatStatus({ ...status, open: status.open.map((ticket) => ({ ...ticket, model })), recent: status.recent.map((ticket) => ({ ...ticket, model })) }, dbPath).join("\n");
  assert.equal(chosen.split("    model: test-provider/requested-model").length - 1, 2);
  assert.equal(chosen.replaceAll("\n    model: test-provider/requested-model", ""), before);
  const levelled = formatStatus({ ...status, open: status.open.map((ticket) => ({ ...ticket, thinkingLevel: "high" as const })), recent: status.recent.map((ticket) => ({ ...ticket, thinkingLevel: "high" as const })) }, dbPath).join("\n");
  assert.equal(levelled.split("    thinking: high").length - 1, 2);
  assert.equal(levelled.replaceAll("\n    thinking: high", ""), before);
});

test("status: a configured zone prints every time on that wall clock, the same instants", OPTIONS, async () => {
  const status = await readStatusOf(dbPath);
  const seoul = formatStatus(status, dbPath, "Asia/Seoul").join("\n");
  const utc = formatStatus(status, dbPath).join("\n");
  assert.match(utc, /^pivot status: snapshot of .* at \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/m, "the default stays ISO 8601 UTC");
  assert.match(seoul, /^pivot status: snapshot of .* at \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}\+09:00$/m);
  assert.ok(!/Z$/m.test(seoul.replace(/^.*never.*$/gm, "")), "no time in the Korean report ends in Z");
  assert.equal(
    Date.parse(/at (\S+)$/m.exec(seoul)![1]!),
    Date.parse(/at (\S+)$/m.exec(utc)![1]!),
    "both reports describe one instant",
  );
});

test("status: a tailnet with no HTTP server says it publishes nothing, not that the supervisor does", OPTIONS, async () => {
  const status = await readStatusOf(dbPath);
  const tailscale = { enabled: true, allow: ["owner@example.test"] };
  const published = formatStatus(status, dbPath, "UTC", { enabled: true, port: 7411, tailscale }).join("\n");
  assert.match(published, /^tailnet: on for owner@example\.test on port 7411; the supervisor publishes it, so its state is in the supervisor's log$/m);
  // The supervisor starts the publisher only once something holds the public port (supervisor-cli.ts), so with the
  // server off the flag says what the file asks for and nothing about what runs.
  const off = formatStatus(status, dbPath, "UTC", { enabled: false, tailscale }).join("\n");
  assert.match(off, /^server: off /m);
  assert.match(off, /^tailnet: off \(server\.tailscale\.enabled is true, but server\.enabled is false: .*nothing is published\)$/m);
  assert.ok(!/the supervisor publishes it/.test(off), "no line sends the operator to a publisher that never started");
});

test("status: never writes the database file", OPTIONS, async () => {
  const before = await fingerprint(dbPath);
  await readStatusOf(dbPath);
  await readStatusOf(dbPath);
  const after = await fingerprint(dbPath);
  assert.equal(after.mtimeMs, before.mtimeMs, "mtime unchanged");
  assert.ok(after.bytes.equals(before.bytes), "bytes unchanged");
});

test("status: works while another process holds the database with a write transaction open", OPTIONS, async () => {
  const child = spawn(process.execPath, [holdScript, dbPath], { stdio: ["pipe", "pipe", "inherit"] });
  const exited = new Promise<void>((resolve) => child.on("close", () => resolve()));
  try {
    await withTimeout(
      new Promise<void>((resolve, reject) => {
        child.on("error", reject);
        child.stdout.on("data", (chunk: Buffer) => chunk.toString().includes("READY") && resolve());
      }),
      "the second process to hold the database",
    );
    const competitor = new DatabaseSync(dbPath, { timeout: 50 });
    try {
      assert.throws(() => competitor.exec("BEGIN IMMEDIATE"), /locked/, "the second process really holds the write lock");
    } finally {
      competitor.close();
    }

    assert.ok((await stat(`${dbPath}-wal`)).size > 0, "the second process left committed data in the WAL");
    const before = await fingerprint(dbPath);
    const status = await withTimeout(readStatusOf(dbPath), "status while the database is held");
    assert.deepEqual(status.open.map((ticket) => ticket.ticketId), [fixture.open]);
    const after = await fingerprint(dbPath);
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.ok(after.bytes.equals(before.bytes));
  } finally {
    child.stdin.end();
    await withTimeout(exited, "the second process to exit");
  }
});

test("status: the command prints the report for $HOME/.pivot/bot/state/pivot.sqlite and fails cleanly without one", OPTIONS, async () => {
  const home = join(dir, "home");
  await mkdir(join(home, ".pivot", "bot", "state"), { recursive: true });

  const missing = await runScript(cliScript, { HOME: home });
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /pivot\.sqlite does not exist/);

  await copyFile(dbPath, join(home, ".pivot", "bot", "state", "pivot.sqlite"));
  const shown = await runScript(cliScript, { HOME: home });
  assert.equal(shown.code, 0, shown.stderr);
  assert.match(shown.stdout, /T-2 {2}open\/working/);
  assert.match(shown.stdout, /T-1 {2}completed\/completed/);
  assert.match(shown.stdout, /pending receipts \(1\):/);
});

test("status reads display settings without importing a configured extension", OPTIONS, async () => {
  const home = join(dir, "status-settings-home");
  const bot = join(home, ".pivot", "bot");
  await mkdir(join(bot, "state"), { recursive: true });
  await copyFile(dbPath, join(bot, "state", "pivot.sqlite"));
  await writeFile(join(bot, "config.json"), JSON.stringify({
    version: 1,
    instance: "status-settings",
    models: { main: { provider: "fixture", model: "m" }, executor: { provider: "fixture", model: "m" } },
    extensions: { dormant: { package: "./unavailable-extension.mjs", settings: {} } },
    server: { enabled: false },
    timeZone: "Asia/Seoul",
  }));
  const shown = await runScript(cliScript, { HOME: home });
  assert.equal(shown.code, 0, shown.stderr);
  assert.match(shown.stdout, /^pivot status: snapshot of .*\+09:00$/m);
  assert.match(shown.stdout, /^server: off /m);
  assert.match(shown.stdout, /pending receipts \(1\):/);
});

test("status: a file that is not a Pivot database is a StatusError", OPTIONS, async () => {
  const bogus = join(dir, "bogus.sqlite");
  await copyFile(holdScript, bogus);
  await assert.rejects(readStatusOf(bogus), StatusError);
});
