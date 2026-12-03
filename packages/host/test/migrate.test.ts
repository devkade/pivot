import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { databaseCounts, runMigrate } from "../src/migrate.ts";

const dir = await mkdtemp(join(tmpdir(), "pivot-migrate-"));
after(() => rm(dir, { recursive: true, force: true }));

let counter = 0;

// A deployment as the old layout left it: state in bot/ itself, one prompt file per layer, work under agent/work.
async function oldHome(options: { readonly databases?: boolean; readonly agent?: boolean } = {}): Promise<string> {
  const homeDir = join(dir, `home-${counter++}`);
  await mkdir(join(homeDir, "bot", "logs"), { recursive: true });
  if (options.agent !== false) await mkdir(join(homeDir, "agent", "work", "t1"), { recursive: true });
  await writeFile(join(homeDir, "bot", "config.json"), "{}\n");
  await writeFile(join(homeDir, "bot", "SOUL.md"), "be kind\n");
  await writeFile(join(homeDir, "bot", "MAIN.md"), "greet people\n");
  await writeFile(join(homeDir, "bot", "EXECUTOR.md"), "write clean code\n");
  await writeFile(join(homeDir, "bot", "logs", "pivot.out.log"), "pivot: open (attempt 1)\n");
  await writeFile(join(homeDir, "bot", "operator.sock"), "");
  if (options.agent !== false) await writeFile(join(homeDir, "agent", "work", "t1", "hello.txt"), "the Ticket's own file\n");

  if (options.databases === false) return homeDir;
  const state = new DatabaseSync(join(homeDir, "bot", "pivot.sqlite"));
  state.exec("create table documents(id text primary key); create table document_revisions(seq integer primary key, content text);");
  state.exec("insert into documents values ('a'), ('b'), ('c'); insert into document_revisions(content) values ('one'), ('two');");
  state.close();
  const telemetry = new DatabaseSync(join(homeDir, "bot", "telemetry.sqlite"));
  telemetry.exec("create table spans(id integer primary key); insert into spans default values;");
  telemetry.close();
  return homeDir;
}

async function migrate(homeDir: string, overrides: { readonly isHostRunning?: (path: string) => Promise<boolean>; readonly stamp?: string } = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const code = await runMigrate({
    env: { PIVOT_HOME: homeDir },
    home: homeDir,
    isHostRunning: overrides.isHostRunning ?? (async () => false),
    stamp: overrides.stamp ?? "2026-11-09T00-00-00-000Z",
    log: (line) => lines.push(line),
    error: (line) => errors.push(line),
  });
  return { code, lines, errors, out: [...lines, ...errors].join("\n") };
}

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
};
const mode = async (path: string): Promise<string> => ((await stat(path)).mode & 0o777).toString(8);

