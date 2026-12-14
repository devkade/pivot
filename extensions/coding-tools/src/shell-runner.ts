// The shell runner every Pivot role uses, Main and Executors alike, with auto-background and a deadline. A
// command starts in its own process group with its output and its exit code in files, so the call can let go of it at
// any moment and the process keeps running; the core then owns it as a background shell job of the calling role (Main,
// or the Executor's Ticket) and hands its end back as a message.
//
// The call lets go after `backgroundSeconds`, or when a message lands in the conversation's inbox (a person's message, a
// Report, another job's end), so nothing waits behind a long command. A person's message lets go at once; a Report or a
// job's end waits out a short grace first, so a command that was about to end finishes in the call and the turn stays
// whole (#696). The command keeps the deadline it started with wherever it runs: the collector below stops its group
// then, in the foreground or as a job.
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as delay } from "node:timers/promises";
import type { Context } from "@earendil-works/chord/context";
import { defineTool, InboxDoc, type InboxState, type ToolExecutionApi, type ToolExecutionResult, type ToolRegistration } from "@earendil-works/pi-durable";
import { num, obj, opt, str } from "@earendil-works/pi-schema";
import { agentRole } from "@pivot/extension-api";
import { inSlot, isHeavy } from "./machine-slot.ts";

/** The tool-only core tool that records a job and gives it an owner and an end. */
const SHELL_JOB_OPEN = "shell_job_open";

const BASH = existsSync("/bin/bash") ? "/bin/bash" : "bash";

/** How often the runner reads new output and looks for the exit file. */
const POLL_MS = 100;

/** A call's deadline when it sets none, and the largest one it may set (300 by default, 3600 at most). 0 is no deadline. */
export const DEFAULT_TIMEOUT_SECONDS = 300;
export const MAX_TIMEOUT_SECONDS = 3600;

// The collector keeps the first and the last bytes of the output within OUTPUT_BYTES in all, so a runaway command cannot
// fill the disk (#87) and a long test run still ends with its summary.
const OUTPUT_BYTES = 50 * 1024;
const OUTPUT_LIMIT_NOTICE = `\n[output truncated at ${OUTPUT_BYTES / 1024} KiB]\n`;

