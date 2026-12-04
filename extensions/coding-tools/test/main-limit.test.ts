// Main's shell runner (`.scratch/main-never-blocks/issues/02`): a command Main runs holds Main for at most
// `mainCommandSeconds`, and one that outlives its call keeps running as a background job instead of being killed. The
// job's owner and its end are the core's (`packages/core/test/jobs-*.test.ts`); what is checked here is the runner.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { watch } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { obj, int, opt, str } from "@earendil-works/pi-schema";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { CORE_EXTENSION_NAMES } from "@pivot/extension-api";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { jobsDirOf, MAIN_COMMAND_SECONDS, pivotExtension } from "../src/index.ts";
import { mainShell } from "../src/main-shell.ts";
import { RUN_COMMAND_ENV, RUN_COMMAND_SCRIPT, throughRunner } from "../src/run-command.ts";

const ctx = BACKGROUND_CONTEXT;
// One directory per test run: the runner writes its jobs under $TMPDIR/pivot-<instance>, so a shared name makes two
// concurrent runs of this file delete each other's files and fail the "leaves no files" check below.
const INSTANCE = `main-limit-test-${process.pid}`;
after(() => rm(`${tmpdir()}/pivot-${INSTANCE}`, { recursive: true, force: true }));

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Live processes as `ps` lists them, zombies left out: a killed group leader stays a zombie until Node reaps it, and
// `kill(pid, 0)` still finds a zombie.
function liveProcesses(): { readonly pid: number; readonly pgid: number; readonly command: string }[] {
  return execFileSync("ps", ["-A", "-ww", "-o", "pid=,pgid=,stat=,command="], { encoding: "utf8" })
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      return match === null || match[3]!.startsWith("Z") ? [] : [{ pid: Number(match[1]), pgid: Number(match[2]), command: match[4]! }];
    });
}
const groupRunning = (pgid: number): boolean => liveProcesses().some((process) => process.pgid === pgid);

// Resolves once the runner's wrapper has written an exit code to `path`. Subscribed before the caller lets the command
// end, so the write cannot be missed.
function exitWritten(path: string): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const check = (): void => {
    readFile(path, "utf8").then(
      (text) => {
        if (/^\d+$/.test(text.trim())) resolve();
      },
      () => {},
    );
  };
  const watcher = watch(dirname(path), check);
  const timer = setTimeout(() => reject(new Error(`no exit code in ${path} within 5 s`)), 5000);
  check();
  return promise.finally(() => {
    watcher.close();
    clearTimeout(timer);
  });
}

function bashExtension(settings: { readonly mainCommandSeconds?: number }, agentHome: string) {
  return pivotExtension.create({ tool: "bash", ...settings }, createFakeHostServices({ agentHome, instance: INSTANCE })).agent!.durable;
}

type OpenArgs = { readonly command: string; readonly pid: number; readonly startedAt: string; readonly out: string; readonly exit: string };

// Stands in for the core's own tool-only `shell_job_open`, so this file can check the runner without a running Pivot.
// `refuse` makes it answer as the core does for a pid it will not record, after running that step first.
const opened: OpenArgs[] = [];
function fakeCore(ticket?: string, refuse?: (args: OpenArgs) => Promise<void>) {
  const shellJobOpen = defineTool({
    name: "shell_job_open",
    description: "test stand-in",
    parameters: obj({ command: str(), pid: int(), startedAt: str(), out: str(), exit: str(), startedAtMs: int(), limitSeconds: int() }),
    callers: ["tools"],
    structuredOutputSchema: obj({ jobId: str(), ticket: opt(str()) }),
    async execute(args) {
      opened.push({ command: args.command, pid: args.pid, startedAt: args.startedAt, out: args.out, exit: args.exit });
      if (refuse !== undefined) {
        await refuse(args);
        return { output: [{ type: "text", text: `Refused: pid ${args.pid} is not a running process group the shell runner started.` }], isError: true };
      }
      const jobId = `j${opened.length}`;
      return { output: [{ type: "text", text: jobId }], structuredOutput: { jobId, ...(ticket === undefined ? {} : { ticket }) } };
    },
  });
  return defineExtension({ name: CORE_EXTENSION_NAMES.main, tools: [shellJobOpen] });
}

