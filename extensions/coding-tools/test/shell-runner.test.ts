// The shell runner of every Pivot role: a command holds its call for at most `backgroundSeconds`, in Main and
// in an Executor alike, and one that outlives its call keeps running as a background job, with its timeout, instead of
// being killed. The job's owner and its end are the core's (`packages/core/test/jobs.test.ts`); what is checked here is
// the runner.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { watch } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, defineTool, Harness, type InputEntry } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { int, obj, str } from "@earendil-works/pi-schema";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { CORE_EXTENSION_NAMES } from "@pivot/extension-api";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { BACKGROUND_SECONDS, jobsDirOf, pivotExtension } from "../src/index.ts";
import { MACHINE_SLOT } from "../src/machine-slot.ts";
import { ARRIVAL_GRACE_MS, DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS, shellRunner } from "../src/shell-runner.ts";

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

function bashExtension(settings: { readonly backgroundSeconds?: number; readonly extraEnv?: string[] }, agentHome: string) {
  return pivotExtension.create({ tool: "bash", ...settings }, createFakeHostServices({ agentHome, instance: INSTANCE })).agent!.durable;
}

type OpenArgs = { readonly command: string; readonly pid: number; readonly startedAt: string; readonly out: string; readonly exit: string };

// Stands in for the core's own tool-only `shell_job_open`, in the core extension of either role, so this file can check
// the runner without a running Pivot. `refuse` makes it answer as the core does for a pid it will not record, after
// running that step first.
const opened: OpenArgs[] = [];
function fakeCore(role: "main" | "executor", refuse?: (args: OpenArgs) => Promise<void>) {
  const shellJobOpen = defineTool({
    name: "shell_job_open",
    description: "test stand-in",
    parameters: obj({ command: str(), pid: int(), startedAt: str(), out: str(), exit: str(), startedAtMs: int() }),
    callers: ["tools"],
    structuredOutputSchema: obj({ jobId: str() }),
    async execute(args) {
      opened.push({ command: args.command, pid: args.pid, startedAt: args.startedAt, out: args.out, exit: args.exit });
      if (refuse !== undefined) {
        await refuse(args);
        return { output: [{ type: "text", text: `Refused: pid ${args.pid} is not a running process group the shell runner started.` }], isError: true };
      }
      const jobId = `j${opened.length}`;
      return { output: [{ type: "text", text: jobId }], structuredOutput: { jobId } };
    },
  });
  return defineExtension({ name: CORE_EXTENSION_NAMES[role], tools: [shellJobOpen] });
}

type Queued = {
  readonly atMs: number;
  readonly content?: string;
  // The entry the inbox item is placed as. Absent: a plain person's message, which is `pi.user` with no entry at all.
  readonly entry?: InputEntry;
};

// Runs one bash call in a conversation that selects the core's extension of `role` (none: outside Pivot) and returns
// the tool result's text, its error flag and how long the run took. `queue` sends inputs while the command runs, each
// `atMs` after the call started; `refuse` makes the stand-in core refuse the handoff.
async function runBash(options: {
  readonly role: "main" | "executor" | undefined;
  readonly args: { readonly command: string; readonly timeout?: number };
  readonly backgroundSeconds?: number;
  readonly extraEnv?: string[];
  readonly queue?: readonly Queued[];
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
    { ...(options.backgroundSeconds === undefined ? {} : { backgroundSeconds: options.backgroundSeconds }), ...(options.extraEnv === undefined ? {} : { extraEnv: options.extraEnv }) },
    work,
  );
  const core = options.role === undefined ? [] : [fakeCore(options.role, options.refuse)];
  const registry = createRegistry();
  for (const extension of [...core, bash]) registry.install(extension);
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? work }) }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [...core, bash], cwd: work } });
    harness.resume();
    const started = Date.now();
    const first = await root.submit({ type: "input", content: "run it" }, ctx);
    const queued = (options.queue ?? []).map(async (item) => {
      const wait = item.atMs - (Date.now() - started);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      await root.submit(
        { type: "input", content: item.content ?? "the next message", whenBusy: "followUp", ...(item.entry === undefined ? {} : { entry: item.entry }) },
        ctx,
      );
    });
    await first.wait(ctx);
    await Promise.all(queued);
    assert.ok(result, "the model saw a tool result");
    return { ...result, ms: Date.now() - started };
  } finally {
    await harness.close(ctx);
  }
}

