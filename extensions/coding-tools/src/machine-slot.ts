#!/usr/bin/env node
// One slot per machine for heavy commands: test suites and checks. Several sessions on one host each running the full
// suite at once pushed the load past 50 and turned wall-clock test deadlines into failures (3–4 per run); the same runs
// one after another failed none. A second run waits here, says who holds the slot and for how long, and starts when it
// is free. The repo's check scripts and the bash tool share it, so a Ticket's `node --test` waits for another's check.
//
//   node machine-slot.ts "<shell command>"
//
// The slot is a TCP port on 127.0.0.1 that the holder listens on. Only one process can listen on it, and the kernel
// frees it the moment the holder exits, however it exits, so there is no stale lock to recover. Recovering one (the
// directory lock this replaces) let two runs overlap when two waiters recovered at once (#319). A waiter that connects
// is told who holds it.
//
// PIVOT_CHECK_LOCK=off runs the command without the slot (CI, where each job has its own machine). The slot sets
// PIVOT_CHECK_LOCK=held for its command, so a command that starts another slotted one (`check` → `npm test`) does not
// wait on itself. PIVOT_CHECK_LOCK_PORT moves the slot (tests); the default is 47317.
import { spawn, spawnSync } from "node:child_process";
import { connect, createServer, type Server } from "node:net";
import { constants } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MACHINE_SLOT = fileURLToPath(import.meta.url);
export const DEFAULT_SLOT_PORT = 47_317;
const HOST = "127.0.0.1";
const POLL_MS = 500;
const NOTICE_EVERY_MS = 60_000;
const ASK_MS = 2000;
// How long the command may run once it has the slot; set by the bash tool through `inSlot`.
const SECONDS_ENV = "PIVOT_SLOT_SECONDS";

export interface Holder {
  readonly pid: number;
  readonly command: string;
  readonly cwd: string;
  readonly since: number;
}

export function slotPort(env: NodeJS.ProcessEnv = process.env): number {
  const port = Number(env.PIVOT_CHECK_LOCK_PORT ?? DEFAULT_SLOT_PORT);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) throw new RangeError(`PIVOT_CHECK_LOCK_PORT: ${env.PIVOT_CHECK_LOCK_PORT} is not a port`);
  return port;
}

export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

/** Listens on the slot's port, or answers undefined when another process holds it. */
function tryHold(port: number, holder: Holder): Promise<Server | undefined> {
  return new Promise((done, fail) => {
    const server = createServer((socket) => socket.end(JSON.stringify(holder)));
    server.once("error", (error: NodeJS.ErrnoException) => (error.code === "EADDRINUSE" ? done(undefined) : fail(error)));
    server.listen({ host: HOST, port, exclusive: true }, () => done(server));
  });
}

/** Who holds the slot, as the holder says; undefined when the port's listener is not a slot holder. */
function askHolder(port: number): Promise<Holder | undefined> {
  return new Promise((done) => {
    let text = "";
    const socket = connect({ host: HOST, port });
    socket.setTimeout(ASK_MS, () => socket.destroy());
    socket.on("data", (chunk) => {
      text += chunk;
    });
    socket.on("error", () => done(undefined));
    socket.on("close", () => {
      try {
        const holder = JSON.parse(text) as Holder;
        done(typeof holder.pid === "number" ? holder : undefined);
      } catch {
        done(undefined);
      }
    });
  });
}

/** Waits for the slot and holds it until the returned server is closed or this process exits. */
export async function acquire(port: number, command: string, log: (line: string) => void): Promise<Server> {
  const holder: Holder = { pid: process.pid, command, cwd: process.cwd(), since: Date.now() };
  const started = Date.now();
  let noticed: number | undefined;
  for (;;) {
    const server = await tryHold(port, { ...holder, since: Date.now() });
    if (server !== undefined) {
      if (noticed !== undefined) log(`check-lock: got the lock after waiting ${duration(Date.now() - started)}`);
      return server;
    }
    if (noticed === undefined || Date.now() - noticed >= NOTICE_EVERY_MS) {
      noticed = Date.now();
      const other = await askHolder(port);
      const who =
        other === undefined
          ? `a program that is not a Pivot check listens on ${HOST}:${port} (set PIVOT_CHECK_LOCK_PORT to another port)`
          : `pid ${other.pid} has held the lock for ${duration(Date.now() - other.since)}: ${other.command} in ${other.cwd}`;
      log(`check-lock: waiting ${duration(Date.now() - started)} so far; ${who} (port ${port}; PIVOT_CHECK_LOCK=off skips it)`);
    }
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
}

/** Every process below this one, from `ps`: what a timeout stops, whichever process group each sits in. */
function descendants(): number[] {
  const children = new Map<number, number[]>();
  for (const line of spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).stdout.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid !== undefined && ppid !== undefined && Number.isInteger(pid)) children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  const found: number[] = [];
  const visit = (pid: number): void => {
    for (const child of children.get(pid) ?? []) {
      found.push(child);
      visit(child);
    }
  };
  visit(process.pid);
  return found;
}

