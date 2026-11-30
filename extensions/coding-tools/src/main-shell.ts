// Main's shell runner (`.scratch/main-never-blocks/issues/02`): a command Main runs never holds Main. It starts in its
// own process group with its output and its exit code in files, so the call can let go of it at any moment and the
// process keeps running; the core then owns it as a background shell job.
//
// Only Main's calls come here. An Executor's command stays on Durable's own bash tool: detaching one would end the
// Executor's run without a Report.
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord";
import { InboxDoc, type ToolExecutionApi, type ToolExecutionResult, type ToolRegistration } from "@earendil-works/pi-durable";
import { agentRole } from "@pivot/extension-api";

/** The tool-only core tool that records a job and gives it an owner and an end. */
const SHELL_JOB_OPEN = "shell_job_open";

const BASH = existsSync("/bin/bash") ? "/bin/bash" : "bash";

/** How often the runner reads new output and looks for the exit file. */
const POLL_MS = 100;

/** Queued input that frees Main at once: a person's message or an Executor's Report (both `followUp`), or a steer. */
const FREEING_MODES = new Set(["followUp", "steer"]);

export interface MainShellOptions {
  /** Seconds a command may hold Main. A job still running then becomes a Ticket of its own. */
  readonly limitSeconds: number;
  /** Where the output and exit files live: one directory per deployment, since prod and dev share `$TMPDIR`. */
  readonly jobsDir: string;
  /** The whole environment of the command, as `shellEnv` filters it; nothing of Pivot's own is inherited. */
  readonly env: Record<string, string>;
}

/**
 * Wraps `bash` so that in Main it runs through the job runner, keeping the plain tool's name, description, parameters
 * and output shape. An Executor's call, and any conversation outside Pivot, passes through untouched.
 */
export function mainShell(tool: ToolRegistration, options: MainShellOptions): ToolRegistration {
  return {
    ...tool,
    async execute(args, api, context) {
      if (agentRole(await api.agent(context)) !== "main") return tool.execute(args, api, context);
      return runInMain(args as { command: string; timeout?: number }, api, context, options);
    },
  };
}

type Stop = { readonly kind: "exit"; readonly code: number } | { readonly kind: "arrival" } | { readonly kind: "limit" } | { readonly kind: "deadline" };

async function runInMain(
  args: { readonly command: string; readonly timeout?: number },
  api: ToolExecutionApi,
  context: Context,
  options: MainShellOptions,
): Promise<ToolExecutionResult> {
  const limit = options.limitSeconds;
  if (typeof args.timeout === "number" && args.timeout > limit) {
    return {
      output: [{ type: "text", text: `Refused: a command Main runs moves to a ticket of its own after ${limit} s, so a longer timeout means nothing here. Drop it, or call create_ticket with a brief.` }],
      structuredOutput: { output: "", truncated: false, exitCode: -1 },
      isError: true,
    };
  }
  const job = start(args.command, { cwd: await cwdOf(api, context), jobsDir: options.jobsDir, env: options.env });
  // Until the process has ended or the core has recorded it, nothing but this call knows of it: whatever else ends the
  // call (an abort, a deadline, a throw from the inbox watch or the handoff, a refused handoff) ends the process too.
  let released = false;
  try {
    const followed = await follow(job, args, api, context, limit);
    released = followed.released;
    return followed.result;
  } finally {
    if (!released) {
      killGroup(job.pid);
      await remove(job);
    }
  }
}

/**
 * Streams the command's output until it ends or the call lets go of it, then hands a command still running to the core.
 * `released`: the process has ended and its files are gone, or a job record owns it now.
 */
