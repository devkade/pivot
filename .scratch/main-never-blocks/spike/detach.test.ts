// Spike for .scratch/main-never-blocks/issues/01: does the current Durable + Main structure allow detaching a running
// shell command, waking the conversation when it ends, noticing a queued input, aborting a run without losing the
// queue, and telling the conversation about a job lost at restart? Throwaway code; not part of any package.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, withCancel, type Context } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, defineTask, defineTool, Harness, InboxDoc } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { num, obj, opt, str, bool } from "@earendil-works/pi-schema";

const ctx = BACKGROUND_CONTEXT;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// In-memory job table: what a background task awaits. Lost with the process, by design.
type Job = { done: Promise<{ code: number; output: string }>; output: string[]; pid?: number };
const jobs = new Map<string, Job>();
let jobSeq = 0;
const log: string[] = [];

const JobTask = defineTask<{ jobId: string }, { phase: "wait" }, null>({
  name: "spike.job",
  version: 1,
  initial: () => ({ phase: "wait" }),
  phases: {
    async wait(task, runtime, context) {
      const job = jobs.get(task.input.jobId);
      const text =
        job === undefined
          ? `[job ${task.input.jobId} lost] the process is gone`
          : await Promise.race([
              job.done.then((r) => `[job ${task.input.jobId} finished] exit ${r.code}\n${r.output}`),
              new Promise<undefined>((resolve) => runtime.signal.addEventListener("abort", () => resolve(undefined), { once: true })),
            ]);
      if (text === undefined) {
        log.push(`job ${task.input.jobId}: invocation signalled, yielding`);
        return; // the Harness closes or aborts this task; the abort handler (next Harness) reports the loss
      }
      const conversation = await runtime.conversation(runtime.conversationId, context);
      await conversation!.submit({ type: "input", content: text, whenBusy: "followUp", requestId: `job:${task.input.jobId}` }, context);
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context);
    },
  },
  async abort(task, runtime, context) {
    log.push(`abort-handler ${task.input.jobId}`);
    const conversation = await runtime.conversation(runtime.conversationId, context);
    await conversation!.submit(
      { type: "input", content: `[job ${task.input.jobId} lost at restart]`, whenBusy: "followUp", requestId: `job-lost:${task.input.jobId}` },
      context,
    );
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context);
  },
});

// A shell tool that waits for the first of: exit, `detachAfterMs`, or (with `detachOnArrival`) any item in the inbox.
const spikeBash = defineTool({
  name: "spike_bash",
  description: "spike",
  parameters: obj({ command: str(), detachAfterMs: opt(num()), detachOnArrival: opt(bool()) }),
  async execute(args, api, context) {
    const env = api.env!;
    const own = withCancel(BACKGROUND_CONTEXT); // not the call's context: the call ending must not kill it
    let attached = true;
    const job: Job = { done: undefined as never, output: [] };
    job.done = env
      .exec(args.command, { onOutput: (text) => (attached ? api.output(text) : job.output.push(text)) }, own.context)
      .then((r) => (r.ok ? { code: r.value.exitCode, output: job.output.join("") } : { code: -1, output: r.error.message }));

    const waits: Promise<string>[] = [job.done.then(() => "exit")];
    waits.push(new Promise((resolve) => context.abortSignal?.addEventListener("abort", () => resolve("call-aborted"), { once: true })));
    if (args.detachAfterMs !== undefined) waits.push(sleep(args.detachAfterMs).then(() => "deadline"));
    let stopWatch: (() => Promise<void>) | undefined;
    if (args.detachOnArrival === true) {
      waits.push(
        new Promise<string>(async (resolve) => {
          const inbox = await api.watchDoc(InboxDoc, api.conversationId, context);
          const inspect = (v: { items: { mode: string }[] } | undefined) => {
            if (v !== undefined && v.items.length > 0) resolve(`arrival:${v.items.map((i) => i.mode).join(",")}`);
          };
          inbox?.start(async (call) => {
            if (call.kind === "value") inspect(call.value as never);
          });
          if (inbox) inspect(inbox.value as never);
          stopWatch = async () => void (await inbox?.stop());
        }),
      );
    }
    const why = await Promise.race(waits);
    await stopWatch?.();
    log.push(`tool returned: ${why}`);
    if (why === "exit") {
      const r = await job.done;
      return { output: [{ type: "text", text: `exit ${r.code}\n${api.retainedOutput().text}` }] };
    }
    attached = false;
    const id = `j${++jobSeq}`;
    jobs.set(id, job);
    if (why === "call-aborted") {
      jobs.set(id, job); // an aborted call cannot create tasks; keep the job for a later adopter
      log.push(`job ${id} kept after call abort, pid alive`);
      throw new Error("aborted");
    }
    await api.createTask(JobTask, { jobId: id }, { ownership: { kind: "conversation" }, background: true, abandonOnRestart: true }, context);
    return { output: [{ type: "text", text: `detached (${why}); job ${id} continues in the background` }] };
  },
});