test("migrate: prints the undo lines in exact, newest-first order for a full move", async () => {
  const homeDir = await oldHome();
  const botDir = join(homeDir, "bot");
  const agentDir = join(homeDir, "agent");
  const stateDir = join(botDir, "state");
  const backupDir = join(stateDir, "backups", "2026-11-09T00-00-00-000Z");
  const instructionBackup = join(backupDir, "instructions");
  const { code, lines } = await migrate(homeDir);
  assert.equal(code, 0, lines.join("\n"));

  assert.deepEqual(lines.slice(0, 12), [
    "step 1  backed up pivot.sqlite to bot/state/backups/2026-11-09T00-00-00-000Z/ (document_revisions 2, documents 3)",
    "step 2  backed up telemetry.sqlite to bot/state/backups/2026-11-09T00-00-00-000Z/ (spans 1)",
    "step 3  moved bot/pivot.sqlite to bot/state/pivot.sqlite",
    "step 4  moved bot/telemetry.sqlite to bot/state/telemetry.sqlite",
    "step 5  moved bot/logs to bot/state/logs",
    "step 6  checked bot/state/pivot.sqlite (document_revisions 2, documents 3)",
    "step 7  checked bot/state/telemetry.sqlite (spans 1)",
    "step 8  removed the stale bot/operator.sock (today's host opens no socket)",
    `step 9  wrote ${join(botDir, "AGENTS.md")} from SOUL.md and MAIN.md`,
    `step 10  wrote ${join(agentDir, "AGENTS.md")} from EXECUTOR.md`,
    "step 11  set agent/ to mode 0700",
    `step 12  created ${join(agentDir, ".agents", "skills")} (empty; an Executor finds it by searching up from its Ticket directory)`,
  ]);
  assert.equal(lines[12], `note  ${join(agentDir, "tickets")} is where new Tickets run; agent/work/ is left alone, because an existing Ticket keeps its stored cwd`);
  assert.equal(lines[13], "done  12 steps");
  assert.equal(lines[14], "undo (newest first):");
  assert.deepEqual(lines.slice(15), [
    `  rm -rf ${join(agentDir, ".agents")}`,
    `  chmod 755 ${agentDir}`,
    `  cp ${join(instructionBackup, "EXECUTOR.md")} ${join(botDir, "EXECUTOR.md")} && rm ${join(agentDir, "AGENTS.md")}`,
    `  cp ${join(instructionBackup, "SOUL.md")} ${join(botDir, "SOUL.md")} && cp ${join(instructionBackup, "MAIN.md")} ${join(botDir, "MAIN.md")} && rm ${join(botDir, "AGENTS.md")}`,
    `  mv ${join(stateDir, "logs")} ${join(botDir, "logs")}`,
    `  mv ${join(stateDir, "telemetry.sqlite")} ${join(botDir, "telemetry.sqlite")}`,
    `  mv ${join(stateDir, "pivot.sqlite")} ${join(botDir, "pivot.sqlite")}`,
    `  rm -rf ${backupDir}`,
    "this migration is idempotent: run `npm run migrate -w @pivot/host` again and it reports that there is nothing to change",
  ]);
});

test("migrate: a home that never had agent/ gets it, with the Executors' prompt file in it", async () => {
  const homeDir = await oldHome({ agent: false });
  const agentDir = join(homeDir, "agent");
  const { code, lines, out } = await migrate(homeDir);
  assert.equal(code, 0, out);
  assert.equal(await readFile(join(agentDir, "AGENTS.md"), "utf8").then((text) => text.includes("write clean code")), true);
  assert.equal(await mode(agentDir), "700");
  assert.ok(lines.includes(`  rmdir ${agentDir}`), "the undo removes the agent/ the migration created");
});

test("migrate: running the printed undo lines in order puts a home without agent/ back as it was", async () => {
  const homeDir = await oldHome({ databases: false, agent: false });
  const botDir = join(homeDir, "bot");
  const { code, lines, out } = await migrate(homeDir);
  assert.equal(code, 0, out);
  const undo = lines.slice(lines.indexOf("undo (newest first):") + 1).filter((line) => line.startsWith("  ")).map((line) => line.trim());
  for (const command of undo) execSync(command, { stdio: "pipe" });
  assert.equal(await exists(join(homeDir, "agent")), false, "the agent/ the migration made is gone");
  // The stale operator.sock is removed for good: today's host opens no socket, so the undo does not bring it back.
  assert.deepEqual((await readdir(botDir)).filter((name) => name !== "state").sort(), ["EXECUTOR.md", "MAIN.md", "SOUL.md", "config.json", "logs"].sort());
  assert.equal(await readFile(join(botDir, "EXECUTOR.md"), "utf8"), "write clean code\n");
});

test("migrate: following the undo lines puts every prompt file back where it was", async () => {
  const homeDir = await oldHome({ databases: false });
  const botDir = join(homeDir, "bot");
  const { code, lines, out } = await migrate(homeDir);
  assert.equal(code, 0, out);
  const restores = lines.filter((line) => line.startsWith("  cp "));
  const targets = restores.flatMap((line) => [...line.matchAll(/cp \S+ (\S+)/g)].map((m) => m[1]!));
  assert.deepEqual(targets.sort(), [join(botDir, "EXECUTOR.md"), join(botDir, "MAIN.md"), join(botDir, "SOUL.md")].sort());
});