// Runs one bash call in a conversation that selects the core's extension of `role` (none: outside Pivot) and returns
// the tool result's text, its error flag and how long the run took. `queueAfterMs` sends a follow-up mid-command;
// `refuse` makes the stand-in core refuse the handoff.
async function runBash(options: {
  readonly role: "main" | "executor" | undefined;
  readonly args: { readonly command: string; readonly timeout?: number };
  readonly mainCommandSeconds?: number;
  readonly queueAfterMs?: number;
  readonly ticket?: string;
  readonly refuse?: (args: OpenArgs) => Promise<void>;
}) {
  const work = await mkdtemp(join(tmpdir(), "pivot-main-limit-"));
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  let result: { text: string; isError: boolean } | undefined;
  const read = (context: { messages: readonly { role: string; content: { type: string; text?: string }[]; isError?: boolean }[] }) => {
    for (const message of context.messages) {
      if (message.role !== "toolResult") continue;
      result = { text: message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"), isError: message.isError === true };
    }
  };
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("bash", options.args)], { stopReason: "toolUse" }),
    (context) => {
      read(context as never);
      return fauxAssistantMessage([fauxText("done")]);
    },
    (context) => {
      read(context as never);
      return fauxAssistantMessage([fauxText("answered the follow-up")]);
    },
  ]);
  const bash = bashExtension(options.mainCommandSeconds === undefined ? {} : { mainCommandSeconds: options.mainCommandSeconds }, work);
  const core = options.role === "main" ? [fakeCore(options.ticket, options.refuse)] : options.role === "executor" ? [defineExtension({ name: CORE_EXTENSION_NAMES.executor })] : [];
  const registry = createRegistry();
  for (const extension of [...core, bash]) registry.install(extension);
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? work }) }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [...core, bash], cwd: work } });
    harness.resume();
    const started = Date.now();
    const first = await root.submit({ type: "input", content: "run it" }, ctx);
    if (options.queueAfterMs !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, options.queueAfterMs));
      await root.submit({ type: "input", content: "the next message", whenBusy: "followUp" }, ctx);
    }
    await first.wait(ctx);
    assert.ok(result, "the model saw a tool result");
    return { ...result, ms: Date.now() - started };
  } finally {
    await harness.close(ctx);
  }
}

test("the default limit is 30 seconds and names itself in the schema", () => {
  assert.equal(MAIN_COMMAND_SECONDS, 30);
  const schema = pivotExtension.settingsSchema as { properties: Record<string, { description?: string }> };
  assert.match(schema.properties.mainCommandSeconds?.description ?? "", /Default 30\./);
  const apis = pivotExtension.create({ tool: "bash" }, createFakeHostServices({ agentHome: "/agent" }));
  assert.equal(apis.agent?.scope, "both", "one entry still serves both roles");
});

test("in Main, a command within the limit returns its output and leaves no files", async () => {
  const before = await readdir(jobsDirOf(INSTANCE)).catch(() => []);
  const { text, isError } = await runBash({ role: "main", args: { command: "echo fine" }, mainCommandSeconds: 5 });
  assert.equal(isError, false);
  assert.match(text, /fine/);
  const after = await readdir(jobsDirOf(INSTANCE)).catch(() => []);
  assert.deepEqual(after, before, "the output and exit files of a finished command are deleted");
});

test("in Main, the command runs in bash, as the tool's name says", async () => {
  const { text, isError } = await runBash({ role: "main", args: { command: "shopt -oq posix; echo posix-mode=$?" }, mainCommandSeconds: 5 });
  assert.equal(isError, false, text);
  assert.match(text, /posix-mode=1/, "bash itself, not bash running as /bin/sh in POSIX mode");
});

test("in Main, a nonzero exit is still an error result", async () => {
  const { text, isError } = await runBash({ role: "main", args: { command: "echo nope; exit 3" }, mainCommandSeconds: 5 });
  assert.equal(isError, true);
  assert.match(text, /nope/);
});

test("in Main, a command past the limit keeps running as a job and the result names it", async () => {
  opened.length = 0;
  const { text, isError, ms } = await runBash({ role: "main", args: { command: "echo started; sleep 10" }, mainCommandSeconds: 1, ticket: "find-ultimate-abc123" });
  assert.ok(ms < 6000, `the call let go after ${ms} ms, not 10 s`);
  assert.equal(isError, false, "a detached command is not a failure");
  assert.match(text, /started/, "the output so far is kept");
  assert.match(text, /moved to ticket find-ultimate-abc123, which reports the result in its own thread/);
  assert.doesNotMatch(text, /start notice/, "nothing announces it on Main's behalf: its thread is silent until the result");
  assert.equal(opened.length, 1);
  const job = opened[0]!;
  assert.match(job.command, /sleep 10/);
  assert.notEqual(job.startedAt, "", "the process start time is recorded, which rules out a reused pid");
  assert.ok(alive(job.pid), "the process is still running after the call returned");
  process.kill(-job.pid, "SIGKILL");
});