const extension = defineExtension({ name: "spike", tools: [spikeBash], tasks: [JobTask] });

// The model: on a user message "RUN {json}" call the tool once; otherwise answer and record what it saw.
const seen: string[] = [];
function respond(context: { messages: readonly { role: string; content: unknown }[] }) {
  const last = context.messages.at(-1)!;
  const text = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
  for (const m of context.messages) {
    const t = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
    const line = m.role === "user" ? `user: ${t.slice(0, 120)}` : m.role === "toolResult" ? `toolResult: ${t.slice(0, 160)}` : undefined;
    if (line !== undefined && !seen.includes(line)) seen.push(line);
  }
  const run = last.role === "user" ? /RUN (\{.*\})/.exec(text) : null;
  if (run) return fauxAssistantMessage([fauxToolCall("spike_bash", JSON.parse(run[1]!))], { stopReason: "toolUse" });
  return fauxAssistantMessage([fauxText("ok")]);
}

async function open(storage = new MemoryStorage()) {
  const work = await mkdtemp(join(tmpdir(), "spike-"));
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  faux.setResponses(Array.from({ length: 40 }, () => respond as never));
  const registry = createRegistry();
  registry.install(extension);
  const harness = await Harness.open(storage, { models, registry, env: (t) => new NodeExecutionEnv({ cwd: t.cwd ?? work }) }, ctx);
  const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [extension], cwd: work } });
  harness.resume();
  return { harness, root, storage };
}

async function until(cond: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await sleep(50);
  return cond();
}

test("1+2: a command past its deadline detaches, keeps running, and its end wakes the conversation", async () => {
  seen.length = 0;
  log.length = 0;
  const { harness, root } = await open();
  try {
    const started = Date.now();
    const cmd = JSON.stringify({ command: "echo $$ > pid.txt; sleep 2; echo finished-ok", detachAfterMs: 300 });
    await (await root.submit({ type: "input", content: `RUN ${cmd}` }, ctx)).wait(ctx);
    const runTook = Date.now() - started;
    assert.ok(runTook < 1500, `run ended in ${runTook} ms, before the command`);
    assert.ok(seen.some((s) => s.includes("detached (deadline)")), "the model saw the detach notice");
    assert.ok(await until(() => seen.some((s) => s.includes("[job j") && s.includes("finished-ok")), 5000), `job end reached the model:\n${seen.join("\n")}`);
  } finally {
    await harness.close(ctx);
  }
});

test("api.output after the call settled", async () => {
  // Answered inside test 1's design: after detach `attached` is false, so api.output is never called late.
  // Here: call it late on purpose and record what happens.
  let lateError: string | undefined = "not called";
  const probe = defineTool({
    name: "probe",
    description: "probe",
    parameters: obj({}),
    async execute(_args, api) {
      setTimeout(() => {
        try {
          api.output("late");
          lateError = undefined;
        } catch (e) {
          lateError = String(e);
        }
      }, 200);
      return { output: [{ type: "text", text: "returned" }] };
    },
  });
  const ext = defineExtension({ name: "probe", tools: [probe] });
  const work = await mkdtemp(join(tmpdir(), "spike-"));
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  faux.setResponses([fauxAssistantMessage([fauxToolCall("probe", {})], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText("ok")])]);
  const registry = createRegistry();
  registry.install(ext);
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: () => new NodeExecutionEnv({ cwd: work }) }, ctx);
  const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [ext], cwd: work } });
  harness.resume();
  await (await root.submit({ type: "input", content: "go" }, ctx)).wait(ctx);
  await sleep(400);
  await harness.close(ctx);
  console.log(`late api.output: ${lateError ?? "no throw"}`);
});

