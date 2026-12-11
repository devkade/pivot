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
// PIVOT_CHECK_LOCK=held for its command, so a command that starts another slotted one (`check` → `pnpm test`) does not
// wait on itself. PIVOT_CHECK_LOCK_PORT moves the slot (tests); the default is 47317. A run that holds the slot longer
// than PIVOT_CHECK_LOCK_MAX_SECONDS (default an hour) is stopped, with everything it started, and ends with 124.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, rmSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { randomUUID } from "node:crypto";
import { constants, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MACHINE_SLOT = fileURLToPath(import.meta.url);
const DEFAULT_SLOT_PORT = 47_317;
const HOST = "127.0.0.1";
const POLL_MS = 500;
const NOTICE_EVERY_MS = 60_000;
const ASK_MS = 2000;
// A listener that never answers as a slot holder for this many polls is some other program on the port; waiting on it
// would never end.
const FOREIGN_LISTENER_POLLS = 4;
// The longest one run may hold the slot before its command is stopped. On 2026-12-04 a test that never ended held the
// check lock for about 27 minutes while every other session's check waited. A full `pnpm run check` takes a fraction of
// this; a release's run of every kill test may need PIVOT_CHECK_LOCK_MAX_SECONDS raised.
const DEFAULT_MAX_HOLD_SECONDS = 3600;
const TERM_GRACE_MS = 2000;
const KILL_GRACE_MS = 1000;
const STEP_MS = 50;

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

function maxHoldSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PIVOT_CHECK_LOCK_MAX_SECONDS ?? String(DEFAULT_MAX_HOLD_SECONDS);
  if (!/^[1-9]\d*$/.test(raw)) throw new RangeError(`PIVOT_CHECK_LOCK_MAX_SECONDS: ${raw} is not a positive whole number`);
  return Number(raw);
}

export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

