import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { discordPath, readEvents, resultPath, type ChildEvent } from "./events.ts";
import { initDiscordState, type InitDiscordOptions } from "./discord-persistent.ts";

const CHILD = fileURLToPath(new URL("./child.ts", import.meta.url));

// One run per kill point: a kill fires at an exact program point, never at a time, so a repeat meets the same point.
// Raise PIVOT_KILL_REPEATS by hand when a race outside the kill point is suspected.
export const REPEATS = Math.max(1, Number(process.env.PIVOT_KILL_REPEATS ?? 1));
// Child processes alive at once in this test file: half the cores.
const MAX_PROCESSES = Math.max(2, Math.floor(availableParallelism() / 2));
const CHILD_TIMEOUT_MS = 120_000;

let running = 0;
const queue: (() => void)[] = [];
async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_PROCESSES) await new Promise<void>((resolve) => queue.push(resolve));
  running += 1;
  try {
    return await work();
  } finally {
    running -= 1;
    queue.shift()?.();
  }
}

export interface RunChildOptions {
  // The process to run; default is this directory's child.ts.
  readonly child?: string;
  readonly dir: string;
  readonly phase: "run" | "recover";
  readonly scenario: string;
  readonly tag?: string;
  readonly killAt?: string;
  readonly restartLimit?: number;
  readonly holdExec?: boolean;
}

export interface ChildRun {
  readonly tag: string;
  readonly pid: number;
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly events: readonly ChildEvent[];
  readonly logPath: string;
}

const logCounts = new Map<string, number>();

export function runChild(options: RunChildOptions): Promise<ChildRun> {
  return slot(async () => {
    const tag = options.tag ?? options.phase;
    const index = (logCounts.get(options.dir) ?? 0) + 1;
    logCounts.set(options.dir, index);
    const logPath = join(options.dir, `child-${index}-${tag}.log`);
    const fd = openSync(logPath, "w");
    const env = { ...process.env };
    delete env.PIVOT_KILL_AT;
    if (options.killAt) env.PIVOT_KILL_AT = options.killAt;
    const args = ["--no-warnings", options.child ?? CHILD, "--dir", options.dir, "--phase", options.phase, "--scenario", options.scenario, "--tag", tag];
    if (options.restartLimit !== undefined) args.push("--restart-limit", String(options.restartLimit));
    if (options.holdExec) args.push("--hold-exec");
    const child = spawn(process.execPath, args, { env, stdio: ["ignore", fd, fd] });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, CHILD_TIMEOUT_MS);
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => resolve({ code, signal }));
    }).finally(() => {
      clearTimeout(timer);
      closeSync(fd);
    });
    const pid = child.pid!;
    return { tag, pid, ...exit, timedOut, events: readEvents(options.dir).filter((e) => e.pid === pid), logPath };
  });
}

function describeRun(run: ChildRun): string {
  let log = "";
  try {
    log = readFileSync(run.logPath, "utf8").split("\n").slice(-25).join("\n");
  } catch {
    log = "(no log)";
  }
  return `${run.tag}: code=${run.code} signal=${run.signal} timedOut=${run.timedOut}\n${log}`;
}

// A kill point that was never reached must fail the test: the child exits 3 (quiescent, kill not hit) instead of dying.
export function expectKilled(run: ChildRun, at: string): void {
  assert.ok(!run.timedOut, `child timed out\n${describeRun(run)}`);
  assert.equal(run.signal, "SIGKILL", `expected SIGKILL at ${at}\n${describeRun(run)}`);
  assert.ok(
    run.events.some((e) => e.t === "kill" && e.at === at),
    `the child died without logging a kill at ${at}\n${describeRun(run)}`,
  );
}

export function expectExit(run: ChildRun, code = 0): void {
  assert.ok(!run.timedOut, `child timed out\n${describeRun(run)}`);
  assert.equal(run.code, code, `expected exit ${code}\n${describeRun(run)}`);
}

export function freshDir(prefix: string, options?: InitDiscordOptions): string {
  const dir = mkdtempSync(join(tmpdir(), `pivot-kill-${prefix}-`));
  initDiscordState(discordPath(dir), options);
  return dir;
}

// Runs one repeat in a fresh directory. A passing repeat deletes it; a failing one keeps it and says where it is.
export async function inFreshDir(
  prefix: string,
  options: InitDiscordOptions | undefined,
  body: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = freshDir(prefix, options);
  try {
    await body(dir);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message}\n(kept ${dir}: child logs, discord.json, events.jsonl, pivot.sqlite)`, { cause: error });
  }
  logCounts.delete(dir);
  rmSync(dir, { recursive: true, force: true });
}

export interface RecoverOptions {
  readonly scenario: string;
  readonly restartLimit?: number;
  readonly holdExec?: boolean;
}

// The clean recover, then a second one that must change nothing (idempotence).
export async function recoverTwice(dir: string, options: RecoverOptions): Promise<{ first: ChildRun; second: ChildRun }> {
  const common = { dir, phase: "recover", ...options } as const;
  const first = await runChild({ ...common, tag: "recover" });
  expectExit(first);
  const platform = readFileSync(discordPath(dir), "utf8");
  const result = readFileSync(resultPath(dir), "utf8");
  const second = await runChild({ ...common, tag: "recover2" });
  expectExit(second);
  assert.equal(readFileSync(discordPath(dir), "utf8"), platform, "a second recover changed the Discord state");
  assert.equal(readFileSync(resultPath(dir), "utf8"), result, "a second recover changed the core's reads");
  return { first, second };
}
