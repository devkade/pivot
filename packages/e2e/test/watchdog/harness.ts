import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { discordPath, readEvents, resultPath, type ChildEvent } from "../recovery/events.ts";
import { expectExit } from "../recovery/harness.ts";

export { expectExit, expectKilled, freshDir, inFreshDir, REPEATS } from "../recovery/harness.ts";

const CHILD = fileURLToPath(new URL("./child.ts", import.meta.url));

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
  readonly dir: string;
  readonly phase: "run" | "recover";
  readonly scenario: string;
  readonly tag?: string;
  readonly killAt?: string;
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
    const args = ["--no-warnings", CHILD, "--dir", options.dir, "--phase", options.phase, "--scenario", options.scenario, "--tag", tag];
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

// The clean recover, then a second one that must change nothing (idempotence).
export async function recoverTwice(dir: string, scenario: string): Promise<{ first: ChildRun; second: ChildRun }> {
  const common = { dir, phase: "recover", scenario } as const;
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