// The detached collector owns the job, its output cap and its deadline even after Pivot exits. It keeps reading until EOF
// so descendants can write without SIGPIPE, but stops saving at the foreground exit. At the deadline it stops the whole
// group (SIGTERM, which it ignores itself, then SIGKILL) and its exit code is 124, the one `timeout(1)` uses.
const COLLECT_OUTPUT = `
  const { spawn } = require('node:child_process');
  const { writeFileSync, writeSync } = require('node:fs');
  const [bash, command, exit, notice, cap, seconds] = process.argv.slice(1);
  // How long the group gets to end after the deadline's SIGTERM before the collector forces it.
  const FORCE_MS = 2000;
  const limit = Number(cap);
  // The file streams its first half as the command runs, so a call that is waiting sees progress; the rest is held in
  // memory and appended when the command ends. The file is only ever appended to and never grows past the cap, which a
  // reader following it with an offset relies on.
  const streamed = Math.floor((limit - Buffer.byteLength(notice)) / 2);
  let written = 0;
  let tail = Buffer.alloc(0);
  let dropped = false;
  let done = false;
  let timedOut = false;
  const child = spawn(bash, ['-c', 'exec "$0" -c "$1" 2>&1', bash, command], { stdio: ['ignore', 'pipe', 'inherit'] });
  child.stdout.on('data', (chunk) => {
    if (done) return;
    const head = Math.max(0, Math.min(streamed - written, chunk.length));
    if (head > 0) written += writeSync(1, chunk.subarray(0, head));
    if (head === chunk.length) return;
    // The tail keeps its end: what the whole cap still has room for, less what the notice needs if this turns out to be
    // the truncated case.
    tail = Buffer.concat([tail, chunk.subarray(head)]);
    const room = limit - written;
    if (tail.length > room) {
      dropped = true;
      tail = tail.subarray(tail.length - room);
    }
  });
  if (Number(seconds) > 0) setTimeout(() => {
    timedOut = true;
    process.on('SIGTERM', () => {});
    try { process.kill(-process.pid, 'SIGTERM'); } catch {}
    // Kept referenced, unlike the deadline itself: once the command has died this timer is the only thing that still
    // owns the group, so nothing else may let the collector exit before the kill is sent (#336).
    setTimeout(() => {
      // The forced kill reaches this collector too, which leads the group it kills. The record goes on disk first, so a
      // command that outlives the SIGTERM ends with its timeout result (124) instead of a job found gone with no code.
      finish();
      try { process.kill(-process.pid, 'SIGKILL'); } catch {}
    }, FORCE_MS);
  }, Number(seconds) * 1000).unref();
  let code;
  let signal;
  let exited = false;
  let ended = false;
  const finish = () => {
    if (done) return;
    done = true;
    const killed = timedOut ? '\\n[killed at ' + seconds + ' s, the timeout of the call]\\n' : '';
    // Every length below is bytes, and the room the killed notice takes is reserved once, here, so the fit check and the
    // truncation branch both measure against what is really left.
    const room = limit - written - Buffer.byteLength(killed);
    if (!dropped && tail.length <= room) {
      if (tail.length > 0) writeSync(1, tail);
    } else {
      // Over the cap: the file keeps what it already streamed, then the notice, then the end of the output, up to the cap.
      const keepTail = Math.max(0, room - Buffer.byteLength(notice));
      writeSync(1, notice);
      if (keepTail > 0) writeSync(1, tail.subarray(tail.length - keepTail));
    }
    if (killed !== '') writeSync(1, killed);
    writeFileSync(exit, timedOut ? '124' : String(code ?? 128 + require('node:os').constants.signals[signal]));
  };
  child.on('error', () => writeFileSync(exit, '127'));
  // The exit code goes in once the command has exited and its output pipe has ended, so nothing it wrote is lost. A
  // descendant that keeps the pipe open does not hold the code back: a moment after the exit, the code is written anyway.
  child.stdout.on('end', () => {
    ended = true;
    if (exited) finish();
  });
  child.on('exit', (exitCode, exitSignal) => {
    code = exitCode;
    signal = exitSignal;
    exited = true;
    if (ended) finish();
    else setTimeout(() => finish(), 500).unref();
  });
`;

/** Queued input that frees the call: a steer, or a follow-up (a person's message, a Report, another job's end). */
const FREEING_MODES = new Set(["followUp", "steer"]);

/**
 * The entries that wait out the grace below instead of freeing the call at once: a Report, and a job's end. Both arrive
 * as a follow-up with no person in this conversation waiting on Main's answer, so a command near its end finishes in the
 * call and the next turn opens with everything it needs (#696). A person's own message is never one of these: it frees
 * the call at once, as before.
 */
const GRACE_KINDS = new Set(["pivot.report", "pivot.job"]);

/**
 * How long such an entry waits for the command to end before the call lets go. Measured on the 62 commands on pivot-dev
 * that a message detached (#696): what was still to run when the call let go has a median of 1.2 s and a 75th percentile
 * of 2.1 s. Two seconds ends 44 of them (71 %) inside the call; the next second ends 8 more and makes every Report a
 * long command holds wait that much longer.
 */
export const ARRIVAL_GRACE_MS = 2000;

interface ShellRunnerOptions {
  /** Seconds a command may hold its call; one still running then keeps running as a background job. */
  readonly backgroundSeconds: number;
  /** Where the output and exit files live: one directory per deployment, since prod and dev share `$TMPDIR`. */
  readonly jobsDir: string;
  /** The whole environment of the command, as `shellEnv` filters it; nothing of Pivot's own is inherited. */
  readonly env: Record<string, string>;
}

