import { setTimeout as delay } from "node:timers/promises";
import { awaitWithContext, withAbortSignal, type Context } from "@earendil-works/chord/context";
import { defineTool } from "@earendil-works/pi-durable";
import type { ExecutionEnv, ShellExecOptions } from "@earendil-works/pi-durable/env";
import { num, obj, opt, str } from "@earendil-works/pi-schema";

const DEFAULT_INTERVAL_SECONDS = 0.25;
const TAIL_CHARS = 8_192;

type ShellOptions = Pick<ShellExecOptions, "env" | "inheritEnv">;
type Condition = { command: string } | { path: string };

export function createWaitForTool(shell: ShellOptions) {
  return defineTool({
    name: "wait_for",
    description: "Wait for a file to exist or a shell command to exit 0. Use this instead of bash sleep loops. Supply exactly one condition. Commands may run repeatedly, so use a check without side effects. Returns whether the condition held, elapsed time and the last command's output tail.",
    parameters: obj({
      command: opt(str({ pattern: "\\S", description: "Shell command; the condition holds when it exits 0." })),
      path: opt(str({ pattern: "\\S", description: "Path to check for existence, relative to the working directory or absolute." })),
      timeout_seconds: num({ minimum: 0.01, maximum: 600, description: "Deadline in seconds, including time spent running probes." }),
      interval_seconds: opt(num({ minimum: 0.01, maximum: 60, description: `Seconds between checks (default ${DEFAULT_INTERVAL_SECONDS}).` })),
    }),
    async execute({ command, path, timeout_seconds, interval_seconds = DEFAULT_INTERVAL_SECONDS }, api, context) {
      const condition: Condition | undefined = command !== undefined && path === undefined ? { command }
        : path !== undefined && command === undefined ? { path } : undefined;
      if (condition === undefined) throw new TypeError("Supply exactly one of command or path");
      const env = api.env;
      if (env === undefined) throw new Error("No execution environment is configured");
      const text = await poll(condition, env, shell, timeout_seconds * 1_000, interval_seconds * 1_000, context);
      return { output: [{ type: "text", text }] };
    },
  });
}

async function poll(condition: Condition, env: ExecutionEnv, shell: ShellOptions, timeoutMs: number, intervalMs: number, context: Context): Promise<string> {
  const start = performance.now();
  const deadline = AbortSignal.timeout(Math.ceil(timeoutMs));
  const probeContext = withAbortSignal(deadline, context);
  const signal = probeContext.abortSignal ?? deadline;
  let tail = "";
  let met = false;
  try {
    while (!signal.aborted && performance.now() - start < timeoutMs) {
      const checkedAt = performance.now();
      if ("command" in condition) {
        tail = "";
        const result = await env.exec(condition.command, {
          ...shell,
          cwd: env.cwd,
          onOutput: (chunk) => { tail = (tail + chunk).slice(-TAIL_CHARS); },
        }, probeContext);
        if (!result.ok) throw result.error;
        met = result.value.exitCode === 0;
      } else {
        const result = await awaitWithContext(env.fileInfo(condition.path, probeContext), probeContext);
        if (!result.ok && result.error.code !== "not_found" && result.error.code !== "not_directory") throw result.error;
        met = result.ok;
      }
      if (met) break;
      const next = Math.min(checkedAt + intervalMs, start + timeoutMs);
      await delay(Math.max(0, next - performance.now()), undefined, { signal });
    }
  } catch (error) {
    context.abortSignal?.throwIfAborted();
    if (!deadline.aborted) throw error;
  }
  context.abortSignal?.throwIfAborted();
  const elapsed = performance.now() - start;
  const status = met && elapsed < timeoutMs
    ? `Condition met after ${Math.round(elapsed)} ms`
    : `Condition not met after ${Math.round(elapsed)} ms (deadline reached)`;
  return `${status}${tail === "" ? "" : `\nLast command output tail:\n${tail}`}`;
}