async function follow(
  job: RunningJob,
  args: { readonly command: string; readonly timeout?: number },
  api: ToolExecutionApi,
  context: Context,
  limit: number,
): Promise<{ readonly released: boolean; readonly result: ToolExecutionResult }> {
  const startedAtMs = api.now();
  const deadlineMs = typeof args.timeout === "number" ? args.timeout * 1000 : undefined;

  let arrived = false;
  const inbox = await api.watchDoc(InboxDoc, api.conversationId, context);
  const inspect = (value: { readonly items: readonly { readonly mode: string }[] } | undefined): void => {
    if (value?.items.some((item) => FREEING_MODES.has(item.mode))) arrived = true;
  };
  inbox?.start(async (call) => {
    if (call.kind === "value") inspect(call.value);
  });
  inspect(inbox?.value);

  let offset = 0;
  const stream = async (): Promise<void> => {
    const handle = await open(job.out, "r").catch(() => undefined);
    if (handle === undefined) return;
    try {
      const { size } = await handle.stat();
      if (size <= offset) return;
      const buffer = Buffer.alloc(size - offset);
      await handle.read(buffer, 0, buffer.length, offset);
      offset = size;
      api.output(buffer.toString("utf8"));
    } finally {
      await handle.close();
    }
  };

  let stop: Stop | undefined;
  while (stop === undefined) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    await stream();
    const code = await readExit(job.exit);
    if (code !== undefined) stop = { kind: "exit", code };
    else if (context.abortSignal?.aborted === true) break;
    else if (arrived) stop = { kind: "arrival" };
    else if (deadlineMs !== undefined && api.now() - startedAtMs >= deadlineMs) stop = { kind: "deadline" };
    else if (api.now() - startedAtMs >= limit * 1000) stop = { kind: "limit" };
  }
  await inbox?.stop();

  // The person asked to stop, or the deadline they set passed: the process ends with the call, nothing is left running.
  if (stop === undefined) throw new Error("the command was aborted");
  if (stop.kind === "deadline") {
    const result: ToolExecutionResult = {
      output: [{ type: "text", text: `${api.retainedOutput().text}\nStopped after ${args.timeout} s, the timeout this call asked for.` }],
      structuredOutput: { output: api.retainedOutput().text, truncated: api.retainedOutput().truncated, exitCode: -1 },
      isError: true,
    };
    return { released: false, result };
  }

  let code = stop.kind === "exit" ? stop.code : undefined;
  if (code === undefined) {
    const handoff = await handOver(job, { command: args.command, startedAtMs, limit, arrival: stop.kind === "arrival" }, api, context);
    if (handoff.taken) return { released: true, result: handoff.result };
    // The core refuses a pid that is gone, so the likeliest refusal is a command that ended after the last poll: its
    // result is right here. Any other refusal is what Main is told, and the process ends with the call.
    code = await readExit(job.exit);
    if (code === undefined) return { released: false, result: handoff.result };
    await stream();
  }
  await remove(job);
  const retained = api.retainedOutput();
  const result: ToolExecutionResult = {
    output: [{ type: "text", text: retained.text }],
    structuredOutput: { output: retained.text, truncated: retained.truncated, exitCode: code },
    ...(code === 0 ? {} : { isError: true as const }),
  };
  return { released: true, result };
}

/**
 * Gives a command that is still running to the core as a background job. Not `taken`: no job records it, and `result`
 * says so instead of promising a result that would never arrive.
 */