test("the runner's two numbers are its own, and the setting says the new default", () => {
  assert.equal(BACKGROUND_SECONDS, 60);
  assert.equal(DEFAULT_TIMEOUT_SECONDS, 300);
  assert.equal(MAX_TIMEOUT_SECONDS, 3600);
  // The grace #696 waits before detaching a command for a Report or a job's end: measured on Main's 62 commands that a
  // message detached, 2 s ends 44 of them inside the call.
  assert.equal(ARRIVAL_GRACE_MS, 2000);
  const schema = pivotExtension.settingsSchema as { properties: Record<string, { description?: string }> };
  assert.match(schema.properties.backgroundSeconds?.description ?? "", /Default 60\./);
  const apis = pivotExtension.create({ tool: "bash" }, createFakeHostServices({ agentHome: "/agent" }));
  assert.equal(apis.agent?.scope, "both", "one entry still serves both roles");
});

test("either role returns a command's output and leaves no files when it ends in the call", async () => {
  for (const role of ["main", "executor"] as const) {
    const before = await readdir(jobsDirOf(INSTANCE)).catch(() => []);
    const { text, isError } = await runBash({ role, args: { command: "echo fine" }, backgroundSeconds: 5 });
    assert.equal(isError, false, `${role}: ${text}`);
    assert.match(text, /fine/);
    assert.deepEqual(await readdir(jobsDirOf(INSTANCE)).catch(() => []), before, `${role}: the files of a finished command are deleted`);
  }
});

test("either role runs the command in bash, as the tool's name says", async () => {
  for (const role of ["main", "executor"] as const) {
    const { text, isError } = await runBash({ role, args: { command: "shopt -oq posix; echo posix-mode=$?" }, backgroundSeconds: 5 });
    assert.equal(isError, false, text);
    assert.match(text, /posix-mode=1/, `${role}: bash itself, not bash running as /bin/sh in POSIX mode`);
  }
});

test("either role reports a nonzero exit as an error result", async () => {
  for (const role of ["main", "executor"] as const) {
    const { text, isError } = await runBash({ role, args: { command: "echo nope; exit 3" }, backgroundSeconds: 5 });
    assert.equal(isError, true);
    assert.match(text, /nope/);
  }
});

for (const backgroundSeconds of [5, 0]) {
  test(`bash reports silent exits to the model (backgroundSeconds=${backgroundSeconds})`, async () => {
    const failed = await runBash({ role: "main", args: { command: "exit 1" }, backgroundSeconds });
    assert.equal(failed.isError, true);
    assert.match(failed.text, /\(no output, exit 1\)/);

    const blank = await runBash({ role: "executor", args: { command: "printf ' \\n' >&2; exit 42" }, backgroundSeconds });
    assert.equal(blank.isError, true);
    assert.match(blank.text, /\(no output, exit 42\)/);

    const success = await runBash({ role: "main", args: { command: "true" }, backgroundSeconds });
    assert.equal(success.isError, false);
    assert.equal(success.text, "(no output)");
  });
}

test("either role hands a command past the threshold to the core as a job, and the result says to stop waiting", async () => {
  for (const role of ["main", "executor"] as const) {
    opened.length = 0;
    const { text, isError, ms } = await runBash({ role, args: { command: "echo started; sleep 10" }, backgroundSeconds: 1 });
    assert.ok(ms < 6000, `${role}: the call let go after ${ms} ms, not 10 s`);
    assert.equal(isError, false, `${role}: a detached command is not a failure`);
    assert.match(text, /started/, "the output so far is kept");
    assert.match(text, /Still running after 1 s, job j1 moved to the background/);
    assert.match(text, /is killed at 300 s total/, "the job keeps the default timeout");
    assert.match(text, /arrives as a message that starts your next turn: never poll or sleep for it/);
    assert.equal(opened.length, 1);
    const job = opened[0]!;
    assert.match(job.command, /sleep 10/);
    assert.notEqual(job.startedAt, "", "the process start time is recorded, which rules out a reused pid");
    assert.ok(alive(job.pid), `${role}: the process is still running after the call returned`);
    process.kill(-job.pid, "SIGKILL");
  }
});

