import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect, type Server } from "node:net";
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
    // `exit`, not `close`: a command's backgrounded child inherits the stderr pipe and can hold it open long after the
    // slot process is gone, and a test that waits for `close` measures the child's lifetime instead of the run's.
    done: new Promise((resolve) => child.on("exit", (code) => resolve({ code, stderr }))),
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
// The slot has no recovery step: the kernel frees the port when the holder dies. Its command is stopped too, so a run
// nobody waits for does not keep loading the machine beside the next one.
test("a holder killed with SIGKILL frees the slot and stops its command, and of six waiters only one runs at a time", { timeout: 60_000 }, async (t) => {
  const { dir, env } = await scratch(t);
  const log = join(dir, "log");
  const gate = join(dir, "gate");
  const pidFile = join(dir, "killed-pid");
  const killed = slotted(env, `sleep 300 & echo $! > ${pidFile}; echo start killed >> ${log}; wait`);
  await until(() => existsSync(pidFile), "the first command to start");
  const commandPid = Number(readFileSync(pidFile, "utf8"));
  const waiters = Array.from({ length: 6 }, (_, i) => slotted(env, marked(log, `w${i}`, gate)));
  await until(() => waiters.every((waiter) => /waiting/.test(waiter.stderr())), "every waiter to wait");
  await killed.kill();
  writeFileSync(gate, "");
  const runs = await Promise.all(waiters.map((waiter) => waiter.done));
  for (const run of runs) assert.equal(run.code, 0, run.stderr);
  // `ps`, not `kill(pid, 0)`, which also finds a zombie nobody has reaped yet.
  await until(() => !/^\s*[^Z\s]/.test(spawnSync("ps", ["-o", "stat=", "-p", String(commandPid)], { encoding: "utf8" }).stdout), "the killed holder's command to stop");
  const lines = readFileSync(log, "utf8").trim().split("\n");
  assert.equal(lines.filter((line) => line.startsWith("start")).length, 7, "the killed holder started once and each of the six waiters once");
  // The killed run never wrote its end line; the six that took the slot after it must not overlap each other.
  const after = lines.filter((line) => !line.endsWith("killed"));
  assert.equal(after.length, 12);
  assert.equal(overlaps(after), false, after.join(" "));
});

// Waiting on a listener that is not a slot holder would never end.
test("a port another program listens on fails the run, naming it, instead of waiting forever", { timeout: 60_000 }, async (t) => {
  const { env } = await scratch(t);
  const other: Server = createServer((socket) => socket.end("hello"));
  await new Promise<void>((done) => other.listen({ host: "127.0.0.1", port: Number(env.PIVOT_CHECK_LOCK_PORT) }, done));
  t.after(() => other.close());
  const run = slotted(env, "touch ran");
  assert.notEqual((await run.done).code, 0);
  assert.match(run.stderr(), /something other than a Pivot check listens on 127\.0\.0\.1:\d+, so the slot would never be free\. Set PIVOT_CHECK_LOCK_PORT to another port/);
});

// A release check's slot holder died mid-run on 2026-12-11 with an unhandled socket error (EPIPE/ECONNRESET) while
// other sessions were queued, and the run under it stopped with no summary: a connection that resets while the holder is
// serving it must not reach the holder's own process.
test("a connection that resets while the holder serves it does not kill the run", { timeout: 60_000 }, async (t) => {
  const { dir, env } = await scratch(t);
  const log = join(dir, "log");
  const gate = join(dir, "gate");
  const holder = slotted(env, marked(log, "holder", gate));
  await until(() => existsSync(log), "the holder to start");
  const peer = connect({ host: "127.0.0.1", port: Number(env.PIVOT_CHECK_LOCK_PORT) });
  peer.on("error", () => {});
  await until(() => peer.readyState === "open", "the peer to connect");
  try {
    peer.resetAndDestroy();
    // Gives the holder time to see the reset, so a crash shows its stderr here; the exit code below catches a later one.
    await new Promise((done) => setTimeout(done, 300));
    assert.equal(holder.stderr(), "", `the reset connection must not reach the run: ${holder.stderr()}`);
  } finally {
    // A failed assertion must not leave the holder polling a gate that scratch cleanup removes.
    writeFileSync(gate, "");
  }
  const run = await holder.done;
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["start holder", "end holder"]);
});

