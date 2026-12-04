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
import { MACHINE_SLOT } from "../src/machine-slot.ts";
import { mainShell } from "../src/main-shell.ts";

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
function liveProcesses(): { readonly pgid: number; readonly command: string }[] {
  return execFileSync("ps", ["-A", "-ww", "-o", "pgid=,stat=,command="], { encoding: "utf8" })
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      return match === null || match[2]!.startsWith("Z") ? [] : [{ pgid: Number(match[1]), command: match[3]! }];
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

function bashExtension(settings: { readonly mainCommandSeconds?: number; readonly commandSeconds?: number; readonly extraEnv?: string[] }, agentHome: string) {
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
  readonly extraEnv?: string[];
  readonly commandSeconds?: number;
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
  const bash = bashExtension(
    {
      ...(options.mainCommandSeconds === undefined ? {} : { mainCommandSeconds: options.mainCommandSeconds }),
      ...(options.commandSeconds === undefined ? {} : { commandSeconds: options.commandSeconds }),
      ...(options.extraEnv === undefined ? {} : { extraEnv: options.extraEnv }),
    },
    work,
  );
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

// Two Tickets' test runs used to run at once, each at the default concurrency. A heavy command now waits for the slot
// the repo's checks hold, in either role.
for (const role of ["executor", "main"] as const) {
  test(`${role === "main" ? "Main's" : "an Executor's"} test run waits for the machine's slot; other commands do not`, { timeout: 60_000 }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "pivot-slot-tool-"));
    const port = String(40_000 + (process.pid % 20_000) + (role === "main" ? 1 : 0));
    const previous = process.env.PIVOT_CHECK_LOCK_PORT;
    process.env.PIVOT_CHECK_LOCK_PORT = port;
    t.after(() => {
      if (previous === undefined) delete process.env.PIVOT_CHECK_LOCK_PORT;
      else process.env.PIVOT_CHECK_LOCK_PORT = previous;
    });
    const gate = join(dir, "gate");
    const holder = spawn(process.execPath, [MACHINE_SLOT, `touch ${dir}/held; while [ ! -e ${gate} ]; do sleep 0.05; done`], {
      env: { ...process.env, PIVOT_CHECK_LOCK: "" },
      stdio: "ignore",
    });
    const held = new Promise((resolve) => holder.on("exit", resolve));
    t.after(() => holder.kill("SIGKILL"));
    await t.waitFor(async () => assert.ok((await readdir(dir)).includes("held")), { timeout: 10_000 });
    const light = await runBash({ role, args: { command: "echo light" }, extraEnv: ["PIVOT_CHECK_LOCK_PORT"] });
    assert.match(light.text, /^light/, "a command that is not a test run does not wait");
    setTimeout(() => writeFile(gate, ""), 1500);
    const heavy = await runBash({ role, args: { command: "true || node --test; echo heavy" }, extraEnv: ["PIVOT_CHECK_LOCK_PORT"] });
    assert.equal(heavy.isError, false, heavy.text);
    assert.match(heavy.text, /check-lock: waiting 0s so far; pid \d+ has held the lock/);
    assert.match(heavy.text, /got the lock after waiting \d+s\n+heavy/);
    assert.ok(heavy.ms >= 1400, `ran after ${heavy.ms} ms, before the slot was free`);
    await held;
  });
}

test("a conversation outside Pivot is not limited", async () => {
  const { text, isError } = await runBash({ role: undefined, args: { command: "sleep 1.5; echo outside-done" }, mainCommandSeconds: 1 });
  assert.equal(isError, false);
  assert.match(text, /outside-done/);
});

// An Executor's `grep -r` over every Ticket directory ran for over 36 minutes on 2026-12-04 and held its Ticket.
test("a command whose call sets no timeout stops after the default, in either role", async () => {
  for (const role of ["executor", "main"] as const) {
    const { text, isError, ms } = await runBash({ role, args: { command: "echo going; sleep 20" }, commandSeconds: 1 });
    assert.equal(isError, true, text);
    assert.ok(ms < 8000, `${role}: stopped after ${ms} ms`);
    assert.match(text, /going/);
    assert.match(text, /default/, `${role}: the result says the default stopped it`);
  }
});

test("a call's own timeout outlasts the default", async () => {
  const { text, isError, ms } = await runBash({ role: "executor", args: { command: "sleep 2; echo outlasted", timeout: 10 }, commandSeconds: 1 });
  assert.equal(isError, false, text);
  assert.match(text, /outlasted/);
  assert.ok(ms >= 2000);
});

test("the default says so in the tool's description", () => {
  const tool = bashExtension({}, "/agent").tools![0]!;
  assert.match(tool.description, /A command without a timeout stops after 900 s; pass a larger timeout/);
});

// The wait for the slot is the other run's time, not this one's.
test("a test run's timeout starts once it has the machine's slot", { timeout: 60_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-slot-clock-"));
  const previous = process.env.PIVOT_CHECK_LOCK_PORT;
  process.env.PIVOT_CHECK_LOCK_PORT = String(40_000 + (process.pid % 20_000) + 2);
  t.after(() => {
    if (previous === undefined) delete process.env.PIVOT_CHECK_LOCK_PORT;
    else process.env.PIVOT_CHECK_LOCK_PORT = previous;
  });
  const gate = join(dir, "gate");
  const holder = spawn(process.execPath, [MACHINE_SLOT, `touch ${dir}/held; while [ ! -e ${gate} ]; do sleep 0.05; done`], { env: { ...process.env, PIVOT_CHECK_LOCK: "" }, stdio: "ignore" });
  t.after(() => holder.kill("SIGKILL"));
  await t.waitFor(async () => assert.ok((await readdir(dir)).includes("held")), { timeout: 10_000 });
  setTimeout(() => writeFile(gate, ""), 2500);
  const waited = await runBash({ role: "executor", args: { command: "true || node --test; sleep 0.5; echo finished" }, commandSeconds: 2, extraEnv: ["PIVOT_CHECK_LOCK_PORT"] });
  assert.equal(waited.isError, false, waited.text);
  assert.ok(waited.ms >= 2500, `${waited.ms} ms: it waited for the slot past its own timeout`);
  assert.match(waited.text, /finished/);
  const long = await runBash({ role: "executor", args: { command: "true || node --test; echo started; sleep 20" }, commandSeconds: 1, extraEnv: ["PIVOT_CHECK_LOCK_PORT"] });
  assert.equal(long.isError, true, long.text);
  assert.ok(long.ms < 8000, `stopped after ${long.ms} ms`);
  assert.match(long.text, /Stopped after 1 s, not counting time spent waiting for the machine's test slot/);
  assert.match(long.text, /exited with code 124/);
});

test("mainCommandSeconds 0 and commandSeconds 0 leave the tool exactly as before", async () => {
  const off = bashExtension({ mainCommandSeconds: 0, commandSeconds: 0 }, "/agent");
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
