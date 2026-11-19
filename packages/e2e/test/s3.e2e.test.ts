// S3 end to end (contract section 3.4, ES1 to ES3): several Tickets at once on the real stack, and one Ticket's abort
// never spreads. Real host assembly, real core, real Discord messenger on a fake transport, the built-in Executor
// with a real shell, faux models, MemoryStorage. Every wait is on an exact event with a bounded timeout.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { startPivotHost, type PivotHost, type PivotProbe } from "@pivot/host";
import { createDiscordMessenger, discordSurfaceOf, DISCORD_EXTENSION_NAME } from "@pivot/extension-messenger";
import { builtinExecutorExtension, createBuiltinExecutor } from "@pivot/core";
import { bashEntry } from "./bash-tool.ts";
import { entryId, type ExecutorConversation, type ExecutorExtension } from "@pivot/extension-api";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { CHANNEL_ID, createFakeDiscord, type FakeDiscord } from "./messenger/discord-fake.ts";
import { call, deferred, fauxModels, observedTelemetry, parseReport, parseTrigger, say, scripted, withTimeout } from "./kit.ts";

const SOURCE = { entry: entryId(DISCORD_EXTENSION_NAME) };
const OPTIONS = { timeout: 120_000 };
const WRITE = /Write (\S+) containing (\S+)/;
const askFor = (file: string, content: string) => `Write ${file} containing ${content} and tell me when done.`;
const resultFor = (content: string) => `RESULT:${content}`;

let dir: string;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "pivot-s3-"));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

// Executors are told apart by the content their brief asks for (unique per ask in every test); each is gated at its
// first model call until the test releases it.
function gatedExecutors(contents: readonly string[]) {
  const gates = new Map(contents.map((c) => [c, deferred()]));
  const firsts = new Map(contents.map((c) => [c, deferred()]));
  const exec = scripted(async (messages) => {
    const write = WRITE.exec(messages.find((m) => m.role === "user")?.text ?? "");
    if (!write) return say("nothing to do");
    const [, file, content] = write as unknown as [string, string, string];
    const results = messages.filter((m) => m.role === "toolResult").map((m) => m.text);
    if (results.length === 0) {
      firsts.get(content)?.resolve();
      await gates.get(content)?.promise;
      return call("bash", { command: `printf ${content} > ${file}` });
    }
    if (results.length === 1) return call("bash", { command: `cat ${file}` });
    if (results.length === 2) return call("report", { state: "ready", text: resultFor(content), evidence: `cat ${file} printed: ${results[1]}` });
    return say("done");
  });
  return {
    exec,
    release: (content: string) => gates.get(content)!.resolve(),
    whenFirstCalls: (names: readonly string[]) => withTimeout(Promise.all(names.map((n) => firsts.get(n)!.promise)), `first calls of ${names}`),
  };
}

const START_REPLY = "on it, I will report back here";
// The core's record of a new Ticket, written during create_ticket and landing after its tool result: where a scripted Main
// reads the new Thread from, since creating a Ticket posts nothing (prompts/main.md).
const CREATED = /^\[ticket \S+ created from \S+; its thread is (\S+)\]/;

const main = () =>
  scripted((messages) => {
    const last = messages.at(-1)!;
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
    const created = CREATED.exec(last.text);
    if (created) return call("reply", { threadKey: created[1]!, text: START_REPLY });
    const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
    if (trigger && WRITE.test(trigger.body)) return call("create_ticket", { triggerRef: trigger.ref, brief: trigger.body });
    return say("ok");
  });