test("a person's message queued during the command frees the call at once, in either role", async () => {
  for (const role of ["main", "executor"] as const) {
    opened.length = 0;
    const { text, ms } = await runBash({ role, args: { command: "sleep 20" }, backgroundSeconds: 60, queue: [{ atMs: 300 }] });
    // Before the grace a Report waits: a person's message never takes it (#696).
    assert.ok(ms < ARRIVAL_GRACE_MS, `${role}: the call let go after ${ms} ms, not after the grace the message arrived in`);
    assert.match(text, /A message arrived, so job j1 moved to the background/);
    assert.match(text, /End your turn now and answer the message/, "the result tells the model to stop and take the message");
    assert.equal(opened.length, 1);
    assert.ok(alive(opened[0]!.pid), "the process keeps running");
    process.kill(-opened[0]!.pid, "SIGKILL");
  }
});

test("a Report arriving during a short command lets the command end in the call", async () => {
  opened.length = 0;
  const before = await readdir(jobsDirOf(INSTANCE)).catch(() => []);
  const { text, isError, ms } = await runBash({
    role: "main",
    args: { command: "sleep 1; echo report-inline" },
    backgroundSeconds: 60,
    queue: [{ atMs: 200, content: "[report ticket T-1] state: ready", entry: { kind: "pivot.report" } }],
  });
  assert.equal(isError, false, text);
  assert.match(text, /report-inline/, "the command's own output came back in the call");
  assert.doesNotMatch(text, /moved to the background|End your turn now/, "nothing was detached");
  assert.ok(ms >= 900, `the command ran ${ms} ms, so it was still going when the Report arrived`);
  assert.equal(opened.length, 0, "no job was opened for it");
  assert.deepEqual(await readdir(jobsDirOf(INSTANCE)).catch(() => []), before, "its output and exit files are deleted");
});

test("a job's end arriving during a short command lets the command end in the call", async () => {
  opened.length = 0;
  const { text, isError } = await runBash({
    role: "main",
    args: { command: "sleep 1; echo job-inline" },
    backgroundSeconds: 60,
    queue: [{ atMs: 200, content: "[job j9 finished] exit 0", entry: { kind: "pivot.job", data: { jobId: "j9", state: "finished" } } }],
  });
  assert.equal(isError, false, text);
  assert.match(text, /job-inline/);
  assert.doesNotMatch(text, /moved to the background|End your turn now/);
  assert.equal(opened.length, 0, "no job was opened for it");
});

test("a Report arriving during a command that outlasts the grace detaches it when the grace ends", async () => {
  opened.length = 0;
  const { text, ms } = await runBash({
    role: "main",
    args: { command: "sleep 30" },
    backgroundSeconds: 60,
    queue: [{ atMs: 300, content: "[report ticket T-1] state: ready", entry: { kind: "pivot.report" } }],
  });
  assert.ok(ms >= ARRIVAL_GRACE_MS, `the call let go after ${ms} ms, before the grace it had to wait out`);
  assert.ok(ms < 8000, `the call let go after ${ms} ms, not 30 s`);
  assert.match(text, /A message arrived, so job j1 moved to the background/);
  assert.match(text, /End your turn now and answer the message/);
  assert.equal(opened.length, 1);
  assert.ok(alive(opened[0]!.pid), "the process keeps running");
  process.kill(-opened[0]!.pid, "SIGKILL");
});