test("PIVOT_CHECK_LOCK=off and a nested run under the slot both run at once, without it", { timeout: 60_000 }, async (t) => {
  const { dir, env } = await scratch(t);
  const log = join(dir, "log");
  const holder = slotted(env, marked(log, "holder", join(dir, "gate")));
  try {
    await until(() => existsSync(log), "the holder to start");
    for (const mode of ["off", "held"]) {
      const result = spawnSync(process.execPath, [MACHINE_SLOT, `echo ${mode} >> ${log}`], { env: { ...env, PIVOT_CHECK_LOCK: mode }, encoding: "utf8", timeout: 20_000 });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, "", `${mode}: no wait`);
    }
  } finally {
    // A failed assertion must not leave the holder polling a gate that scratch cleanup removes.
    writeFileSync(join(dir, "gate"), "");
    assert.equal((await holder.done).code, 0);
  }
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["start holder", "off", "held", "end holder"]);
});

test("a successful bypass command preserves its own stderr, without internal job notices", { timeout: 60_000 }, async (t) => {
  const { env } = await scratch(t);
  for (const mode of ["off", "held"]) {
    const result = spawnSync(process.execPath, [MACHINE_SLOT, "echo command-stderr >&2"], { env: { ...env, PIVOT_CHECK_LOCK: mode }, encoding: "utf8", timeout: 20_000 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "command-stderr\n");
  }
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

// The review on this branch's first head: a child whose parent exits is reparented to pid 1, which takes it out of the
// slot's process tree. The hold limit promised to stop everything the run started, and its tree walk lost that child and
// let the slot go while it still ran.
test("a grandchild reparented into a group of its own is stopped before the slot is let go", { timeout: 90_000 }, async (t) => {
  const { dir, env } = await scratch(t);
  const pidFile = join(dir, "pid");
  const child = join(dir, "child.sh");
  // The child records its own pid, ignores SIGTERM and sleeps. Its parent exits at once, so it reparents to pid 1: only
  // the group signal or the SIGKILL reaches it, never SIGTERM.
  writeFileSync(child, `#!/bin/sh\necho $$ > "$1"\ntrap "" TERM\nsleep 40\n`);
  const limited = { ...env, PIVOT_CHECK_LOCK_MAX_SECONDS: "1" };
  const started = Date.now();
  const stuck = slotted(limited, `sh -c "sh '${child}' '${pidFile}' &" ; sleep 60`);
  await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() !== "", "the reparented child to start");
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  const run = await stuck.done;
  assert.equal(run.code, 124, run.stderr);
  // The run ended within the limit plus its two grace periods, so nothing was left waiting on the child's own sleep.
  assert.ok(Date.now() - started < 20_000, `the run took ${Date.now() - started} ms, so it waited for the child`);
  // The contract the doc states: no answer until they are gone, so the run ended means this child has ended too.
  const alive = (): boolean => /^\s*[^Z\s]/.test(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout);
  assert.equal(alive(), false, `the reparented child ${pid} is still running after the slot was let go`);
  assert.equal((await slotted(env, "true").done).code, 0, "and the slot is free afterwards");
});

// The owner's decision (2026-12-04): a `cmd &` an Executor starts is meant to outlive its call. The slot must not change
// what the bash tool does, so a command that ends on its own leaves what it started running; only a run the slot itself
// stops (the hold limit, a killed holder) takes its children with it.
test("a background child outlives a slotted command that ends on its own, as it does without the slot", { timeout: 60_000 }, async (t) => {
  const { dir, env } = await scratch(t);
  const pidFile = join(dir, "pid");
  const child = join(dir, "child.sh");
  writeFileSync(child, `#!/bin/sh\necho $$ > "$1"\nsleep 20\n`);
  const started = Date.now();
  assert.equal((await slotted(env, `sh '${child}' '${pidFile}' & sleep 1; echo done`).done).code, 0);
  assert.ok(Date.now() - started < 15_000, "the command ended on its own, without waiting for the child");
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  const alive = (): boolean => /^\s*[^Z\s]/.test(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout);
  assert.equal(alive(), true, `the backgrounded child ${pid} was killed when the command ended, which the bash tool does not do`);
  process.kill(pid, "SIGKILL");
});

// The slot takes a command, then the arguments a caller appended to it: `pnpm run test:e2e -- --test-name-pattern "a b"`
// hands this entry the pattern as one argument, and joining them with spaces split it into words the inner script then
// refused, so the suite never started (a review finding on this branch's third head).
test("an appended argument keeps its spaces and shell characters through the slot", { timeout: 60_000 }, async (t) => {
  const { dir, env } = await scratch(t);
  const out = join(dir, "out");
  // The slot runs `<command> <quoted arguments>`; the command here prints what it receives, one line each.
  const run1 = spawnSync(process.execPath, [MACHINE_SLOT, `sh -c 'for a in "$@"; do echo "[$a]"; done' slot`, "a b c", "it's", '$HOME', "x;y"], {
    env: { ...env, PIVOT_CHECK_LOCK: "off" },
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(run1.status, 0, run1.stderr);
  writeFileSync(out, run1.stdout);
  assert.deepEqual(
    readFileSync(out, "utf8").trim().split("\n"),
    ["[a b c]", "[it's]", "[$HOME]", "[x;y]"],
    "each appended argument arrives whole, and none of it is expanded or split",
  );
});

// pnpm hands the runner's `--` separator to the script, where npm stripped it: the inner command must not see it.
test("the runner's -- separator is not passed on as an argument of its own", { timeout: 60_000 }, async (t) => {
  const { env } = await scratch(t);
  const command = `sh -c 'for a in "$@"; do echo "[$a]"; done' slot`;
  const shapes = [
    ["--"] as string[],
    ["--", "--base", "origin/dev"] as string[],
  ].map((appended) => {
    const result = spawnSync(process.execPath, [MACHINE_SLOT, command, ...appended], { env: { ...env, PIVOT_CHECK_LOCK: "off" }, encoding: "utf8", timeout: 30_000 });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.split("\n").filter((line) => line !== "");
  });
  // `--` on its own appends nothing; with flags after it, they arrive whole and without the separator in front.
  assert.deepEqual(shapes, [[], ["[--base]", "[origin/dev]"]], "the separator is dropped and the flags after it are appended as they are");
});

// A test that never ended held the check lock for about 27 minutes on 2026-12-04.
test("a run that holds the slot past its limit is stopped with everything it started, and the next run goes ahead", { timeout: 60_000 }, async (t) => {
  const { dir, env } = await scratch(t);
  const pidFile = join(dir, "pid");
  const limited = { ...env, PIVOT_CHECK_LOCK_MAX_SECONDS: "1" };
  const started = Date.now();
  const stuck = slotted(limited, `sleep 30 & echo $! > ${pidFile}; wait`);
  await until(() => existsSync(pidFile), "the stuck command to start");
  const next = slotted(env, "true");
  const run = await stuck.done;
  assert.equal(run.code, 124, run.stderr);
  assert.ok(Date.now() - started < 10_000);
  assert.match(run.stderr, /stopped the command after holding the lock for 1s \(PIVOT_CHECK_LOCK_MAX_SECONDS\)/);
  const pid = Number(readFileSync(pidFile, "utf8"));
  await until(() => !/^\s*[^Z\s]/.test(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout), "the command's child to stop");
  assert.equal((await next.done).code, 0);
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
    "npx --yes vitest",
    "pnpm exec vitest",
    "bunx vitest",
    "./node_modules/.bin/jest",
    "corepack pnpm test",
    "bash -c \"npm test\"",
    "sh -c 'node --test'",
    "time npm -w @pivot/core test",
    "pnpm test",
    "pnpm run check:changed -- --base origin/dev",
    "yarn test",
    "bun test",
  ];
  const light = [
    "git status",
    "rg -n 'node --test' scripts",
    "npm run typecheck",
    "npm run status -w @pivot/host",
    "node scripts/affected.ts --list",
    "echo npm test",
    "npm install",
    "pnpm run status",
    "cat test/x.test.ts",
    "rg \"npm test\" .",
    "rg -n 'vitest' docs",
    "ls node_modules/.bin",
    "git commit -m 'npm test fix'",
  ];
  assert.deepEqual(heavy.filter((command) => !isHeavy(command)), []);
  assert.deepEqual(light.filter((command) => isHeavy(command)), []);
});