test("migrate: moves state to bot/state, keeps every row, and writes one AGENTS.md per role", async () => {
  const homeDir = await oldHome();
  const botDir = join(homeDir, "bot");
  const agentDir = join(homeDir, "agent");
  const before = databaseCounts(join(botDir, "pivot.sqlite"));
  assert.deepEqual(before, { document_revisions: 2, documents: 3 });

  const { code, out } = await migrate(homeDir);
  assert.equal(code, 0, out);
  assert.deepEqual(databaseCounts(join(botDir, "state", "pivot.sqlite")), before, "the moved database holds exactly what it held");

  for (const moved of ["pivot.sqlite", "telemetry.sqlite", "logs"]) {
    assert.equal(await exists(join(botDir, moved)), false, `bot/${moved} is gone`);
    assert.equal(await exists(join(botDir, "state", moved)), true, `bot/state/${moved} is there`);
  }
  assert.equal(await exists(join(botDir, "operator.sock")), false, "the stale socket is removed, not moved");
  assert.deepEqual(await readFile(join(botDir, "state", "backups", "2026-11-09T00-00-00-000Z", "pivot.sqlite")).then(() => databaseCounts(join(botDir, "state", "backups", "2026-11-09T00-00-00-000Z", "pivot.sqlite"))), before);

  assert.equal(await readFile(join(botDir, "AGENTS.md"), "utf8"), "# From SOUL.md\n\nbe kind\n\n# From MAIN.md\n\ngreet people\n");
  assert.equal(await readFile(join(agentDir, "AGENTS.md"), "utf8"), "# From EXECUTOR.md\n\nwrite clean code\n");
  for (const gone of ["SOUL.md", "MAIN.md", "EXECUTOR.md"]) assert.equal(await exists(join(botDir, gone)), false, `${gone} is gone`);

  assert.equal(await mode(agentDir), "700");
  assert.equal(await exists(join(agentDir, ".agents", "skills")), true);
  assert.equal(await readFile(join(agentDir, "work", "t1", "hello.txt"), "utf8"), "the Ticket's own file\n", "agent/work is left alone");

  assert.match(out, /step 1 {2}backed up pivot\.sqlite/);
  assert.match(out, /document_revisions 2, documents 3/);
  assert.match(out, /undo \(newest first\):/);
  assert.match(out, /bot\/state\/backups/);
});

// A host leaves its schema and rows in <name>-wal until a checkpoint, so a read-only look at the main file sees no
// tables at all and a move of that file alone loses them. The migration checkpoints first, then moves.
test("migrate: rows that are still only in the WAL survive the move, and no side file is left in bot/", async () => {
  const homeDir = await oldHome({ databases: false });
  const live = join(dir, `live-${counter++}.sqlite`);
  const open = new DatabaseSync(live);
  open.exec("pragma journal_mode=wal");
  open.exec("pragma wal_autocheckpoint=0");
  open.exec("create table t(v text)");
  open.exec("insert into t values ('a'), ('b'), ('c')");
  await copyFile(live, join(homeDir, "bot", "pivot.sqlite"));
  await copyFile(`${live}-wal`, join(homeDir, "bot", "pivot.sqlite-wal"));
  open.close();

  const { code, out } = await migrate(homeDir);
  assert.equal(code, 0, out);
  assert.deepEqual(databaseCounts(join(homeDir, "bot", "state", "pivot.sqlite")), { t: 3 }, "the three rows are in the moved database");
  assert.match(out, /checked bot\/state\/pivot\.sqlite \(t 3\)/);
  const leftInBot = (await readdir(join(homeDir, "bot"))).filter((name) => name.startsWith("pivot.sqlite"));
  assert.deepEqual(leftInBot, [], "no pivot.sqlite, -wal or -shm is left in bot/");
});