test("a person's message cuts a Report's grace short and frees the call at once", async () => {
  opened.length = 0;
  const { text, ms } = await runBash({
    role: "main",
    args: { command: "sleep 30" },
    backgroundSeconds: 60,
    queue: [
      { atMs: 300, content: "[report ticket T-1] state: ready", entry: { kind: "pivot.report" } },
      { atMs: 600, content: "from the person" },
    ],
  });
  assert.ok(ms < ARRIVAL_GRACE_MS, `the call let go after ${ms} ms, not when the person's message reached it`);
  assert.match(text, /A message arrived, so job j1 moved to the background/);
  assert.equal(opened.length, 1);
  assert.ok(alive(opened[0]!.pid), "the process keeps running");
  process.kill(-opened[0]!.pid, "SIGKILL");
});

test("a refused handoff stops the command and says so instead of promising a result", async () => {
  opened.length = 0;
  const before = await readdir(jobsDirOf(INSTANCE)).catch(() => []);
  const { text, isError } = await runBash({ role: "executor", args: { command: "echo started; sleep 10" }, backgroundSeconds: 1, refuse: async () => {} });
  assert.equal(isError, true, text);
  assert.match(text, /started/, "the output so far is kept");
  assert.match(text, /could not be handed over as a background job, so it was stopped: Refused: pid \d+/);
  assert.doesNotMatch(text, /keeps running|arrives as a message|moved to the background/);
  assert.equal(opened.length, 1);
  assert.equal(groupRunning(opened[0]!.pid), false, "no process is left running that no job record names");
  assert.deepEqual(await readdir(jobsDirOf(INSTANCE)).catch(() => []), before, "its output and exit files are deleted");
});

test("a command that ends just before its handoff returns its own result", async () => {
  opened.length = 0;
  const before = await readdir(jobsDirOf(INSTANCE)).catch(() => []);
  const gate = join(await mkdtemp(join(tmpdir(), "pivot-shell-race-")), "go");
  // The window between the runner's last poll and the core's check, held open: the command ends only once the handoff
  // has started, and the core answers only after the exit code is written, refusing a pid that is gone as it does.
  const endFirst = async (job: OpenArgs): Promise<void> => {
    const written = exitWritten(job.exit);
    await writeFile(gate, "");
    await written;
  };
  const command = `echo started; until [ -e ${gate} ]; do sleep 0.05; done; echo finished`;
  const { text, isError } = await runBash({ role: "main", args: { command }, backgroundSeconds: 1, refuse: endFirst });
  assert.equal(isError, false, text);
  assert.match(text, /started\nfinished/, "the output written after the last poll is there too");
  assert.doesNotMatch(text, /keeps running|could not be handed over|moved to the background/);
  assert.equal(opened.length, 1);
  assert.deepEqual(await readdir(jobsDirOf(INSTANCE)).catch(() => []), before, "its output and exit files are deleted");
});