async function handOver(
  job: RunningJob,
  how: { readonly command: string; readonly startedAtMs: number; readonly limit: number; readonly arrival: boolean },
  api: ToolExecutionApi,
  context: Context,
): Promise<{ readonly taken: boolean; readonly result: ToolExecutionResult }> {
  const { command, startedAtMs, limit } = how;
  const opened = await api.executeTool(SHELL_JOB_OPEN, { command, pid: job.pid, startedAt: job.startedAt, out: job.out, exit: job.exit, startedAtMs, limitSeconds: limit }, context);
  const result = opened.isError ? undefined : (opened.structuredOutput as { readonly jobId?: unknown; readonly ticket?: string } | undefined);
  const retained = api.retainedOutput();
  if (typeof result?.jobId !== "string" || result.jobId === "") {
    // A refusal's text (the core's own, or the Harness's for a call that threw or was aborted) is in its error diagnostics.
    const errors = opened.diagnostics.filter((diagnostic) => diagnostic.severity === "error").map((diagnostic) => diagnostic.message);
    const why = errors.length > 0 ? errors.join("; ") : "shell_job_open returned no job id";
    const text = `${retained.text}\nThe command could not be handed over as a background job, so it was stopped: ${why}`;
    return { taken: false, result: { output: [{ type: "text", text }], structuredOutput: { output: retained.text, truncated: retained.truncated, exitCode: -1 }, isError: true } };
  }
  const jobId = result.jobId;
  // Main kept probing for 17 s after a detach in verify-pivot run 20261117-141547 while a person's message waited; the
  // result says plainly that there is nothing to check and the next message comes first.
  const next = "Do not look for it or wait on it: end your turn now, and answer the next message.";
  const text =
    result.ticket !== undefined
      ? `Job ${jobId} was still running after ${limit} s and moved to ticket ${result.ticket}; Pivot posts the start notice there and the ticket reports the result. ${next}`
      : how.arrival
        ? `Job ${jobId} keeps running in the background. If it ends within ${limit} s of its start its result arrives as a message; otherwise it moves to a ticket of its own. ${next}`
        : `Job ${jobId} keeps running in the background; its result arrives as a message. ${next}`;
  return {
    taken: true,
    result: { output: [{ type: "text", text: `${retained.text}\n${text}` }], structuredOutput: { output: retained.text, truncated: retained.truncated, exitCode: -1, fullOutputPath: job.out } },
  };
}

type RunningJob = { readonly pid: number; readonly startedAt: string; readonly out: string; readonly exit: string };

/**
 * Starts the command in its own process group, writing to files. The command is a positional argument of the wrapper
 * script, never part of it, so no quoting of it can change what the wrapper does.
 */
function start(command: string, where: { readonly cwd: string; readonly jobsDir: string; readonly env: Record<string, string> }): RunningJob {
  mkdirSync(where.jobsDir, { recursive: true });
  const id = randomUUID();
  const out = join(where.jobsDir, `${id}.out`);
  const exit = join(where.jobsDir, `${id}.exit`);
  const fd = openSync(out, "a");
  try {
    // The inner shell is bash, as the tool's name and Durable's own bash promise; `/bin/sh` would reject `[[`, arrays and
    // `source` that the model writes for bash.
    const child = spawn("/bin/sh", ["-c", '"$0" -c "$1"; printf %s "$?" > "$2"', BASH, command, exit], {
      cwd: where.cwd,
      env: where.env,
      detached: true,
      stdio: ["ignore", fd, fd],
    });
    const pid = child.pid;
    if (pid === undefined) throw new Error(`the shell for ${JSON.stringify(command)} could not start`);
    child.unref();
    return { pid, startedAt: processStartedAt(pid), out, exit };
  } finally {
    closeSync(fd);
  }
}

/** `ps -o lstart=` right after the spawn: the one fact that tells this process from a later one with the same pid. */
function processStartedAt(pid: number): string {
  try {
    return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // the group ended on its own; that is the state the caller wanted
  }
}

async function readExit(path: string): Promise<number | undefined> {
  const handle = await open(path, "r").catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const text = (await handle.readFile("utf8")).trim();
    const parsed = Number.parseInt(text, 10);
    return Number.isInteger(parsed) ? parsed : undefined;
  } finally {
    await handle.close();
  }
}

async function remove(job: RunningJob): Promise<void> {
  await rm(job.out, { force: true });
  await rm(job.exit, { force: true });
}

// Durable's bash takes its working directory from the conversation's agent, which is what `prepare` would be handed.
async function cwdOf(api: ToolExecutionApi, context: Context): Promise<string> {
  return (await api.agent(context)).cwd ?? process.cwd();
}