async function startS3(contents: readonly string[]) {
  const work = await mkdtemp(join(dir, "run-"));
  const executors = gatedExecutors(contents);
  const { execFaux, config: models } = fauxModels(main(), executors.exec);
  const discord = createFakeDiscord();
  const telemetry = observedTelemetry();
  const bash = bashEntry(join(work, "home"));
  const executorConfig = { workRoot: join(work, "work"), agentHome: join(work, "home"), agentExtensions: bash.agentExtensions };
  const builtin = createBuiltinExecutor(executorConfig);
  // The real extension, observed: every submission key per Ticket, and the conversation handle for the seal probe.
  const conversations = new Map<string, ExecutorConversation>();
  const submissions = new Map<string, string[]>();
  const executor: ExecutorExtension = {
    ...builtin,
    async start(assignment, context) {
      const inner = context.conversation;
      if (!inner) return builtin.start(assignment, context);
      const keys = submissions.get(assignment.ticketId) ?? [];
      submissions.set(assignment.ticketId, keys);
      const conversation: ExecutorConversation = {
        submit(input, key) {
          keys.push(key);
          return inner.submit(input, key);
        },
      };
      conversations.set(assignment.ticketId, conversation);
      return builtin.start(assignment, { ...context, conversation });
    },
  };
  const messenger = createDiscordMessenger(
    { entry: SOURCE.entry, guildId: "guild-s3", channelId: CHANNEL_ID, getToken: async () => "discord-token-placeholder-s3" },
    discord,
  );
  let probe: PivotProbe | undefined;
  const storage = new MemoryStorage();
  const host = await startPivotHost({
    ...models,
    openStorage: async () => storage,
    telemetry,
    extensions: [
      { name: "@pivot/extension-messenger", facet: definePivotExtensionFacet(discordSurfaceOf(messenger), { entryId: messenger.name }) },
      { name: "test-executor", facet: definePivotExtensionFacet(executor, { entryId: executor.name, durable: builtinExecutorExtension(executorConfig) }) },
      bash.facet,
    ],
    executors: { test: { extension: builtin.name } },
    defaultExecutor: "test",
    messengers: [DISCORD_EXTENSION_NAME],
    testHooks: {
      onOpen(p) {
        probe = p;
      },
    },
  });
  assert.ok(probe, "the probe was handed over on open");
  return { host, discord, telemetry, execFaux, builtin, executorConfig, conversations, submissions, probe, ...executors };
}

const core = (host: PivotHost) => {
  const running = host.current();
  assert.ok(running, "Pivot is open");
  return running.core;
};
const texts = (discord: FakeDiscord, thread: string) => discord.botMessages(thread).map((m) => m.content);

async function ticketOf(host: PivotHost, triggerId: string): Promise<string> {
  const disposition = await core(host).read({ kind: "disposition", source: SOURCE, triggerId });
  assert.ok(disposition?.kind === "main-session" && disposition.started.length === 1, "one Ticket started from the ask");
  return disposition.started[0]!;
}

async function postAll(discord: FakeDiscord, asks: readonly { file: string; content: string }[]) {
  const posted = [];
  for (const ask of asks) posted.push(await discord.post(CHANNEL_ID, askFor(ask.file, ask.content)));
  return posted;
}

// Runs the asks to completion with every Executor held until all have started, then checks each Ticket in its own thread.
async function runAll(asks: readonly { file: string; content: string }[]) {
  const s3 = await startS3(asks.map((a) => a.content));
  const { host, discord, telemetry, execFaux, executorConfig, conversations } = s3;
  try {
    const posted = await postAll(discord, asks);
    await s3.whenFirstCalls(asks.map((a) => a.content));
    assert.equal((await core(host).read({ kind: "open-tickets" })).length, asks.length, "every Ticket is open at once");
    for (const ask of [...asks].reverse()) s3.release(ask.content);

    await telemetry.waitEnded("pivot.ticket", asks.length);
    await discord.waitUntil(() => posted.every((m) => texts(discord, m.id).length === 2), "Main's start line and a result in every thread");
    assert.equal(new Set(posted.map((m) => m.id)).size, asks.length, "one thread per ask");
    assert.equal(discord.threadCreates.length, asks.length);

    const ticketIds = new Set<string>();
    for (const [i, ask] of asks.entries()) {
      const thread = posted[i]!.id;
      const ticketId = await ticketOf(host, thread);
      ticketIds.add(ticketId);
      const posts = texts(discord, thread);
      assert.equal(posts[0], START_REPLY, `the thread opens with Main's own line, not a core acknowledgement; it holds ${JSON.stringify(posts)}`);
      assert.equal(posts[1], resultFor(ask.content), "the thread's result is its own");
      for (const other of asks) if (other !== ask) assert.ok(!posts.includes(resultFor(other.content)), "no other Ticket's result in this thread");

      const view = await core(host).read({ kind: "ticket", ticketId });
      assert.equal(view?.stage, "completed");
      assert.equal(view?.assignments, 1);
      assert.equal(view?.outcome?.text, resultFor(ask.content));
      assert.match(view?.outcome?.evidence ?? "", new RegExp(`printed: .*${ask.content}`, "s"), "the evidence prints its own content");
      assert.equal(await readFile(join(executorConfig.workRoot, ticketId, ask.file), "utf8"), ask.content, "the file is in its own work directory");

      const before = execFaux.state.callCount;
      const late = await (await conversations.get(ticketId)!.submit("one more thing", "late:1")).outcome;
      assert.equal(late.status, "unanswered", "the conversation is sealed");
      assert.equal(execFaux.state.callCount, before, "no model call after the seal");
    }
    assert.equal(ticketIds.size, asks.length, "one Ticket per ask");
    assert.deepEqual(await core(host).read({ kind: "open-tickets" }), []);
    assert.deepEqual(await s3.probe.pendingReceipts(), []);
  } finally {
    await host.close();
  }
  await host.done;
}