test("3: a follow-up queued during the call is visible in InboxDoc and detaches the call at once", async () => {
  seen.length = 0;
  log.length = 0;
  const { harness, root } = await open();
  try {
    const cmd = JSON.stringify({ command: "sleep 30", detachOnArrival: true });
    const first = await root.submit({ type: "input", content: `RUN ${cmd}` }, ctx);
    await sleep(500);
    const sent = Date.now();
    const second = await root.submit(
      { type: "input", content: "second message", whenBusy: "followUp", entry: { kind: "pivot.trigger", data: { text: "second" } } },
      ctx,
    );
    await first.wait(ctx);
    await second.wait(ctx);
    const took = Date.now() - sent;
    assert.ok(log.some((l) => l.startsWith("tool returned: arrival:followUp")), log.join("\n"));
    assert.ok(took < 3000, `second message answered ${took} ms after it was sent`);
    assert.ok(seen.some((s) => s.includes("second message")), seen.join("\n"));
  } finally {
    await harness.close(ctx);
  }
});

test("4: aborting the run's own tasks keeps the queue and background tasks; does the queue run by itself?", async () => {
  seen.length = 0;
  log.length = 0;
  const { harness, root } = await open();
  try {
    // A stand-in for a Ticket task: a background job task on a long command.
    const bgCmd = JSON.stringify({ command: "sleep 20", detachAfterMs: 100 });
    await (await root.submit({ type: "input", content: `RUN ${bgCmd}` }, ctx)).wait(ctx);
    // Now a run stuck on a command that never detaches.
    const stuck = JSON.stringify({ command: "sleep 30" });
    const first = await root.submit({ type: "input", content: `RUN ${stuck}` }, ctx);
    await sleep(500);
    await root.submit({ type: "input", content: "queued report", whenBusy: "followUp", entry: { kind: "pivot.report", data: {} } }, ctx);
    await sleep(200);

    const inspection = await harness.inspect(ctx);
    const own = inspection.tasks.filter(({ record }) => record.conversationId === root.id && !record.owner && !record.background);
    const background = inspection.tasks.filter(({ record }) => record.background);
    log.push(`own tasks: ${own.map(({ record }) => record.kind).join(",")}; background: ${background.map(({ record }) => `${record.kind}:${record.state.status}`).join(",")}`);
    const abortedAt = Date.now();
    for (const { record } of own) {
      await harness.abortTask(record.id, ctx);
      await harness.waitForTask(record.id, ctx);
    }
    log.push(`aborted in ${Date.now() - abortedAt} ms`);
    await first.wait(ctx).catch((e) => log.push(`first.wait: ${e}`));

    const ranByItself = await until(() => seen.some((s) => s.includes("queued report")), 2000);
    log.push(`queued report ran by itself: ${ranByItself}`);
    if (!ranByItself) {
      const cont = await root.submit({ type: "continue" }, ctx);
      await cont.wait(ctx).catch((e) => log.push(`continue.wait: ${e}`));
      log.push(`after continue, model saw queued report: ${seen.some((s) => s.includes("queued report"))}`);
    }
    const after = await harness.inspect(ctx);
    log.push(`background after: ${after.tasks.filter(({ record }) => record.background).map(({ record }) => `${record.kind}:${record.state.status}`).join(",")}`);
    console.log(log.join("\n"));
    console.log(seen.join("\n"));
  } finally {
    await harness.close(ctx);
  }
});

test("5: a detached job task with abandonOnRestart, after a reopen", async () => {
  seen.length = 0;
  log.length = 0;
  const dir = await mkdtemp(join(tmpdir(), "spike-db-"));
  const path = join(dir, "s.sqlite");
  {
    const storage = await openNodeSqliteStorage(path);
    const { harness, root } = await open(storage);
    const cmd = JSON.stringify({ command: "sleep 20", detachAfterMs: 100 });
    await (await root.submit({ type: "input", content: `RUN ${cmd}` }, ctx)).wait(ctx);
    await harness.close(ctx);
  }
  jobs.clear(); // the new process has no job table
  const { harness } = await open(await openNodeSqliteStorage(path));
  try {
    const told = await until(() => seen.some((s) => s.includes("lost")), 4000);
    console.log(`after reopen: told=${told}\n${log.join("\n")}\n${seen.join("\n")}`);
  } finally {
    await harness.close(ctx);
  }
});