test("a throw before the handoff ends the command with the call", async () => {
  const jobsDir = await mkdtemp(join(tmpdir(), "pivot-shell-throw-"));
  const { createBashTool } = await import("@earendil-works/pi-durable/tools");
  const tool = shellRunner(createBashTool(), { backgroundSeconds: 5, jobsDir, env: { PATH: process.env.PATH ?? "" } });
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

test("a call's own timeout stops the command, in either role", async () => {
  for (const role of ["main", "executor"] as const) {
    const { text, isError, ms } = await runBash({ role, args: { command: "echo going; sleep 20", timeout: 1 }, backgroundSeconds: 5 });
    assert.equal(isError, true, text);
    assert.ok(ms < 6000, `${role}: stopped after ${ms} ms`);
    assert.match(text, /going/);
    assert.match(text, /killed at 1 s, the timeout of the call/);
  }
});

test("a command that ignores the deadline's SIGTERM still reports its timeout result", async () => {
  opened.length = 0;
  const before = await readdir(jobsDirOf(INSTANCE)).catch(() => []);
  // Only the forced SIGKILL ends this one, and that kill also reaches the collector, which leads the group it kills.
  const { text, isError, ms } = await runBash({ role: "main", args: { command: "trap '' TERM; echo going; sleep 20", timeout: 1 }, backgroundSeconds: 5 });
  assert.equal(isError, true, text);
  assert.ok(ms < 5000, `stopped after ${ms} ms`);
  assert.match(text, /going/);
  assert.match(text, /killed at 1 s, the timeout of the call/);
  assert.equal(opened.length, 0, "the timeout was recorded, so nothing was handed over as a job with no result");
  assert.deepEqual(await readdir(jobsDirOf(INSTANCE)).catch(() => []), before, "its output and exit files are deleted");
});

test("a timeout keeps its supervisor alive until the whole group is gone", { timeout: 30_000 }, async () => {
  opened.length = 0;
  // The grandchild ignores the deadline's SIGTERM and writes nowhere, so once the command itself has died the collector
  // has no output pipe and no child left: the forced kill is the only thing that can still end the group, and it must
  // not be abandoned because nothing else holds the event loop (#336).
  // Its own name, so a run that leaks one cannot make the next run pass or fail on that one.
  const marker = `pivot-supervised-${process.pid}`;
  const { text } = await runBash({ role: "main", args: { command: `(trap '' TERM; exec bash -c 'trap "" TERM; sleep 30' ${marker} >/dev/null 2>&1) & echo going; sleep 3028`, timeout: 1 }, backgroundSeconds: 5 });
  assert.match(text, /going/);
  assert.match(text, /killed at 1 s, the timeout of the call/);
  const remaining = () => liveProcesses().filter((process) => process.command.includes(marker)).map((process) => process.command);
  const deadline = Date.now() + 10_000;
  while (remaining().length > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(remaining(), [], "the forced kill reached the process still ignoring SIGTERM");
});

test("a job keeps its deadline after the call lets go", { timeout: 30_000 }, async () => {
  opened.length = 0;
  const { ms } = await runBash({ role: "executor", args: { command: "sleep 60", timeout: 3 }, backgroundSeconds: 1 });
  assert.ok(ms < 6000, `the call let go after ${ms} ms`);
  const job = opened[0]!;
  assert.ok(alive(job.pid), "the job is still running when the call returns");
  const deadline = Date.now() + 15_000;
  while (alive(job.pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(alive(job.pid), false, "the collector killed the group at the call's deadline, 3 s after the start");
  assert.equal((await readFile(job.exit, "utf8")).trim(), "124", "the job ends with timeout(1)'s code");
  await rm(job.out, { force: true });
  await rm(job.exit, { force: true });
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
    // Long enough that the run has reached the slot whatever the load: the wrapper polls every 500 ms and says so on its
    // first poll. A shorter delay raced a pre-push run, where node's start and the spawn took longer than the delay, so
    // the gate opened before anything waited and the notice never appeared.
    setTimeout(() => writeFile(gate, ""), 5000);
    const heavy = await runBash({ role, args: { command: "true || node --test; echo heavy" }, extraEnv: ["PIVOT_CHECK_LOCK_PORT"] });
    assert.equal(heavy.isError, false, heavy.text);
    assert.match(heavy.text, /check-lock: waiting 0s so far; pid \d+ has held the lock/);
    assert.match(heavy.text, /got the lock after waiting \d+s\n+heavy/);
    assert.ok(heavy.ms >= 4900, `ran after ${heavy.ms} ms, before the slot was free`);
    await held;
  });
}

test("a conversation outside Pivot runs on the plain tool, as before", async () => {
  const { text, isError, ms } = await runBash({ role: undefined, args: { command: "sleep 1.5; echo outside-done" }, backgroundSeconds: 1 });
  assert.equal(isError, false, text);
  assert.match(text, /outside-done/);
  assert.ok(ms >= 1500, "nothing backgrounds it: no core would own the job");
});

test("backgroundSeconds 0 leaves the tool exactly as before", async () => {
  const off = bashExtension({ backgroundSeconds: 0 }, "/agent");
  const tool = off.tools![0]!;
  const { createBashTool } = await import("@earendil-works/pi-durable/tools");
  const plain = createBashTool();
  assert.equal(tool.name, plain.name);
  assert.equal(tool.description, plain.description);
  assert.deepEqual(tool.parameters, plain.parameters);
  const { text, isError } = await runBash({ role: "executor", args: { command: "sleep 1.5; echo disabled-done" }, backgroundSeconds: 0 });
  assert.equal(isError, false, "nothing is limited when the setting is 0");
  assert.match(text, /disabled-done/);
});
