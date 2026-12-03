#!/usr/bin/env node
// One machine-wide lock around the heavy checks. Several sessions on one host each running the full suite at once
// pushed the load past 50 and turned wall-clock test deadlines into failures (3–4 per run); the same code run one after
// another failed none. A second run waits here, says who holds the lock and for how long, and starts when it is free.
//
//   node scripts/check-lock.ts "<shell command>"
//
// PIVOT_CHECK_LOCK=off runs the command without the lock (CI, where each job has its own machine). The lock sets
// PIVOT_CHECK_LOCK=held for its command, so a locked script that calls another one (`check` → `npm test`) does not wait
// on itself. PIVOT_CHECK_LOCK_DIR moves the lock (tests); the default is `pivot-check.lock` in the OS temp dir.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = basename(fileURLToPath(import.meta.url));
const POLL_MS = 500;
const NOTICE_EVERY_MS = 60_000;
const OWNERLESS_POLLS = 10;

export interface Owner {
  readonly token: string;
  readonly pid: number;
  readonly command: string;
  readonly cwd: string;
  readonly since: number;
}

export function lockPath(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.PIVOT_CHECK_LOCK_DIR ?? join(tmpdir(), "pivot-check.lock"));
}

function readOwner(lock: string): Owner | undefined {
  try {
    return JSON.parse(readFileSync(join(lock, "owner.json"), "utf8")) as Owner;
  } catch {
    return undefined;
  }
}

// Alive and still this script: a PID the OS handed to another program after the holder was killed is not a holder.
export function holderAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  const ps = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  if (ps.status !== 0) return false;
  return ps.stdout.includes(SCRIPT);
}

// The lock is a directory renamed into place with its owner file already inside, so a reader never sees a lock
// without an owner. rename() onto an existing non-empty directory fails, which is the mutual exclusion.
function tryAcquire(lock: string, owner: Owner): boolean {
  const staging = `${lock}.${owner.token}`;
  mkdirSync(staging, { recursive: true });
  writeFileSync(join(staging, "owner.json"), `${JSON.stringify(owner)}\n`);
  try {
    renameSync(staging, lock);
    return true;
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOTEMPTY" || code === "EEXIST") return false;
    throw error;
  }
}

// Moves a dead holder's lock aside. Only the waiter whose rename wins removes it; if what it moved is a fresh lock
// another waiter took in between, it is put back.
function reclaim(lock: string, stale: Owner | undefined, token: string): boolean {
  const aside = `${lock}.stale.${token}`;
  try {
    renameSync(lock, aside);
  } catch {
    return false;
  }
  const moved = readOwner(aside);
  if (moved !== undefined && moved.token !== stale?.token) {
    try {
      renameSync(aside, lock);
    } catch {
      rmSync(aside, { recursive: true, force: true });
    }
    return false;
  }
  rmSync(aside, { recursive: true, force: true });
  return true;
}

export function release(lock: string, token: string): void {
  if (readOwner(lock)?.token === token) rmSync(lock, { recursive: true, force: true });
}

export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

export async function acquire(lock: string, command: string, log: (line: string) => void): Promise<Owner> {
  mkdirSync(dirname(lock), { recursive: true });
  const token = randomUUID();
  const started = Date.now();
  let noticed = 0;
  let ownerless = 0;
  for (;;) {
    const owner: Owner = { token, pid: process.pid, command, cwd: process.cwd(), since: Date.now() };
    if (tryAcquire(lock, owner)) {
      if (noticed > 0) log(`check-lock: got the lock after waiting ${duration(Date.now() - started)}`);
      return owner;
    }
    const holder = readOwner(lock);
    // A lock with no readable owner was not made by this script (renamed in whole); after a few polls it is stale.
    ownerless = holder === undefined && existsSync(lock) ? ownerless + 1 : 0;
    if (ownerless >= OWNERLESS_POLLS && reclaim(lock, undefined, token)) {
      log(`check-lock: removed a lock with no owner file at ${lock}`);
      continue;
    }
    if (holder !== undefined && !holderAlive(holder.pid)) {
      if (reclaim(lock, holder, token)) log(`check-lock: removed a stale lock left by pid ${holder.pid} (${holder.command} in ${holder.cwd}), which no longer runs`);
      continue;
    }
    if (holder !== undefined && Date.now() - noticed >= NOTICE_EVERY_MS) {
      noticed = Date.now();
      log(
        `check-lock: waiting ${duration(Date.now() - started)} so far; pid ${holder.pid} has held the lock for ${duration(Date.now() - holder.since)}: ` +
          `${holder.command} in ${holder.cwd} (lock ${lock}; PIVOT_CHECK_LOCK=off skips it)`,
      );
    }
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
}

const SIGNAL_NUMBERS: Partial<Record<NodeJS.Signals, number>> = { SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };

function run(command: string, env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((done) => {
    const child = spawn(command, { shell: true, stdio: "inherit", env });
    // Ctrl-C reaches the child through the process group; a kill aimed at this process alone is passed on.
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
    child.on("exit", (code, signal) => done(code ?? 128 + (signal === null ? 1 : (SIGNAL_NUMBERS[signal] ?? 1))));
  });
}

async function main(): Promise<number> {
  const command = process.argv.slice(2).join(" ");
  if (command.trim() === "") {
    console.error(`usage: node scripts/${SCRIPT} "<shell command>"`);
    return 2;
  }
  const mode = process.env.PIVOT_CHECK_LOCK;
  if (mode === "off" || mode === "held") return run(command, process.env);
  const lock = lockPath();
  const owner = await acquire(lock, command, (line) => console.error(line));
  const cleanup = (): void => release(lock, owner.token);
  process.on("exit", cleanup);
  try {
    return await run(command, { ...process.env, PIVOT_CHECK_LOCK: "held" });
  } finally {
    cleanup();
  }
}

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