test("in Main, a message queued during the command frees the call at once", async () => {
  opened.length = 0;
  const { text, ms } = await runBash({ role: "main", args: { command: "sleep 20" }, mainCommandSeconds: 60, queueAfterMs: 300 });
  assert.ok(ms < 6000, `the call let go after ${ms} ms, not 20 s`);
  assert.match(text, /keeps running in the background/);
  assert.match(text, /end your turn now, and answer the next message/, "the result tells Main to stop and take the next message");
  assert.equal(opened.length, 1);
  assert.ok(alive(opened[0]!.pid), "the process keeps running");
  process.kill(-opened[0]!.pid, "SIGKILL");
});

test("in Main, a refused handoff stops the command and says so instead of promising a result", async () => {
  opened.length = 0;
  const before = await readdir(jobsDirOf(INSTANCE)).catch(() => []);
  const { text, isError } = await runBash({ role: "main", args: { command: "echo started; sleep 10" }, mainCommandSeconds: 1, refuse: async () => {} });
  assert.equal(isError, true, text);
  assert.match(text, /started/, "the output so far is kept");
  assert.match(text, /could not be handed over as a background job, so it was stopped: Refused: pid \d+/);
  assert.doesNotMatch(text, /keeps running|arrives as a message/);
  assert.equal(opened.length, 1);
  assert.equal(groupRunning(opened[0]!.pid), false, "no process is left running that no job record names");
  assert.deepEqual(await readdir(jobsDirOf(INSTANCE)).catch(() => []), before, "its output and exit files are deleted");
});

test("in Main, a command that ends just before its handoff returns its own result", async () => {
  opened.length = 0;
  const before = await readdir(jobsDirOf(INSTANCE)).catch(() => []);
  const gate = join(await mkdtemp(join(tmpdir(), "pivot-main-race-")), "go");
  // The window between the runner's last poll and the core's check, held open: the command ends only once the handoff
  // has started, and the core answers only after the exit code is written, refusing a pid that is gone as it does.
  const endFirst = async (job: OpenArgs): Promise<void> => {
    const written = exitWritten(job.exit);
    await writeFile(gate, "");
    await written;
  };
  const command = `echo started; until [ -e ${gate} ]; do sleep 0.05; done; echo finished`;
  const { text, isError } = await runBash({ role: "main", args: { command }, mainCommandSeconds: 1, refuse: endFirst });
  assert.equal(isError, false, text);
  assert.match(text, /started\nfinished/, "the output written after the last poll is there too");
  assert.doesNotMatch(text, /keeps running|could not be handed over/);
  assert.equal(opened.length, 1);
  assert.deepEqual(await readdir(jobsDirOf(INSTANCE)).catch(() => []), before, "its output and exit files are deleted");
});

test("in Main, a throw before the handoff ends the command with the call", async () => {
  const jobsDir = await mkdtemp(join(tmpdir(), "pivot-main-throw-"));
  const { createBashTool } = await import("@earendil-works/pi-durable/tools");
  const tool = mainShell(createBashTool(), { limitSeconds: 5, jobsDir, env: { PATH: process.env.PATH ?? "" } });
  const marker = `sleep 30 # ${randomUUID()}`;
  let group: number | undefined;
  // Durable's inbox watch throws this way for a call whose invocation has ended, as an abort through /api/abort does.
  const api = {
    agent: async () => ({ extensions: [{ name: CORE_EXTENSION_NAMES.main }], cwd: jobsDir }),
    now: () => Date.now(),
    conversationId: "c1",
    watchDoc: async () => {
      group = liveProcesses().find((process) => process.command.includes(marker))?.pgid;
      throw new Error("the call invocation has ended");
    },
  };
  await assert.rejects(tool.execute({ command: marker }, api as never, ctx), /invocation has ended/);
  assert.ok(group !== undefined, "the command was running when the call ended");
  assert.equal(groupRunning(group), false, "no process is left running that no job record names");
  assert.deepEqual(await readdir(jobsDir), [], "its output and exit files are deleted");
});

test("in Main, an explicit timeout above the limit is refused without running", async () => {
  const { text, isError } = await runBash({ role: "main", args: { command: "echo ran", timeout: 60 }, mainCommandSeconds: 1 });
  assert.equal(isError, true);
  assert.match(text, /^Refused: a command Main runs moves to a ticket of its own after 1 s/);
  assert.doesNotMatch(text, /ran/);
});

test("in Main, a timeout within the limit stops the command", async () => {
  const { text, isError, ms } = await runBash({ role: "main", args: { command: "echo going; sleep 20", timeout: 1 }, mainCommandSeconds: 5 });
  assert.equal(isError, true);
  assert.ok(ms < 6000, `stopped after ${ms} ms`);
  assert.match(text, /going/);
  assert.match(text, /Stopped after 1 s/);
});

