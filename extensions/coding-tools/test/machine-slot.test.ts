import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { isHeavy, MACHINE_SLOT } from "../src/machine-slot.ts";

// A port of each test's own, so tests and other sessions' checks on the host never share the slot.
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen({ host: "127.0.0.1", port: 0 }, done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

async function scratch(t: TestContext): Promise<{ dir: string; env: NodeJS.ProcessEnv }> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-machine-slot-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, env: { ...process.env, PIVOT_CHECK_LOCK: "", PIVOT_CHECK_LOCK_PORT: String(await freePort()) } };
}

interface Run {
  readonly code: number | null;
  readonly stderr: string;
}

function slotted(env: NodeJS.ProcessEnv, command: string): { done: Promise<Run>; pid: number | undefined; stderr: () => string; kill: () => Promise<void> } {
  const child = spawn(process.execPath, [MACHINE_SLOT, command], { env, stdio: ["ignore", "inherit", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  return {
    pid: child.pid,
    stderr: () => stderr,
    // Its shell keeps the stderr pipe open after a SIGKILL, so the wait is for the slot process's own exit.
    kill: () => {
      const exited = new Promise<void>((resolve) => child.on("exit", () => resolve()));
      child.kill("SIGKILL");
      return exited;
    },
    done: new Promise((resolve) => child.on("close", (code) => resolve({ code, stderr }))),
  };
}

async function until(holds: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// Each command appends "start <name>" and "end <name>" around a wait for a release file, so an overlap shows as two
// starts in a row.
const marked = (log: string, name: string, gate: string) =>
  `echo start ${name} >> ${log}; while [ ! -e ${gate} ]; do sleep 0.05; done; echo end ${name} >> ${log}`;

const overlaps = (lines: readonly string[]): boolean => {
  return lines.some((line, i) => line.startsWith("start") && lines[i + 1]?.startsWith("start") === true);
};

test("a second run waits for the first, names its holder, and then runs: the two never overlap", { timeout: 60_000 }, async (t) => {
  const { dir, env } = await scratch(t);
  const log = join(dir, "log");
  const first = slotted(env, marked(log, "first", join(dir, "gate-first")));
  await until(() => existsSync(log), "the first command to start");
  const second = slotted(env, marked(log, "second", join(dir, "gate-second")));
  await until(() => /waiting/.test(second.stderr()), "the second run to say it waits");
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["start first"]);
  writeFileSync(join(dir, "gate-first"), "");
  writeFileSync(join(dir, "gate-second"), "");
  const [one, two] = await Promise.all([first.done, second.done]);
  assert.equal(one.code, 0, one.stderr);
  assert.equal(two.code, 0, two.stderr);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["start first", "end first", "start second", "end second"]);
  assert.match(two.stderr, new RegExp(`waiting 0s so far; pid ${first.pid} has held the lock for \\d+s: echo start first`));
  assert.match(two.stderr, /got the lock after waiting \d+s/);
});

// #319: the directory lock recovered a dead holder's lock in steps, and two waiters recovering at once could both run.
// The slot has no recovery step: the kernel frees the port when the holder dies.
test("a holder killed with SIGKILL frees the slot, and of six waiters only one runs at a time", { timeout: 60_000 }, async (t) => {
  const { dir, env } = await scratch(t);
  const log = join(dir, "log");
  const gate = join(dir, "gate");
  const killed = slotted(env, marked(log, "killed", join(dir, "never")));
  await until(() => existsSync(log), "the first command to start");
  const waiters = Array.from({ length: 6 }, (_, i) => slotted(env, marked(log, `w${i}`, gate)));
  await until(() => waiters.every((waiter) => /waiting/.test(waiter.stderr())), "every waiter to wait");
  await killed.kill();
  writeFileSync(gate, "");
  const runs = await Promise.all(waiters.map((waiter) => waiter.done));
  for (const run of runs) assert.equal(run.code, 0, run.stderr);
  // The killed holder's own shell lives on until its gate opens; it is no longer in the slot.
  writeFileSync(join(dir, "never"), "");
  await until(() => readFileSync(log, "utf8").includes("end killed"), "the killed holder's shell to end");
  const lines = readFileSync(log, "utf8").trim().split("\n").filter((line) => !line.endsWith("killed"));
  assert.equal(lines.length, 12);
  assert.equal(overlaps(lines), false, lines.join(" "));
});

test("a port another program listens on makes the run wait and say so", { timeout: 60_000 }, async (t) => {
  const { env } = await scratch(t);
  const other: Server = createServer((socket) => socket.end("hello"));
  await new Promise<void>((done) => other.listen({ host: "127.0.0.1", port: Number(env.PIVOT_CHECK_LOCK_PORT) }, done));
  const run = slotted(env, "true");
  await until(() => /not a Pivot check/.test(run.stderr()), "the run to name the port's listener");
  await new Promise((done) => other.close(done));
  assert.equal((await run.done).code, 0);
});

test("PIVOT_CHECK_LOCK=off and a nested run under the slot both run at once, without it", { timeout: 60_000 }, async (t) => {
  const { dir, env } = await scratch(t);
  const log = join(dir, "log");
  const holder = slotted(env, marked(log, "holder", join(dir, "gate")));
  await until(() => existsSync(log), "the holder to start");
  for (const mode of ["off", "held"]) {
    const result = spawnSync(process.execPath, [MACHINE_SLOT, `echo ${mode} >> ${log}`], { env: { ...env, PIVOT_CHECK_LOCK: mode }, encoding: "utf8", timeout: 20_000 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "", `${mode}: no wait`);
  }
  writeFileSync(join(dir, "gate"), "");
  assert.equal((await holder.done).code, 0);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["start holder", "off", "held", "end holder"]);
});

test("the command sees PIVOT_CHECK_LOCK=held, and its exit code is the run's", { timeout: 60_000 }, async (t) => {
  const { env } = await scratch(t);
  const held = spawnSync(process.execPath, [MACHINE_SLOT, 'test "$PIVOT_CHECK_LOCK" = held'], { env, encoding: "utf8" });
  assert.equal(held.status, 0, held.stderr);
  const failing = spawnSync(process.execPath, [MACHINE_SLOT, "exit 7"], { env, encoding: "utf8" });
  assert.equal(failing.status, 7);
  const after = spawnSync(process.execPath, [MACHINE_SLOT, "true"], { env, encoding: "utf8", timeout: 20_000 });
  assert.equal(after.stderr, "", "a failing command leaves the slot free");
});

test("test suites and checks are heavy; a command that only mentions one is not", () => {
  const heavy = [
    "npm test",
    "npm run check:changed -- --base origin/dev",
    "cd wt && npm run test:unit",
    "HOME=/x npm run check",
    "node --test packages/core/test/a.test.ts",
    "node --test-concurrency=2 --test 'x/**/*.test.ts'",
    "for i in 1 2 3; do node --test a.test.ts | tail -3; done",
    "NODE_COMPILE_CACHE=/c tsx --test a.ts",
    "npx vitest run",
    "time npm -w @pivot/core test",
    "pnpm test",
  ];
  const light = [
    "git status",
    "rg -n 'node --test' scripts",
    "npm run typecheck",
    "npm run status -w @pivot/host",
    "node scripts/affected.ts --list",
    "echo npm test",
    "npm install",
    "cat test/x.test.ts",
  ];
  assert.deepEqual(heavy.filter((command) => !isHeavy(command)), []);
  assert.deepEqual(light.filter((command) => isHeavy(command)), []);
});