function signalAll(pids: readonly number[], signal: NodeJS.Signals): void {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {
      // ended in the meantime
    }
  }
}

const KILL_AFTER_MS = 2000;

/**
 * Runs `command` and answers its exit code. With `seconds`, a command still running then is stopped (SIGTERM to it and
 * everything below it, SIGKILL two seconds later) and the run ends with 124, the code `timeout(1)` uses. The clock
 * starts here, after the slot was taken: time spent waiting for it does not count.
 */
function run(command: string, env: NodeJS.ProcessEnv, seconds?: number): Promise<number> {
  return new Promise((done) => {
    const child = spawn(command, { shell: true, stdio: "inherit", env });
    // Ctrl-C reaches the child through the process group; a kill aimed at this process alone is passed on.
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
    let timedOut = false;
    const timer =
      seconds === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            console.error(`\nStopped after ${seconds} s, not counting time spent waiting for the machine's test slot. Pass a larger timeout if the command needs longer.`);
            const below = descendants();
            signalAll(below, "SIGTERM");
            setTimeout(() => signalAll(below, "SIGKILL"), KILL_AFTER_MS).unref();
          }, seconds * 1000);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      done(timedOut ? 124 : (code ?? 128 + (signal === null ? 1 : constants.signals[signal])));
    });
  });
}

const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/** Shell text that runs `command` in the machine's slot, stopped `seconds` after it got the slot when given. */
export function inSlot(command: string, seconds?: number): string {
  const limit = seconds === undefined ? "" : `${SECONDS_ENV}=${seconds} `;
  return `${limit}exec ${quote(process.execPath)} ${quote(MACHINE_SLOT)} ${quote(command)}`;
}


// A heavy command at a command position: the start, or after `;`, `&&`, `||`, `|`, `(`, a newline, `then` or `do`,
// past any `VAR=value`, `time`, `exec` or `npx` in front. Text that only mentions one (`rg "node --test"`) is not one.
const POSITION = String.raw`(?:^|[;&|(\n]|\bthen\b|\bdo\b)\s*(?:[A-Za-z_]\w*=\S*\s+)*(?:(?:time|exec|npx)\s+)*`;
const HEAVY_COMMANDS: readonly string[] = [
  String.raw`(?:npm|pnpm|yarn|bun)\b[^;&|\n]*?\s(?:t|test|(?:run\s+|run-script\s+)?(?:test|check)[\w:.-]*)(?=\s|$|[;&|)])`,
  String.raw`(?:node|tsx)\b[^;&|\n]*?\s--test(?=\s|$|[;&|)])`,
  String.raw`(?:vitest|jest|mocha)\b`,
];
const HEAVY = new RegExp(`${POSITION}(?:${HEAVY_COMMANDS.join("|")})`);

/** Whether a shell command runs a test suite or a check, and so waits for the machine's slot. */
export function isHeavy(command: string): boolean {
  return HEAVY.test(command);
}

async function main(): Promise<number> {
  const command = process.argv.slice(2).join(" ");
  if (command.trim() === "") {
    console.error(`usage: node ${MACHINE_SLOT} "<shell command>"`);
    return 2;
  }
  const raw = process.env[SECONDS_ENV];
  const seconds = raw === undefined ? undefined : Number(raw);
  if (seconds !== undefined && !(seconds > 0)) throw new RangeError(`${SECONDS_ENV}: ${raw} is not a number of seconds`);
  const env = { ...process.env };
  delete env[SECONDS_ENV];
  const mode = process.env.PIVOT_CHECK_LOCK;
  if (mode === "off" || mode === "held") return run(command, env, seconds);
  const server = await acquire(slotPort(), command, (line) => console.error(line));
  try {
    return await run(command, { ...env, PIVOT_CHECK_LOCK: "held" }, seconds);
  } finally {
    server.close();
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === MACHINE_SLOT) {
  process.exitCode = await main();
}