test("migrate: a second run changes nothing and says so", async () => {
  const homeDir = await oldHome();
  assert.equal((await migrate(homeDir)).code, 0);
  const agents = await readFile(join(homeDir, "bot", "AGENTS.md"), "utf8");
  const second = await migrate(homeDir);
  assert.equal(second.code, 0);
  assert.match(second.out, /already in the current layout; nothing to change/);
  assert.equal(await readFile(join(homeDir, "bot", "AGENTS.md"), "utf8"), agents, "the file was not written twice");
});

test("migrate: refuses while a host runs on the home, and changes nothing", async () => {
  const homeDir = await oldHome();
  const { code, out } = await migrate(homeDir, { isHostRunning: async () => true });
  assert.equal(code, 1);
  assert.match(out, /refusing: a Pivot host is running/);
  assert.equal(await exists(join(homeDir, "bot", "pivot.sqlite")), true);
  assert.equal(await exists(join(homeDir, "bot", "state")), false);
});

test("migrate: the default liveness probe reads bot/state/pivot.pid, and ignores a stale one left by a crash", async () => {
  const runDefault = (homeDir: string) =>
    runMigrate({ env: { PIVOT_HOME: homeDir }, home: homeDir, stamp: "2026-11-09T00-00-00-000Z", log: () => undefined, error: () => undefined });

  const live = await oldHome();
  await mkdir(join(live, "bot", "state"), { recursive: true });
  await writeFile(join(live, "bot", "state", "pivot.pid"), String(process.pid));
  assert.equal(await runDefault(live), 1, "this process's own pid reads as a live host");
  assert.equal(await exists(join(live, "bot", "state")), true, "nothing was moved");

  const stale = await oldHome();
  await mkdir(join(stale, "bot", "state"), { recursive: true });
  // A pid no live process holds: a crash's leftover, not a live host (ESRCH).
  await writeFile(join(stale, "bot", "state", "pivot.pid"), "999999999");
  assert.equal(await runDefault(stale), 0, "a stale pid file never refuses the migration");
  assert.equal(await exists(join(stale, "bot", "state", "pivot.sqlite")), true, "the migration ran");
});

test("migrate: refuses when a target AGENTS.md already exists beside the old files, before moving anything", async () => {
  const homeDir = await oldHome();
  await writeFile(join(homeDir, "bot", "AGENTS.md"), "the person's own text\n");
  const { code, out } = await migrate(homeDir);
  assert.equal(code, 1);
  assert.match(out, /refusing: .*AGENTS\.md already exists beside/);
  assert.equal(await exists(join(homeDir, "bot", "pivot.sqlite")), true, "nothing moved");
  assert.equal(await exists(join(homeDir, "bot", "MAIN.md")), true);
});

test("migrate: executors.maxTurns moves under executors.builtin in config.json, and the rest of the file is unchanged", async () => {
  const homeDir = await oldHome();
  const configPath = join(homeDir, "bot", "config.json");
  await writeFile(configPath, `${JSON.stringify({ version: 1, instance: "t", executors: { maxTurns: 40, default: "builtin" } }, null, 2)}\n`);
  const { code, out } = await migrate(homeDir);
  assert.equal(code, 0, out);
  const next = JSON.parse(await readFile(configPath, "utf8")) as { executors: Record<string, unknown> };
  assert.deepEqual(next.executors, { default: "builtin", builtin: { maxTurns: 40 } });
  assert.match(out, /moved executors\.maxTurns to executors\.builtin\.maxTurns/);
});

test("migrate: main.replyGuard is deleted, with --settings-only leaving the layout alone", async () => {
  const homeDir = await oldHome();
  const configPath = join(homeDir, "bot", "config.json");
  await writeFile(configPath, `${JSON.stringify({ version: 1, instance: "t", main: { replyGuard: { enabled: false }, codemode: { enabled: true } } }, null, 2)}\n`);
  const lines: string[] = [];
  const code = await runMigrate({ env: { PIVOT_HOME: homeDir }, home: homeDir, settingsOnly: true, isHostRunning: async () => false, log: (line) => lines.push(line), error: (line) => lines.push(line) });
  assert.equal(code, 0, lines.join("\n"));
  const next = JSON.parse(await readFile(configPath, "utf8")) as { main: Record<string, unknown> };
  assert.deepEqual(next.main, { codemode: { enabled: true } }, "only replyGuard is gone");
  assert.match(lines.join("\n"), /deleted main\.replyGuard/);
  assert.equal(await readFile(join(homeDir, "bot", "SOUL.md"), "utf8"), "be kind\n", "--settings-only moved no file");
});