type ShellArgs = { readonly command: string; readonly timeout?: number };

const parameters = obj(
  {
    command: str({ description: "Bash command to execute" }),
    timeout: opt(
      num({
        minimum: 0,
        maximum: MAX_TIMEOUT_SECONDS,
        description: `Seconds after which the command is killed, counted from its start wherever it runs. Default ${DEFAULT_TIMEOUT_SECONDS}, at most ${MAX_TIMEOUT_SECONDS}; 0 for none.`,
      }),
    ),
  },
  { open: true },
);

function bashText(text: string, code: number): string {
  if (text.trim() !== "") return text;
  return code === 0 ? "(no output)" : `(no output, exit ${code})`;
}

/** Durable's plain bash normally leaves the model text implicit in the streamed output. */
export function plainBash(plain: ToolRegistration): ToolRegistration {
  return {
    ...plain,
    async execute(args, api, context) {
      const result = await plain.execute(args, api, context);
      if (result.kind !== undefined || result.output !== undefined) return result;
      const data = result.structuredOutput;
      if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.output !== "string" || typeof data.exitCode !== "number") return result;
      const text = bashText(data.output, data.exitCode);
      return text === data.output ? result : { ...result, output: [{ type: "text", text }] };
    },
  };
}

/**
 * The `bash` tool of every Pivot role. `plain` is Durable's own bash, which still serves a conversation outside Pivot
 * (no core to own a job there).
 */
export function shellRunner(plain: ToolRegistration, options: ShellRunnerOptions): ToolRegistration {
  const description =
    `Execute a bash command in the current working directory. Returns combined stdout and stderr, the first and last part of it within ${OUTPUT_BYTES / 1024} KiB. ` +
    `A command still running after ${options.backgroundSeconds} s moves to the background as a job and keeps its timeout; its result arrives later as a message. ` +
    `A message arriving while it runs moves it to the background at once, except a Report or a job's end, which wait up to ${ARRIVAL_GRACE_MS / 1000} s for the command to end first. Never poll or sleep to wait for it.`;
  return defineTool({
    name: plain.name,
    description,
    parameters,
    structuredOutputSchema: plain.structuredOutputSchema,
    outputLimits: { retain: "tail" },
    async execute(args: ShellArgs, api, context) {
      if (agentRole(await api.agent(context)) === undefined) {
        const { timeout, ...rest } = args;
        return plain.execute(timeout === undefined || timeout === 0 ? rest : args, api, context);
      }
      return run(args, api, context, options);
    },
  }) as ToolRegistration;
}

type Stop = { readonly kind: "exit"; readonly code: number } | { readonly kind: "arrival" } | { readonly kind: "threshold" } | { readonly kind: "abort" };