test("an Executor's command is not limited", async () => {
  const { text, isError, ms } = await runBash({ role: "executor", args: { command: "sleep 1.5; echo executor-done" }, mainCommandSeconds: 1 });
  assert.equal(isError, false);
  assert.match(text, /executor-done/);
  assert.ok(ms >= 1500);
});

// A command that left a process behind (`cmd &`, a test runner's stray child) used to end with that process still
// running, reparented to init, where nothing would ever stop it.
test("an Executor's command stops what it left running when it ends", async () => {
  const work = await mkdtemp(join(tmpdir(), "pivot-leftover-"));
  const pidFile = join(work, "pid");
  const { text, isError } = await runBash({ role: "executor", args: { command: `sleep 30 >/dev/null 2>&1 & echo $! > ${pidFile}; echo left-one` } });
  assert.equal(isError, false, text);
  assert.match(text, /left-one/);
  const pid = Number(await readFile(pidFile, "utf8"));
  assert.equal(liveProcesses().some((process) => process.pid === pid), false, `pid ${pid} still runs after the call ended`);
});

// A Pivot process killed outright (a restart, a crash) cannot stop its commands, so each command watches for that itself.
test("a command whose Pivot process dies stops with it", async (t) => {
  const work = await mkdtemp(join(tmpdir(), "pivot-parent-dies-"));
  const pidFile = join(work, "pid");
  const command = `sleep 30 >/dev/null 2>&1 & echo $! > ${pidFile}; wait`;
  // Stands in for the Pivot process: it starts the runner the way Durable's bash does, in a process group of its own.
  const pivot = spawn(
    process.execPath,
    ["-e", `require("node:child_process").spawn("/bin/bash", ["-c", ${JSON.stringify(RUN_COMMAND_SCRIPT)}], { detached: true, stdio: "ignore", env: { ...process.env, ${RUN_COMMAND_ENV}: ${JSON.stringify(command)} } }); setInterval(() => {}, 1000);`],
    { stdio: "ignore" },
  );
  t.after(() => pivot.kill("SIGKILL"));
  await t.waitFor(async () => assert.match(await readFile(pidFile, "utf8"), /^\d+\n$/), { timeout: 5000 });
  const pid = Number(await readFile(pidFile, "utf8"));
  pivot.kill("SIGKILL");
  await t.waitFor(() => assert.equal(liveProcesses().some((process) => process.pid === pid), false, `pid ${pid} outlived its Pivot process`), { timeout: 5000, interval: 100 });
});

// A stopped Ticket aborts its Executor's call; Durable then kills the shell's group, which no longer holds the command.
test("an aborted command stops with its call", async (t) => {
  const work = await mkdtemp(join(tmpdir(), "pivot-aborted-"));
  const pidFile = join(work, "pid");
  const run = throughRunner(`sleep 30 >/dev/null 2>&1 & echo $! > ${pidFile}; wait`);
  const abort = new AbortController();
  const ended = new NodeExecutionEnv({ cwd: work }).exec(run.command, { env: run.env }, { ...ctx, abortSignal: abort.signal });
  await t.waitFor(async () => assert.match(await readFile(pidFile, "utf8"), /^\d+\n$/), { timeout: 5000 });
  const pid = Number(await readFile(pidFile, "utf8"));
  abort.abort();
  await ended;
  await t.waitFor(() => assert.equal(liveProcesses().some((process) => process.pid === pid), false, `pid ${pid} outlived the aborted call`), { timeout: 5000, interval: 100 });
});

test("an Executor's command keeps its own exit code", async () => {
  const { text, isError } = await runBash({ role: "executor", args: { command: "echo nope; exit 3" } });
  assert.equal(isError, true);
  assert.match(text, /nope/);
  assert.match(text, /exited with code 3/);
});

test("a conversation outside Pivot is not limited", async () => {
  const { text, isError } = await runBash({ role: undefined, args: { command: "sleep 1.5; echo outside-done" }, mainCommandSeconds: 1 });
  assert.equal(isError, false);
  assert.match(text, /outside-done/);
});

test("mainCommandSeconds 0 leaves the tool exactly as before", async () => {
  const off = bashExtension({ mainCommandSeconds: 0 }, "/agent");
  const tool = off.tools![0]!;
  const { createBashTool } = await import("@earendil-works/pi-durable/tools");
  const plain = createBashTool();
  assert.equal(tool.name, plain.name);
  assert.equal(tool.description, plain.description);
  assert.deepEqual(tool.parameters, plain.parameters);
  const { text, isError } = await runBash({ role: "main", args: { command: "sleep 1.5; echo disabled-done" }, mainCommandSeconds: 0 });
  assert.equal(isError, false, "Main is not limited when the setting is 0");
  assert.match(text, /disabled-done/);
});