test("migrate --settings-only: drops operator and console, the deleted socket's and console's own keys (structure 11)", async () => {
  const homeDir = await oldHome();
  const configPath = join(homeDir, "bot", "config.json");
  await writeFile(configPath, `${JSON.stringify({ version: 1, instance: "t", operator: { enabled: false }, console: { port: 4780 }, main: { codemode: { enabled: true } } }, null, 2)}\n`);
  const lines: string[] = [];
  const code = await runMigrate({ env: { PIVOT_HOME: homeDir }, home: homeDir, settingsOnly: true, isHostRunning: async () => false, log: (line) => lines.push(line), error: (line) => lines.push(line) });
  assert.equal(code, 0, lines.join("\n"));
  const next = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
  assert.equal("operator" in next, false);
  assert.equal("console" in next, false);
  assert.deepEqual(next.main, { codemode: { enabled: true } }, "an unrelated key is untouched");
  assert.deepEqual(next.server, { port: 4780 }, "the console's port is the one server's port now");
  assert.match(lines.join("\n"), /dropped the deleted socket's settings and the deleted console's settings/);
});

test("migrate --settings-only: the console's tailnet and port become server.tailscale and server.port, and a server key already written wins", async () => {
  const homeDir = await oldHome();
  const configPath = join(homeDir, "bot", "config.json");
  const console_ = { port: 4780, tailscale: { enabled: true, allow: ["alice@example.com"] }, launchd: { label: "gone" } };
  await writeFile(configPath, `${JSON.stringify({ version: 1, instance: "t", console: console_ }, null, 2)}\n`);
  const lines: string[] = [];
  assert.equal(await runMigrate({ env: { PIVOT_HOME: homeDir }, home: homeDir, settingsOnly: true, isHostRunning: async () => false, log: (line) => lines.push(line), error: (line) => lines.push(line) }), 0, lines.join("\n"));
  const next = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
  assert.equal("console" in next, false);
  assert.deepEqual(next.server, { tailscale: { enabled: true, allow: ["alice@example.com"] }, port: 4780 });
  assert.match(lines.join("\n"), /moved console\.tailscale to server\.tailscale and console\.port to server\.port/);

  const kept = await oldHome();
  const keptPath = join(kept, "bot", "config.json");
  await writeFile(keptPath, `${JSON.stringify({ version: 1, instance: "t", console: console_, server: { port: 5000 } }, null, 2)}\n`);
  const keptLines: string[] = [];
  assert.equal(await runMigrate({ env: { PIVOT_HOME: kept }, home: kept, settingsOnly: true, isHostRunning: async () => false, log: (line) => keptLines.push(line), error: (line) => keptLines.push(line) }), 0, keptLines.join("\n"));
  const keptNext = JSON.parse(await readFile(keptPath, "utf8")) as { server?: unknown };
  assert.deepEqual(keptNext.server, { port: 5000, tailscale: { enabled: true, allow: ["alice@example.com"] } }, "the person's own port stays");
});

test("migrate: a main block that held only replyGuard is removed with it", async () => {
  const homeDir = await oldHome();
  const configPath = join(homeDir, "bot", "config.json");
  await writeFile(configPath, `${JSON.stringify({ version: 1, instance: "t", main: { replyGuard: { enabled: true } } }, null, 2)}\n`);
  const { code, out } = await migrate(homeDir);
  assert.equal(code, 0, out);
  const next = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
  assert.equal("main" in next, false);
});