/** Listens on the slot's port, or answers undefined when another process holds it. */
function tryHold(port: number, holder: Holder): Promise<Server | undefined> {
  return new Promise((done, fail) => {
    // A waiter that resets its connection while this answer socket serves it makes Node emit an 'error' event on that
    // socket, and an 'error' with no listener ends this process: the run under the slot stops mid-way and the port frees
    // while its command is still going (measured: a reset client crashed the slot in 10 of 10 probe runs, and none of 6
    // with this listener; a release check died this way on 2026-12-11). The connection is the only thing lost, so it is
    // destroyed and the slot stays held.
    const server = createServer((socket) => {
      socket.on("error", () => socket.destroy());
      socket.end(JSON.stringify(holder));
    });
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

/** Every live process with its group and parent, from one `ps`: a zombie nobody has reaped does not count. */
function liveProcesses(): ReadonlyMap<number, { readonly ppid: number; readonly pgid: number }> {
  const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,stat="], { encoding: "utf8" });
  const live = new Map<number, { ppid: number; pgid: number }>();
  for (const line of ps.stdout.split("\n")) {
    const [pid, ppid, pgid, stat] = line.trim().split(/\s+/);
    if (pid === undefined || ppid === undefined || pgid === undefined || stat === undefined || stat.startsWith("Z")) continue;
    // `ps` is this process's own child; it must not count as one to stop.
    if (Number(pid) === ps.pid) continue;
    live.set(Number(pid), { ppid: Number(ppid), pgid: Number(pgid) });
  }
  return live;
}

/** Every live process below this one, from one reading: what the hold limit stops, whichever group each sits in. */
function descendants(live = liveProcesses()): number[] {
  const children = new Map<number, number[]>();
  for (const [pid, { ppid }] of live) children.set(ppid, [...(children.get(ppid) ?? []), pid]);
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

/**
 * Stops everything the run started, and answers only once none of it is left.
 *
 * Two things reach it, and both are needed. The command's process group is signalled by number, which covers a child
 * whose parent exited: that child reparents to pid 1 and leaves this process's tree, so a walk of the tree alone lost it
 * and let the slot go while it still ran (a review finding on this branch's first head). The tree is walked as well, for
 * anything that asked for a group of its own.
 */
async function stopDescendants(group: number | undefined): Promise<void> {
  const owned = new Set(descendants());
  if (group !== undefined) signalGroup(group, "SIGTERM");
  signalAll([...owned], "SIGTERM");
  let left = await untilGone(TERM_GRACE_MS, owned, group);
  if (left.length === 0) return;
  if (group !== undefined) signalGroup(group, "SIGKILL");
  signalAll(left, "SIGKILL");
  left = await untilGone(KILL_GRACE_MS, owned, group);
  assertNothingLeft(left);
}

function signalGroup(group: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-group, signal);
  } catch {
    // the whole group is gone, which is the state the caller wanted
  }
}

/** Says so when something survived both signals, instead of reporting a clean stop the slot cannot back up. */
function assertNothingLeft(left: readonly number[]): void {
  if (left.length === 0) return;
  console.error(`check-lock: ${left.length} process(es) survived the stop (${left.join(", ")}); the slot is still let go`);
}

/**
 * Waits up to `ms` for every pid in `owned` and in the run's group to end, and answers the ones still live. One `ps`
 * reading serves both, and the wait runs twice per stop.
 */
async function untilGone(ms: number, owned: Set<number>, group: number | undefined): Promise<number[]> {
  const deadline = Date.now() + ms;
  for (;;) {
    const live = liveProcesses();
    for (const pid of descendants(live)) owned.add(pid);
    const left = [...live].filter(([pid, { pgid }]) => pid !== process.pid && (owned.has(pid) || (group !== undefined && pgid === group))).map(([pid]) => pid);
    if (left.length === 0 || Date.now() >= deadline) return left;
    await new Promise((done) => setTimeout(done, STEP_MS));
  }
}

// The command runs in a process group of its own, which this wrapper can signal without signalling itself, and a watcher
// stops that group when the slot process dies: a killed run must not keep loading the machine beside the next one. The
// command is a positional argument, never part of this script, so no quoting of it can change what the wrapper does.
//
// The group's id is the wrapper's own child pid, which the slot reads back from `group=`: everything the command starts
// inherits that group unless it asks for one of its own, so a child whose parent exits (which reparents it to pid 1 and
// takes it out of the slot's process tree) is still in the group and is stopped with the rest.
//
// The watcher kills the group only when the slot process is gone while the command still runs. A command that ends on its
// own leaves whatever it started running: an Executor's `cmd &` is meant to outlive its call (the owner's decision,
// 2026-12-04), and the slot must not change what the bash tool does. The hold limit stops a run that overstays. The loop
// watches the command's own pid, not its group, since the group outlives the command by design.
const WRAP = `
command=$1
pivot=$PPID
# Job-control notices belong to this wrapper, not the command's stderr.
exec 4>&2 2>/dev/null
set -m
"$BASH" -c "$command" 2>&4 4>&- &
group=$!
echo "group=$group" >&3
( while kill -0 "$pivot" 2>/dev/null && kill -0 "$group" 2>/dev/null; do sleep 0.5; done
  kill -0 "$group" 2>/dev/null || exit 0
  kill -KILL -"$group" 2>/dev/null ) >/dev/null 2>&1 &
watcher=$!
exec 4>&-
set +m
wait "$group"
code=$?
# The watcher must be gone before this exits. Otherwise it wakes after the slot process is gone, sees the group still
# alive for the background child the command left behind, and kills it: a backgrounded command stopped outliving its
# call, which is not what the bash tool does (measured: 1 run of 3 lost the child).
kill -KILL -"$watcher" 2>/dev/null
wait "$watcher" 2>/dev/null
exit "$code"
`;

/**
 * Runs `command` in bash and answers its exit code. With `seconds`, a command still running then is stopped (SIGTERM to
 * it and everything below it, SIGKILL after a grace period, and the slot is let go only once they are gone) and the run
 * ends with 124, the code `timeout(1)` uses.
 */
function run(command: string, env: NodeJS.ProcessEnv, seconds?: number): Promise<number> {
  return new Promise((done) => {
    // fd 3 is the wrapper's own channel back to this process: one line, `group=<pid>`, written before the command
    // starts. It is how the hold limit learns the command's process group, which reaches the children a tree walk cannot.
    // It is a file rather than a pipe on purpose: a pipe is inherited by everything the command starts, so a backgrounded
    // child holds it open and this process cannot end until that child does (measured: `cmd & sleep 1` took 20 s, the
    // child's own lifetime, and the child was killed on the way out).
    const report = join(tmpdir(), `pivot-slot-group-${process.pid}-${randomUUID()}`);
    const fd = openSync(report, "w+");
    const child = spawn(BASH, ["-c", WRAP, "machine-slot", command], { stdio: ["inherit", "inherit", "inherit", fd], env });
    const group = (): number | undefined => {
      try {
        const match = /group=(\d+)/.exec(readFileSync(report, "utf8"));
        return match === null ? undefined : Number(match[1]);
      } catch {
        return undefined;
      }
    };
    const forgetReport = (): void => {
      closeSync(fd);
      rmSync(report, { force: true });
    };
    // Ctrl-C reaches the child through the process group; a kill aimed at this process alone is passed on.
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
    let stopping: Promise<void> | undefined;
    const stop = (): Promise<void> =>
      (stopping ??= (async () => {
        console.error(`\ncheck-lock: stopped the command after holding the lock for ${duration((seconds ?? 0) * 1000)} (PIVOT_CHECK_LOCK_MAX_SECONDS); other sessions were waiting`);
        await stopDescendants(group());
      })());
    const timer =
      seconds === undefined
        ? undefined
        : setTimeout(() => {
            void stop();
          }, seconds * 1000);
    const finish = (code: number): void => {
      clearTimeout(timer);
      forgetReport();
      done(code);
    };
    child.on("error", () => finish(127));
    child.on("exit", (code, signal) => {
      if (stopping === undefined) return finish(code ?? 128 + (signal === null ? 1 : constants.signals[signal]));
      void stopping.then(() => finish(124));
    });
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
  // The first argument is the command; anything after it is what a caller appended (`pnpm run x -- <flags>` reaches the
  // script's own command line with the flags). Those are re-quoted one by one instead of joined with spaces: a value with
  // a space in it, `--test-name-pattern "a test name"`, otherwise splits into words the inner script then refuses, and
  // the suite never starts (a review finding on this branch's third head). The runner hands over the `--` separator
  // itself, where npm dropped it, so it is taken off here: with it, `pnpm run check:changed -- --base origin/dev` would
  // append a `--` to the command line and the inner script would read every flag after it as a test runner's.
  const [first, ...appended] = process.argv.slice(2);
  const rest = appended[0] === "--" ? appended.slice(1) : appended;
  const command = first === undefined ? "" : [first, ...rest.map(quote)].join(" ");
  if (command.trim() === "") {
    console.error(`usage: node ${MACHINE_SLOT} "<shell command>" [<argument>…]`);
    return 2;
  }
  const mode = process.env.PIVOT_CHECK_LOCK;
  if (mode === "off" || mode === "held") return run(command, process.env);
  const port = slotPort();
  const seconds = maxHoldSeconds();
  const server = await acquire(port, command, (line) => console.error(line));
  try {
    return await run(command, { ...process.env, PIVOT_CHECK_LOCK: "held" }, seconds);
  } finally {
    server.close();
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === MACHINE_SLOT) {
  process.exitCode = await main();
}
