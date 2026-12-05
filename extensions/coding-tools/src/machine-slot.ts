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
// wait on itself. PIVOT_CHECK_LOCK_PORT moves the slot (tests); the default is 47317. A run that holds the slot longer
// than PIVOT_CHECK_LOCK_MAX_SECONDS (default an hour) is stopped, with everything it started, and ends with 124.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MACHINE_SLOT = fileURLToPath(import.meta.url);
export const DEFAULT_SLOT_PORT = 47_317;
const HOST = "127.0.0.1";
const POLL_MS = 500;
const NOTICE_EVERY_MS = 60_000;
const ASK_MS = 2000;
// A listener that never answers as a slot holder for this many polls is some other program on the port; waiting on it
// would never end.
const FOREIGN_LISTENER_POLLS = 4;
const BASH = existsSync("/bin/bash") ? "/bin/bash" : "bash";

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

/**
 * Waits for the slot and holds it until the returned server is closed or this process exits. Throws when the port's
 * listener is not a slot holder: that listener would never go away.
 */
export async function acquire(port: number, command: string, log: (line: string) => void): Promise<Server> {
  const holder: Holder = { pid: process.pid, command, cwd: process.cwd(), since: Date.now() };
  const started = Date.now();
  let noticed = 0;
  let foreign = 0;
  for (;;) {
    const server = await tryHold(port, { ...holder, since: Date.now() });
    if (server !== undefined) {
      if (noticed > 0) log(`check-lock: got the lock after waiting ${duration(Date.now() - started)}`);
      return server;
    }
    const other = await askHolder(port);
    if (other === undefined) {
      foreign += 1;
      if (foreign >= FOREIGN_LISTENER_POLLS) {
        throw new Error(`check-lock: something other than a Pivot check listens on ${HOST}:${port}, so the slot would never be free. Set PIVOT_CHECK_LOCK_PORT to another port, or stop that program.`);
      }
    } else {
      foreign = 0;
    }
    if (other === undefined || Date.now() - noticed >= NOTICE_EVERY_MS) {
      noticed = Date.now();
      const who =
        other === undefined
          ? `a program that is not a Pivot check listens on ${HOST}:${port}`
          : `pid ${other.pid} has held the lock for ${duration(Date.now() - other.since)}: ${other.command} in ${other.cwd}`;
      log(`check-lock: waiting ${duration(Date.now() - started)} so far; ${who} (port ${port}; PIVOT_CHECK_LOCK=off skips it)`);
    }
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
}

// The command runs in a process group of its own, which this wrapper can signal without signalling itself, and a watcher
// stops that group when the slot process dies: a killed run must not keep loading the machine beside the next one. The
// command is a positional argument, never part of this script, so no quoting of it can change what the wrapper does.
const WRAP = `
command=$1
pivot=$PPID
set -m
"$BASH" -c "$command" &
group=$!
( while kill -0 $$ 2>/dev/null && kill -0 "$pivot" 2>/dev/null && kill -0 -"$group" 2>/dev/null; do sleep 0.5; done
  kill -KILL -"$group" 2>/dev/null ) >/dev/null 2>&1 &
watcher=$!
set +m
wait "$group"
code=$?
kill -KILL -"$watcher" 2>/dev/null
exit "$code"
`;

/** Runs `command` in bash and answers its exit code. */
function run(command: string, env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((done) => {
    const child = spawn(BASH, ["-c", WRAP, "machine-slot", command], { stdio: "inherit", env });
    // Ctrl-C reaches the child through the process group; a kill aimed at this process alone is passed on.
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
    child.on("error", () => done(127));
    child.on("exit", (code, signal) => done(code ?? 128 + (signal === null ? 1 : 1)));
  });
}

const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * Shell text that runs `command` in the machine's slot. The slot's settings go with it: an Executor's shell gets only an
 * allowlisted environment, so the port and the limit set for the host would not reach it otherwise.
 */
export function inSlot(command: string, env: NodeJS.ProcessEnv = process.env): string {
  const port = env.PIVOT_CHECK_LOCK_PORT === undefined ? "" : `PIVOT_CHECK_LOCK_PORT=${quote(env.PIVOT_CHECK_LOCK_PORT)} `;
  return `${port}exec ${quote(process.execPath)} ${quote(MACHINE_SLOT)} ${quote(command)}`;
}

// A heavy command at a command position: the start, or after `;`, `&&`, `||`, `|`, `(`, a newline, `then` or `do`, past
// any `VAR=value`, `time`, `exec` and a package runner in front. What a quoted string holds is not a command position, so
// `rg "node --test"` stays light; a shell that runs one (`bash -c "npm test"`) is read on its own.
const POSITION = String.raw`(?:^|[;&|(\n]|\bthen\b|\bdo\b)\s*(?:[A-Za-z_]\w*=\S*\s+)*(?:(?:time|exec)\s+|npx\s+(?:-{1,2}\S+\s+)*|pnpm\s+(?:exec|dlx)\s+|yarn\s+dlx\s+|bunx\s+|corepack\s+)*`;
const HEAVY_COMMANDS: readonly string[] = [
  String.raw`(?:npm|pnpm|yarn|bun)\b[^;&|\n]*?\s(?:t|test|(?:run\s+|run-script\s+)?(?:test|check)[\w:.-]*)(?=\s|$|[;&|)])`,
  String.raw`(?:node|tsx)\b[^;&|\n]*?\s--test(?=\s|$|[;&|)])`,
  String.raw`(?:[^\s;&|]*/)?(?:vitest|jest|mocha)\b`,
];
const HEAVY = new RegExp(`${POSITION}(?:${HEAVY_COMMANDS.join("|")})`);
const QUOTED = /'[^']*'|"(?:[^"\\]|\\.)*"/g;
const SHELL_RUN = /(?:^|[;&|(\n]|\bthen\b)\s*(?:[A-Za-z_]\w*=\S*\s+)*(?:bash|sh|zsh|dash)\s+(?:-\S+\s+)*-c\s+('([^']*)'|"((?:[^"\\]|\\.)*)")/g;

/** Whether a shell command runs a test suite or a check, and so waits for the machine's slot. */
export function isHeavy(command: string): boolean {
  if (HEAVY.test(command.replace(QUOTED, '""'))) return true;
  for (const match of command.matchAll(SHELL_RUN)) {
    if (isHeavy(match[2] ?? match[3] ?? "")) return true;
  }
  return false;
}

async function main(): Promise<number> {
  const command = process.argv.slice(2).join(" ");
  if (command.trim() === "") {
    console.error(`usage: node ${MACHINE_SLOT} "<shell command>"`);
    return 2;
  }
  const mode = process.env.PIVOT_CHECK_LOCK;
  if (mode === "off" || mode === "held") return run(command, process.env);
  const port = slotPort();
  const server = await acquire(port, command, (line) => console.error(line));
  try {
    return await run(command, { ...process.env, PIVOT_CHECK_LOCK: "held" });
  } finally {
    server.close();
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === MACHINE_SLOT) {
  process.exitCode = await main();
}