test("ES1: two Tickets write the same file name, each in its own work directory", OPTIONS, async () => {
  await runAll([
    { file: "same.txt", content: "one" },
    { file: "same.txt", content: "two" },
  ]);
});

test("ES2: aborting one Ticket stops its Executor and leaves the other running", OPTIONS, async () => {
  const s3 = await startS3(["one", "two"]);
  const { host, discord, telemetry, builtin, submissions, probe } = s3;
  try {
    const [a, b] = await postAll(discord, [
      { file: "a.txt", content: "one" },
      { file: "b.txt", content: "two" },
    ]);
    await s3.whenFirstCalls(["one", "two"]);
    await discord.waitUntil(
      () => texts(discord, a!.id).length === 1 && texts(discord, b!.id).length === 1,
      "Main's start line in both threads",
    );
    const ticketA = await ticketOf(host, a!.id);
    const ticketB = await ticketOf(host, b!.id);
    assert.deepEqual(submissions.get(ticketA), ["assign:1"]);

    await probe.abortTicket(ticketA);
    const keysAtAbort = [...(submissions.get(ticketA) ?? [])];
    s3.release("one");
    assert.equal((await core(host).read({ kind: "ticket", ticketId: ticketB }))?.stage, "open", "the other Ticket is still open after the abort");
    s3.release("two");

    await telemetry.waitEnded("pivot.ticket", 2);
    await discord.waitUntil(() => texts(discord, b!.id).length === 2, "the other Ticket's result");
    await withTimeout(builtin.whenIdle(), "the executor extension to go idle");

    assert.equal((await core(host).read({ kind: "ticket", ticketId: ticketA }))?.stage, "stopped");
    assert.deepEqual(submissions.get(ticketA), keysAtAbort, "no nudge or further submit to the aborted Ticket's conversation");
    const postsA = texts(discord, a!.id);
    assert.deepEqual(postsA, [START_REPLY], `the aborted Ticket's thread holds only Main's start line; it holds ${JSON.stringify(postsA)}`);

    const postsB = texts(discord, b!.id);
    assert.deepEqual(postsB, [START_REPLY, resultFor("two")], `Main's start line, then the result; thread holds ${JSON.stringify(postsB)}`);
    assert.equal((await core(host).read({ kind: "ticket", ticketId: ticketB }))?.stage, "completed");
    const outcomes = telemetry.inner
      .getSpans()
      .filter((span) => span.name === "pivot.ticket")
      .map((span) => `${span.attributes.ticketId}:${span.attributes.outcome}`)
      .sort();
    assert.deepEqual(outcomes, [`${ticketA}:aborted`, `${ticketB}:completed`].sort());
    assert.deepEqual(await core(host).read({ kind: "open-tickets" }), []);
    assert.deepEqual(await probe.pendingReceipts(), []);
  } finally {
    await host.close();
  }
  await host.done;
});

test("ES3: five Tickets at once, five threads, five work directories", OPTIONS, async () => {
  await runAll(["a", "b", "c", "d", "e"].map((n) => ({ file: `${n}.txt`, content: `${n}${n}` })));
});