async function run(args: ShellArgs, api: ToolExecutionApi, context: Context, options: ShellRunnerOptions): Promise<ToolExecutionResult> {
  const seconds = args.timeout ?? DEFAULT_TIMEOUT_SECONDS;
  // A test suite or a check waits for the machine's one slot, whichever role or Ticket runs it (machine-slot.ts); every
  // other command runs at once. The slot is entered inside the job's own shell, so a command that moves to the
  // background keeps its place in the queue and its deadline counts from its start, as the description says.
  const command = isHeavy(args.command) ? inSlot(args.command) : args.command;
  const job = start(command, { cwd: await cwdOf(api, context), jobsDir: options.jobsDir, env: options.env, seconds });
  // Until the process has ended or the core has recorded it, nothing but this call knows of it: whatever else ends the
  // call (an abort, a throw from the inbox watch or the handoff, a refused handoff) ends the process too.
  let released = false;
  try {
    const followed = await follow(job, { command: args.command, seconds }, api, context, options.backgroundSeconds);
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
  how: { readonly command: string; readonly seconds: number },
  api: ToolExecutionApi,
  context: Context,
  backgroundSeconds: number,
): Promise<{ readonly released: boolean; readonly result: ToolExecutionResult }> {
  const startedAtMs = api.now();

  // When a Report or a job's end was first seen in the inbox: the call holds the command until the grace below ends.
  let arrivedAtMs: number | undefined;
  // A freeing input that takes no grace, a person's own message first of all: the call lets go at once.
  let urgent = false;
  const inbox = await api.watchDoc(InboxDoc, api.conversationId, context);
  const inspect = (value: Readonly<InboxState> | undefined): void => {
    for (const item of value?.items ?? []) {
      if (item.mode === "write" || !FREEING_MODES.has(item.mode)) continue;
      // A plain person's message has no entry (`pi.user`), and no other kind is a Report or a job's end: those let go
      // at once, as every arrival did before #696.
      if (!GRACE_KINDS.has(item.entry?.kind ?? "")) urgent = true;
      else arrivedAtMs ??= api.now();
    }
  };
  inbox?.start(async (call) => {
    if (call.kind === "value") inspect(call.value);
  });
  inspect(inbox?.value);

  const output = streamOutput(job.out, api);
  const aborted = (): boolean => context.abortSignal?.aborted === true;
  const arrivedDue = (): boolean => urgent || (arrivedAtMs !== undefined && api.now() - arrivedAtMs >= ARRIVAL_GRACE_MS);
  const stop = await poll(job, output.read, aborted, arrivedDue, () => api.now() - startedAtMs >= backgroundSeconds * 1000).finally(() => inbox?.stop());

  // The person asked to stop: the process ends with the call, nothing is left running.
  if (stop.kind === "abort") throw new Error("the command was aborted");

  // The collector writes the notice and the end of the output before the exit code, so a read taken after the code is
  // seen has everything the command wrote. The poll read the output before the code, which under load can miss the tail.
  if (stop.kind === "exit") await output.read();

  let code = stop.kind === "exit" ? stop.code : undefined;
  if (code === undefined) {
    // An input is waiting whether the grace ran out or the threshold came first, so the result names the message and
    // tells the model to answer it.
    const handoff = await handOver(job, { ...how, startedAtMs, backgroundSeconds, arrival: urgent || arrivedAtMs !== undefined }, api, context);
    if (handoff.taken) return { released: true, result: handoff.result };
    // The core refuses a pid that is gone, so the likeliest refusal is a command that ended after the last poll: its
    // result is right there, and one more read of the output brings it in.
    code = await readExit(job.exit);
    if (code === undefined) return { released: false, result: handoff.result };
    await output.read();
  }
  output.end();
  await remove(job);
  const retained = api.retainedOutput();
  const result: ToolExecutionResult = {
    output: [{ type: "text", text: bashText(retained.text, code) }],
    structuredOutput: { output: retained.text, truncated: output.truncated() || retained.truncated, exitCode: code },
    ...(code === 0 ? {} : { isError: true as const }),
  };
  return { released: true, result };
}

async function poll(job: RunningJob, read: () => Promise<void>, aborted: () => boolean, arrivalDue: () => boolean, thresholdReached: () => boolean): Promise<Stop> {
  for (;;) {
    await delay(POLL_MS);
    if (aborted()) return { kind: "abort" };
    // Before the exit is read: the collector writes the code after the command's output, and everything it wrote before
    // that is this call's to keep.
    await read();
    const code = await readExit(job.exit);
    if (code !== undefined) return { kind: "exit", code };
    if (arrivalDue()) return { kind: "arrival" };
    if (thresholdReached()) return { kind: "threshold" };
  }
}

function streamOutput(path: string, api: ToolExecutionApi) {
  let offset = 0;
  let truncated = false;
  const decoder = new StringDecoder("utf8");
  return {
    async read(): Promise<void> {
      const handle = await open(path, "r").catch(() => undefined);
      if (handle === undefined) return;
      try {
        const { size } = await handle.stat();
        if (size <= offset) return;
        const buffer = Buffer.alloc(size - offset);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
        offset += bytesRead;
        const text = decoder.write(buffer.subarray(0, bytesRead));
        if (text.includes("output truncated at")) truncated = true;
        if (text !== "") api.output(text);
      } finally {
        await handle.close();
      }
    },
    end(): void {
      const text = decoder.end();
      if (text !== "") api.output(text);
    },
    truncated: () => truncated,
  };
}

/**
 * Gives a command that is still running to the core as a background job. Not `taken`: no job records it, and `result`
 * says so instead of promising a result that would never arrive.
 */
async function handOver(
  job: RunningJob,
  how: { readonly command: string; readonly seconds: number; readonly startedAtMs: number; readonly backgroundSeconds: number; readonly arrival: boolean },
  api: ToolExecutionApi,
  context: Context,
): Promise<{ readonly taken: boolean; readonly result: ToolExecutionResult }> {
  const opened = await api.executeTool(SHELL_JOB_OPEN, { command: how.command, pid: job.pid, startedAt: job.startedAt, out: job.out, exit: job.exit, startedAtMs: how.startedAtMs }, context);
  const result = opened.isError ? undefined : (opened.structuredOutput as { readonly jobId?: unknown } | undefined);
  const retained = api.retainedOutput();
  if (typeof result?.jobId !== "string" || result.jobId === "") {
    // A refusal's text (the core's own, or the Harness's for a call that threw or was aborted) is in its error diagnostics.
    const errors = opened.diagnostics.filter((diagnostic) => diagnostic.severity === "error").map((diagnostic) => diagnostic.message);
    const why = errors.length > 0 ? errors.join("; ") : "shell_job_open returned no job id";
    const text = `${retained.text}\nThe command could not be handed over as a background job, so it was stopped: ${why}`;
    return { taken: false, result: { output: [{ type: "text", text }], structuredOutput: { output: retained.text, truncated: retained.truncated, exitCode: -1 }, isError: true } };
  }
  const jobId = result.jobId;
  const why = how.arrival ? "A message arrived, so job" : `Still running after ${how.backgroundSeconds} s, job`;
  const deadline = how.seconds > 0 ? `is killed at ${how.seconds} s total` : "has no timeout";
  // In release verification, Main kept probing after a detach while a person's message waited: the result says plainly
  // that there is nothing to check, and a waiting message comes first.
  const next = how.arrival ? "End your turn now and answer the message." : "Go on with other work, or end your turn.";
  const text = `${why} ${jobId} moved to the background; it ${deadline}. Its result arrives as a message that starts your next turn: never poll or sleep for it. ${next}`;
  return {
    taken: true,
    result: { output: [{ type: "text", text: `${retained.text}\nCaptured output: ${job.out}\n${text}` }], structuredOutput: { output: retained.text, truncated: retained.truncated, exitCode: -1, capturedOutputPath: job.out } },
  };
}

type RunningJob = { readonly pid: number; readonly startedAt: string; readonly out: string; readonly exit: string };

/**
 * Starts the command in its own process group, writing to files. The command is a positional argument of the wrapper
 * script, never part of it, so no quoting of it can change what the wrapper does.
 */
function start(command: string, where: { readonly cwd: string; readonly jobsDir: string; readonly env: Record<string, string>; readonly seconds: number }): RunningJob {
  mkdirSync(where.jobsDir, { recursive: true });
  const id = randomUUID();
  const out = join(where.jobsDir, `${id}.out`);
  const exit = join(where.jobsDir, `${id}.exit`);
  const fd = openSync(out, "a");
  try {
    const child = spawn(process.execPath, ["-e", COLLECT_OUTPUT, "--", BASH, command, exit, OUTPUT_LIMIT_NOTICE, String(OUTPUT_BYTES), String(where.seconds)], {
      cwd: where.cwd,
      env: where.env,
      detached: true,
      stdio: ["ignore", fd, "ignore"],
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
