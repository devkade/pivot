import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./check-lock.ts", import.meta.url));

function scratch(t: TestContext): { dir: string; lock: string } {
  const dir = mkdtempSync(join(tmpdir(), "pivot-check-lock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, lock: join(dir, "lock") };
}

interface Run {
  readonly code: number | null;
  readonly stderr: string;
}

// A wrapper runs in its own process group, and the test kills the whole group when it ends, however it ends: a command
// that outlives the wrapper (the SIGKILL test leaves one on purpose) keeps polling for a gate that the scratch removal
// may delete before it looks. A piped wrapper's stderr closes only when its whole group has exited; after that the group
// id may belong to someone else, so the kill is skipped.
function grouped(t: TestContext, command: string, env: NodeJS.ProcessEnv, stdio: "ignore" | ["ignore", "inherit", "pipe"]): ChildProcess {
  const child = spawn(process.execPath, [SCRIPT, command], { env: { ...process.env, ...env }, stdio, detached: true });
  let groupGone = false;
  if (stdio !== "ignore") child.on("close", () => (groupGone = true));
  t.after(() => {
    if (groupGone) return;
    try {
      process.kill(-(child.pid as number), "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  });
  return child;
}

function locked(t: TestContext, lock: string, command: string, env: NodeJS.ProcessEnv = {}): { done: Promise<Run>; pid: number | undefined; stderr: () => string } {
  const child = grouped(t, command, { PIVOT_CHECK_LOCK: "", PIVOT_CHECK_LOCK_DIR: lock, ...env }, ["ignore", "inherit", "pipe"]);
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += chunk;
  });
  return { pid: child.pid, stderr: () => stderr, done: new Promise((resolve) => child.on("close", (code) => resolve({ code, stderr }))) };
}

async function until(holds: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// Each command appends "start <name>" and "end <name>" around a wait for a release file, so an overlap shows as two
// starts in a row. The wait is bounded as a backstop for a runner that is itself killed before its cleanup runs.
const marked = (log: string, name: string, gate: string) =>
  `echo start ${name} >> ${log}; n=0; while [ ! -e ${gate} ] && [ $n -lt 1200 ]; do n=$((n+1)); sleep 0.05; done; echo end ${name} >> ${log}`;

test("a second run waits for the first, names its holder, and then runs: the two never overlap", { timeout: 60_000 }, async (t) => {
  const { dir, lock } = scratch(t);
  const log = join(dir, "log");
  const first = locked(t, lock, marked(log, "first", join(dir, "gate-first")));
  await until(() => existsSync(log), "the first command to start");
  const second = locked(t, lock, marked(log, "second", join(dir, "gate-second")));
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
  assert.equal(existsSync(lock), false, "the last run leaves no lock behind");
});

test("a lock left by a killed run is reclaimed and the next run goes ahead", { timeout: 60_000 }, async (t) => {
  const { dir, lock } = scratch(t);
  const log = join(dir, "log");
  const gate = join(dir, "gate");
  // The orphaned shell keeps the pipe open until its gate opens, so wait for the wrapper's own exit.
  const killed = grouped(t, marked(log, "killed", gate), { PIVOT_CHECK_LOCK: "", PIVOT_CHECK_LOCK_DIR: lock }, "ignore");
  await until(() => existsSync(log), "the first command to start");
  const exited = new Promise((resolve) => killed.on("exit", resolve));
  killed.kill("SIGKILL");
  await exited;
  assert.ok(existsSync(join(lock, "owner.json")), "SIGKILL left the lock in place");
  const next = await locked(t, lock, `echo ran >> ${log}`).done;
  writeFileSync(gate, "");
  assert.equal(next.code, 0, next.stderr);
  assert.match(next.stderr, new RegExp(`removed a stale lock left by pid ${killed.pid}`));
  assert.match(readFileSync(log, "utf8"), /ran/);
});

test("a holder pid that now belongs to another program does not hold the lock", { timeout: 60_000 }, async (t) => {
  const { lock } = scratch(t);
  const other = spawn("sleep", ["30"]);
  t.after(() => other.kill());
  mkdirSync(lock);
  writeFileSync(join(lock, "owner.json"), JSON.stringify({ token: "old", pid: other.pid, command: "npm run check", cwd: "/x", since: Date.now() }));
  const next = await locked(t, lock, "true").done;
  assert.equal(next.code, 0, next.stderr);
  assert.match(next.stderr, new RegExp(`removed a stale lock left by pid ${other.pid}`));
});

test("a lock directory with no owner file is reclaimed after a few polls", { timeout: 60_000 }, async (t) => {
  const { lock } = scratch(t);
  mkdirSync(lock);
  writeFileSync(join(lock, "junk"), "");
  const next = await locked(t, lock, "true").done;
  assert.equal(next.code, 0, next.stderr);
  assert.match(next.stderr, /removed a lock with no owner file/);
});

test("PIVOT_CHECK_LOCK=off and a nested run under the lock both run at once, without the lock", { timeout: 60_000 }, async (t) => {
  const { dir, lock } = scratch(t);
  const log = join(dir, "log");
  const holder = locked(t, lock, marked(log, "holder", join(dir, "gate")));
  await until(() => existsSync(log), "the holder to start");
  for (const mode of ["off", "held"]) {
    const result = spawnSync(process.execPath, [SCRIPT, `echo ${mode} >> ${log}`], {
      env: { ...process.env, PIVOT_CHECK_LOCK: mode, PIVOT_CHECK_LOCK_DIR: lock },
      encoding: "utf8",
      timeout: 20_000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "", `${mode}: no wait`);
  }
  writeFileSync(join(dir, "gate"), "");
  assert.equal((await holder.done).code, 0);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["start holder", "off", "held", "end holder"]);
});

test("the command sees PIVOT_CHECK_LOCK=held, and its exit code is the run's", { timeout: 60_000 }, async (t) => {
  const { lock } = scratch(t);
  const env = spawnSync(process.execPath, [SCRIPT, 'test "$PIVOT_CHECK_LOCK" = held'], {
    env: { ...process.env, PIVOT_CHECK_LOCK: "", PIVOT_CHECK_LOCK_DIR: lock },
    encoding: "utf8",
  });
  assert.equal(env.status, 0, env.stderr);
  const failing = spawnSync(process.execPath, [SCRIPT, "exit 7"], { env: { ...process.env, PIVOT_CHECK_LOCK: "", PIVOT_CHECK_LOCK_DIR: lock }, encoding: "utf8" });
  assert.equal(failing.status, 7);
  assert.equal(existsSync(lock), false, "a failing command releases the lock");
});