test("migrate: a home that is already current but still has the old settings key is fixed without touching its layout", async () => {
  const homeDir = join(dir, `settings-only-${counter++}`);
  await mkdir(join(homeDir, "bot", "state"), { recursive: true });
  await writeFile(join(homeDir, "bot", "AGENTS.md"), "the person's text\n");
  const configPath = join(homeDir, "bot", "config.json");
  await writeFile(configPath, JSON.stringify({ version: 1, instance: "t", executors: { maxTurns: 7 } }));
  const { code, out } = await migrate(homeDir);
  assert.equal(code, 0, out);
  assert.match(out, /only the settings keys were rewritten/);
  const next = JSON.parse(await readFile(configPath, "utf8")) as { executors: Record<string, unknown> };
  assert.deepEqual(next.executors, { builtin: { maxTurns: 7 } });
  assert.equal(await readFile(join(homeDir, "bot", "AGENTS.md"), "utf8"), "the person's text\n", "the person's file is untouched");
});

test("migrate: the plugins key becomes extensions, keeping the entries and their order, and a second run changes nothing", async () => {
  const homeDir = join(dir, `settings-key-${counter++}`);
  await mkdir(join(homeDir, "bot", "state"), { recursive: true });
  const configPath = join(homeDir, "bot", "config.json");
  const file = {
    version: 1,
    instance: "t",
    plugins: { chat: { package: "@pivot/plugin-messenger", settings: { botId: "1" } }, watch: { package: "other-plugin-pack", settings: {} } },
    timeZone: "Asia/Seoul",
  };
  await writeFile(configPath, `${JSON.stringify(file, null, 2)}\n`);

  const first = await migrate(homeDir);
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /renamed "plugins" to "extensions"/);
  const next = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(next), ["version", "instance", "extensions", "timeZone"], "the key is renamed in place");
  assert.deepEqual(next.extensions, {
    chat: { package: "@pivot/extension-messenger", settings: { botId: "1" } },
    watch: { package: "other-plugin-pack", settings: {} },
  });
  assert.match(first.out, /@pivot\/plugin-messenger -> @pivot\/extension-messenger/);

  const written = await readFile(configPath, "utf8");
  const second = await migrate(homeDir);
  assert.equal(second.code, 0, second.out);
  assert.equal(await readFile(configPath, "utf8"), written, "the second run changes nothing");
});

test("migrate: keeps legacy plugin entries when moving builtin skills", async () => {
  const homeDir = join(dir, `settings-skills-${counter++}`);
  await mkdir(join(homeDir, "bot", "state"), { recursive: true });
  const configPath = join(homeDir, "bot", "config.json");
  const skills = { package: "@pivot/agent-skills", enabled: false, settings: { paths: ["current"] } };
  await writeFile(configPath, JSON.stringify({
    plugins: { chat: { package: "@pivot/plugin-messenger" }, skills, watch: { package: "other-plugin-pack" } },
    executors: { builtin: { maxTurns: 7, skills: { paths: ["legacy"], enabled: true } } },
  }));

  const { code, out } = await migrate(homeDir);
  assert.equal(code, 0, out);
  const next = JSON.parse(await readFile(configPath, "utf8"));
  assert.equal(next.plugins, undefined);
  assert.deepEqual(Object.keys(next.extensions), ["chat", "skills", "watch"]);
  assert.deepEqual(next.extensions, {
    chat: { package: "@pivot/extension-messenger" },
    skills: { ...skills, settings: { enabled: true, paths: ["current"] } },
    watch: { package: "other-plugin-pack" },
  });
  assert.deepEqual(next.executors, { builtin: { maxTurns: 7 } });
});

