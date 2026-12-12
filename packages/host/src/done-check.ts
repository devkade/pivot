// A Ticket's done-when check, run by the host (core done-check.ts): one shell command in the Ticket's own directory, with
// the narrow environment Pivot's shells get and a deadline. The core decides when a check is due and what its result means;
// only running a command needs the deployment (its shell, its HOME, its pnpm store).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import type { DoneCheckResult, DoneChecks } from "@pivot/core";

const BASH = existsSync("/bin/bash") ? "/bin/bash" : "bash";

// A check is a test run, a typecheck or a build. Ten minutes covers what a person asks for, and a command still running then
// is killed so a Ticket cannot hang on its own check. Deliberately not a setting: a command that needs longer says so in
// the command it was given.
export const DONE_CHECK_TIMEOUT_SECONDS = 600;

// How much of the output this keeps. The core shows a reader the end; this cap is what stops a runaway command from filling
// memory before the deadline.
const KEEP_CHARS = 64 * 1024;

// How long a command's process group gets to end after the deadline's SIGTERM before it is killed outright.
const FORCE_MS = 2000;

// The keys a check inherits from the host, the same allowlist `@pivot/coding-tools`' `shellEnv` gives an Executor's bash:
// nothing of Pivot's own reaches the command, HOME is the agent's, and pnpm is told the store this tree was installed from
// so a worktree does not rebuild its node_modules into a second one.
const ENV_KEYS: readonly string[] = ["PATH", "LANG", "TMPDIR", "PIVOT_CHECK_LOCK_PORT", "PIVOT_CHECK_LOCK_MAX_SECONDS", "PIVOT_TEST_CONCURRENCY", "PIVOT_TEST_TIMEOUT_MS"];

export interface DoneCheckRunnerOptions {
  // Each Ticket works in <workRoot>/<ticketId>, used when the period recorded no directory of its own.
  readonly workRoot: string;
  readonly agentHome: string;
  readonly pnpmStoreDir?: string;
  readonly extraEnv?: readonly string[];
  // Seconds a command may run. Overridden only by a test, which needs a deadline it can wait for.
  readonly timeoutSeconds?: number;
}

function checkEnv(options: DoneCheckRunnerOptions): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of [...ENV_KEYS, ...(options.extraEnv ?? [])]) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  env.HOME = options.agentHome;
  if (options.pnpmStoreDir !== undefined) env.pnpm_config_store_dir = options.pnpmStoreDir;
  env.PIVOT_AGENT_SESSION = "1";
  return env;
}

// Keeps the end of what the command printed: a failing check explains itself last, and a long run must not grow without
// bound. It streams both pipes into one buffer, as the shell tool's combined output does.
function collector() {
  let kept = "";
  const append = (chunk: Buffer): void => {
    kept += chunk.toString("utf8");
    if (kept.length > KEEP_CHARS) kept = kept.slice(kept.length - KEEP_CHARS);
  };
  return { append, text: () => kept };
}

function runOnce(command: string, where: { readonly cwd: string; readonly env: Record<string, string>; readonly seconds: number }): Promise<DoneCheckResult> {
  return new Promise((resolve) => {
    const output = collector();
    let settled = false;
    const finish = (result: DoneCheckResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(BASH, ["-c", command], { cwd: where.cwd, env: where.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      finish({ exitCode: 127, output: `the shell could not start in ${where.cwd}`, timedOut: false });
      return;
    }
    child.stdout?.on("data", output.append);
    child.stderr?.on("data", output.append);
    let timedOut = false;
    const kill = (signal: NodeJS.Signals): void => {
      if (child.pid === undefined) return;
      // The whole group: a check that starts a test runner or a build leaves children behind otherwise. The minus sign is the
      // detached spawn's own group, which is why this never reaches the host.
      try {
        process.kill(-child.pid, signal);
      } catch {
        // the group ended on its own, which is the state the deadline wanted
      }
    };
    const deadline = setTimeout(() => {
      timedOut = true;
      kill("SIGTERM");
      // Kept referenced: once the command got its SIGTERM this timer is what still owns the group.
      setTimeout(() => kill("SIGKILL"), FORCE_MS);
    }, where.seconds * 1000);
    deadline.unref();
    child.on("error", () => {
      clearTimeout(deadline);
      finish({ exitCode: 127, output: output.text(), timedOut: false });
    });
    child.on("close", (code, signal) => {
      clearTimeout(deadline);
      const exitCode = timedOut ? 124 : (code ?? 128 + (signal === null ? 0 : (constants.signals[signal] ?? 0)));
      finish({ exitCode, output: output.text(), timedOut });
    });
  });
}

// The `DoneChecks` the core is given. `dir` is the directory the Ticket's period recorded; a Ticket that recorded none works
// in its own directory under the work root, which is where the built-in Executor starts it.
export function doneCheckRunner(options: DoneCheckRunnerOptions): DoneChecks {
  const env = checkEnv(options);
  const seconds = options.timeoutSeconds ?? DONE_CHECK_TIMEOUT_SECONDS;
  return {
    run: async ({ command, ticketId, dir }) => runOnce(command, { cwd: dir === null || dir === "" ? join(options.workRoot, ticketId) : dir, env, seconds }),
  };
}