test("migrate --settings-only: rewrites the key while a host runs, and leaves the old layout where it is", async () => {
  const homeDir = await oldHome();
  const configPath = join(homeDir, "bot", "config.json");
  await writeFile(configPath, `${JSON.stringify({ version: 1, instance: "t", plugins: { chat: { package: "p", settings: {} } } }, null, 2)}\n`);
  const lines: string[] = [];
  const code = await runMigrate({
    env: { PIVOT_HOME: homeDir },
    home: homeDir,
    settingsOnly: true,
    isHostRunning: async () => true,
    log: (line) => lines.push(line),
    error: (line) => lines.push(line),
  });
  assert.equal(code, 0, lines.join("\n"));
  const next = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
  assert.ok(next.extensions, "the key was rewritten with the host up");
  await stat(join(homeDir, "bot", "pivot.sqlite"));
  await stat(join(homeDir, "bot", "SOUL.md"));
});

test("migrate: a settings file with both keys is refused, naming both, and nothing is written", async () => {
  const homeDir = join(dir, `both-keys-${counter++}`);
  await mkdir(join(homeDir, "bot", "state"), { recursive: true });
  const configPath = join(homeDir, "bot", "config.json");
  const file = { version: 1, instance: "t", plugins: { a: { package: "p", settings: {} } }, extensions: { b: { package: "p", settings: {} } } };
  await writeFile(configPath, `${JSON.stringify(file, null, 2)}\n`);
  const { code, out } = await migrate(homeDir);
  assert.equal(code, 1);
  assert.match(out, /both "plugins" and "extensions"/);
  assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")), file);
});

test("migrate: the instructions key becomes prompts in place, keeping its projects, and a second run changes nothing", async () => {
  const homeDir = join(dir, `instructions-key-${counter++}`);
  await mkdir(join(homeDir, "bot", "state"), { recursive: true });
  const configPath = join(homeDir, "bot", "config.json");
  const file = { version: 1, instance: "t", instructions: { projects: ["/a/repo"] }, timeZone: "Asia/Seoul" };
  await writeFile(configPath, `${JSON.stringify(file, null, 2)}\n`);

  const first = await migrate(homeDir);
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /renamed "instructions" to "prompts"/);
  const next = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(next), ["version", "instance", "prompts", "timeZone"], "the key is renamed in place");
  assert.deepEqual(next.prompts, { projects: ["/a/repo"] });

  const written = await readFile(configPath, "utf8");
  const second = await migrate(homeDir);
  assert.equal(second.code, 0, second.out);
  assert.equal(await readFile(configPath, "utf8"), written, "the second run changes nothing");
});

test("migrate: a settings file with both instructions and prompts is refused, naming both, and nothing is written", async () => {
  const homeDir = join(dir, `both-prompt-keys-${counter++}`);
  await mkdir(join(homeDir, "bot", "state"), { recursive: true });
  const configPath = join(homeDir, "bot", "config.json");
  const file = { version: 1, instance: "t", instructions: { projects: ["/a/repo"] }, prompts: { projects: ["/b/repo"] } };
  await writeFile(configPath, `${JSON.stringify(file, null, 2)}\n`);
  const { code, out } = await migrate(homeDir);
  assert.equal(code, 1);
  assert.match(out, /both "instructions" and "prompts"/);
  assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")), file);
});

test("migrate: a home with no bot/ is nothing to migrate", async () => {
  const homeDir = join(dir, `empty-${counter++}`);
  await mkdir(homeDir, { recursive: true });
  const { code, out } = await migrate(homeDir);
  assert.equal(code, 0);
  assert.match(out, /nothing to migrate/);
});

test("migrate: on the default home it tells the person to reinstall the LaunchAgent", async () => {
  const home = join(dir, `prod-${counter++}`);
  const homeDir = join(home, ".pivot");
  await mkdir(join(homeDir, "bot"), { recursive: true });
  await writeFile(join(homeDir, "bot", "SOUL.md"), "be kind\n");
  const lines: string[] = [];
  const code = await runMigrate({ env: {}, home, isHostRunning: async () => false, log: (line) => lines.push(line), error: (line) => lines.push(line) });
  assert.equal(code, 0);
  assert.ok(lines.some((line) => line.includes("npm run launchd -w @pivot/host -- install --yes")), "the log paths change, so the LaunchAgent is reinstalled");
});
