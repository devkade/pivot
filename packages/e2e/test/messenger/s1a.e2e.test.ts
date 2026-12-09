// S1a end to end: hand over one piece of work in a Discord channel and get the result (contract section 5, lane L5).
// Real host assembly, real core, real Discord messenger on a fake transport, the built-in Executor with a real
// shell in a temp directory, faux models. Every wait is on an exact event with a bounded timeout.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { startPivotHost, type PivotHost, type RunPivotOptions } from "@pivot/host";
import { createDiscordMessenger, discordSurfaceOf, DISCORD_EXTENSION_NAME } from "@pivot/extension-messenger";
import { builtinExecutorExtension, createBuiltinExecutor } from "@pivot/core";
import { bashEntry } from "../bash-tool.ts";
import { entryId, threadKey, type ExecutorConversation, type ExecutorExtension } from "@pivot/extension-api";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { CHANNEL_ID, createFakeDiscord, type FakeDiscord } from "./discord-fake.ts";
import { withTimeout } from "../kit.ts";
import { call, deferred, fauxModels, observedTelemetry, openedIn, parseReport, parseTrigger, say, scripted, type Msg } from "../kit.ts";

const SOURCE = { entry: entryId(DISCORD_EXTENSION_NAME) };
const TOKEN_PLACEHOLDER = "discord-token-placeholder-e2e";
const SECRET = "pivot-e2e-secret-value";
const ASK = "Write hello.txt containing hi and tell me when done.";
const RESULT = "hello.txt written";
const OPTIONS = { timeout: 120_000 };

let dir: string;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "pivot-e2e-"));
  // Planted before any Executor shell runs (step 8): neither may reach a shell.
  process.env.PIVOT_E2E_SECRET = SECRET;
  process.env.PIVOT_E2E_DISCORD_TOKEN = TOKEN_PLACEHOLDER;
});
after(async () => {
  delete process.env.PIVOT_E2E_SECRET;
  delete process.env.PIVOT_E2E_DISCORD_TOKEN;
  await rm(dir, { recursive: true, force: true });
});

// The Main Session: hands work over, answers quick questions directly, relays Reports with reply.
function mainScript(hold: { seen: () => void; gate: Promise<void> }) {
  return scripted(async (messages) => {
    const last = messages.at(-1)!;
    // create_ticket's result names the new thread: Main says its one start line there. The core posts nothing.
    const opened = openedIn(last);
    if (opened) return call("reply", { threadKey: opened.thread, text: START_LINE });
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
    const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
    if (!trigger) return say("ok");
    if (/Write|environment/.test(trigger.body)) return call("create_ticket", { triggerRef: trigger.ref, brief: trigger.body });
    if (trigger.body.includes("quick question")) return call("reply", { threadKey: trigger.thread, text: `answer for ${trigger.thread}` });
    if (trigger.body.includes("hold on")) {
      hold.seen();
      await hold.gate;
    }
    return say("noted");
  });
}

// The Executor model: per Ticket (told apart by its brief), a fixed sequence of tool calls.
function execScript(firstCall: Promise<void>) {
  return scripted(async (messages) => {
    const brief = messages.find((m) => m.role === "user")?.text ?? "";
    const results = messages.filter((m) => m.role === "toolResult").map((m: Msg) => m.text);
    if (brief.includes("hello.txt")) {
      if (results.length === 0) {
        await firstCall;
        return call("bash", { command: "printf hi > hello.txt" });
      }
      if (results.length === 1) return call("bash", { command: "cat hello.txt" });
      if (results.length === 2) return call("report", { state: "ready", text: RESULT, evidence: `cat hello.txt printed: ${results[1]}` });
      return say("done");
    }
    if (brief.includes("environment")) {
      if (results.length === 0) return call("bash", { command: "env" });
      if (results.length === 1) return call("report", { state: "ready", text: "environment listed", evidence: results[0]! });
      return say("done");
    }
    return say("nothing to do");
  });
}

interface Setup {
  readonly openStorage: () => Promise<Storage>;
  readonly loop?: RunPivotOptions;
  readonly execGate?: Promise<void>;
}

async function startE2E(setup: Setup) {
  const work = await mkdtemp(join(dir, "run-"));
  const hold = deferred();
  const holdGate = deferred();
  const main = mainScript({ seen: hold.resolve, gate: holdGate.promise });
  const exec = execScript(setup.execGate ?? Promise.resolve());
  const { execFaux, config: models } = fauxModels(main, exec);
  const discord = createFakeDiscord();
  const telemetry = observedTelemetry();
  const bash = bashEntry(join(work, "home"));
  const executorConfig = { workRoot: join(work, "work"), agentHome: join(work, "home"), agentExtensions: bash.agentExtensions };
  const builtin = createBuiltinExecutor(executorConfig);
  // The real extension, observed: the test keeps each Ticket's conversation handle to prove the seal (step 5).
  const conversations = new Map<string, ExecutorConversation>();
  const executor: ExecutorExtension = {
    ...builtin,
    async start(assignment, context) {
      if (context.conversation) conversations.set(assignment.ticketId, context.conversation);
      return builtin.start(assignment, context);
    },
  };
  const messenger = createDiscordMessenger(
    { entry: SOURCE.entry, guildId: "guild-e2e", channelId: CHANNEL_ID, getToken: async () => TOKEN_PLACEHOLDER },
    discord,
  );
  const host = await startPivotHost({
    ...models,
    openStorage: setup.openStorage,
    telemetry,
    extensions: [
      { name: "@pivot/extension-messenger", facet: definePivotExtensionFacet(discordSurfaceOf(messenger), { entryId: messenger.name }) },
      { name: "test-executor", facet: definePivotExtensionFacet(executor, { entryId: executor.name, durable: builtinExecutorExtension() }) },
      bash.facet,
    ],
    executors: { test: { extension: builtin.name } },
    defaultExecutor: "test",
    messengers: [DISCORD_EXTENSION_NAME],
    ...(setup.loop ? { loop: setup.loop } : {}),
  });
  return { host, main, execFaux, discord, telemetry, conversations, executorConfig, hold, holdGate };
}

const core = (host: PivotHost) => {
  const running = host.current();
  assert.ok(running, "Pivot is open");
  return running.core;
};
// What Main says in a new Ticket's thread: a fixed test string, matched exactly.
const START_LINE = "started on it";
const starts = (discord: FakeDiscord, thread: string) => discord.botMessages(thread).filter((m) => m.content === START_LINE);

test("S1a: a piece of work handed over in Discord comes back as a result, exactly once", OPTIONS, async () => {
  // 1. Start Pivot: fake Discord transport, built-in Executor in a temp work root, faux models, MemoryStorage.
  const execGate = deferred();
  const storage = new MemoryStorage();
  const pivot = await startE2E({ openStorage: async () => storage, execGate: execGate.promise });
  const { host, main, execFaux, discord, telemetry, conversations, executorConfig } = pivot;
  try {
    // 2. A person posts an addressed top-level message.
    const ask = await discord.post(CHANNEL_ID, ASK);
    const thread = ask.id; // the fake opens a thread under the message's own id, as Discord does

    // 3. Main calls create_ticket, then says its start line in the new thread: one Ticket, one thread from that message,
    // and the thread's only message is Main's own reply. The core writes nothing there.
    await discord.waitUntil(() => starts(discord, thread).length > 0, "Main's start line");
    const open = await core(host).read({ kind: "open-tickets" });
    assert.equal(open.length, 1, "exactly one Ticket is open");
    const ticketId = open[0]!.ticketId;
    const disposition = await core(host).read({ kind: "disposition", source: SOURCE, triggerId: ask.id });
    assert.equal(disposition?.kind, "main-session");
    assert.ok(disposition?.kind === "main-session" && disposition.started.includes(ticketId), "the ticketId is in started");
    assert.deepEqual(discord.threadCreates, [{ channelId: CHANNEL_ID, messageId: ask.id }], "one thread opened from that message");
    assert.deepEqual(discord.botMessages(thread).map((m) => m.content), [START_LINE], "the thread holds exactly one message, Main's own");
    assert.equal(open[0]!.startThread, `discord:${thread}`);

    // 4. The Executor writes the file, checks it, reports ready.
    execGate.resolve();
    await telemetry.waitEnded("pivot.ticket");
    assert.equal(await readFile(join(executorConfig.workRoot, ticketId, "hello.txt"), "utf8"), "hi");
    const done = await core(host).read({ kind: "ticket", ticketId });
    assert.equal(done?.stage, "completed");
    assert.equal(done?.outcome?.text, RESULT);
    assert.equal(done?.latestReport?.text, RESULT);
    assert.equal(done?.outcome?.evidence, done?.latestReport?.evidence);
    assert.match(done?.outcome?.evidence ?? "", /cat hello\.txt printed: .*hi/s);

    // 5. The conversation is sealed: a further submit is refused and makes no model call.
    const callsBefore = execFaux.state.callCount;
    const late = await (await conversations.get(ticketId)!.submit("one more thing", "late:1")).outcome;
    assert.equal(late.status, "unanswered", "a sealed conversation does not answer");
    assert.equal(late.reported, false);
    assert.equal(execFaux.state.callCount, callsBefore, "no model call after the seal");

    // 6. Main relays the Report with reply into the Ticket thread: the result once, Receipt sent. Main's start line was the
    // first send, so the result is the second.
    await telemetry.waitEnded("pivot.outbox.send", 2);
    const posted = discord.botMessages(thread);
    assert.equal(posted.at(-1)?.content, RESULT);
    assert.equal(posted.filter((m) => m.content === RESULT).length, 1, "the result is posted exactly once");
    const replied = main.calls.map((c) => /^message (r_\w+) is (\w+)/.exec(c.text)).findLast((m) => m !== null);
    assert.ok(replied, "the reply tool returned a Receipt");
    assert.equal((await core(host).read({ kind: "receipt", messageId: replied[1]! }))?.status, "sent");
    // Nothing in the thread was written by the core: Main's start line and the relayed result are its only posts.
    assert.deepEqual(posted.map((m) => m.content), [START_LINE, RESULT], "the thread holds Main's start line and the result, nothing else");

    // 7. Idempotent repeats: reconnect catch-up replays the Trigger, and createTicket runs again.
    const mainCalls = main.calls.length;
    await discord.replay(ask);
    const again = await core(host).createTicket({ source: SOURCE, triggerId: ask.id, brief: ASK });
    assert.deepEqual(again, { ticketId, created: false, startThread: threadKey(`discord:${thread}`) });
    assert.equal(discord.threadCreates.length, 1, "still one thread");
    assert.equal(starts(discord, thread).length, 1, "still one start line: a repeat posts nothing");
    assert.deepEqual(await core(host).read({ kind: "disposition", source: SOURCE, triggerId: ask.id }), disposition, "Disposition unchanged");
    assert.equal(main.calls.length, mainCalls, "the duplicate started no Main turn");
    assert.deepEqual(await core(host).read({ kind: "open-tickets" }), [], "no second Ticket");

    // 8. Shell filter: a second Ticket's Executor runs env; the planted secret and the token placeholder are absent.
    const envAsk = await discord.post(CHANNEL_ID, "Show me your shell environment please.");
    await telemetry.waitEnded("pivot.ticket", 2);
    const envTicket = (await core(host).read({ kind: "thread", threadKey: threadKey(`discord:${envAsk.id}`) }))?.tickets[0];
    assert.ok(envTicket && envTicket !== ticketId, "a second Ticket");
    const envOutput = (await core(host).read({ kind: "ticket", ticketId: envTicket }))?.outcome?.evidence ?? "";
    assert.ok(envOutput.includes(`HOME=${executorConfig.agentHome}`), "the env output was captured, HOME is the agent's");
    for (const leaked of ["PIVOT_E2E_SECRET", SECRET, "PIVOT_E2E_DISCORD_TOKEN", TOKEN_PLACEHOLDER]) {
      assert.ok(!envOutput.includes(leaked), `the shell environment lacks ${leaked === SECRET || leaked === TOKEN_PLACEHOLDER ? "a planted value" : leaked}`);
    }
    await telemetry.waitEnded("pivot.outbox.send", 4);

    // 9. Non-blocking: while a Main response is held, two Triggers from two threads are received; each gets its reply.
    discord.addThread("201", CHANNEL_ID);
    discord.addThread("202", CHANNEL_ID);
    await discord.post(CHANNEL_ID, "hold on a second");
    await withTimeout(pivot.hold.promise, "the held Main turn");
    let released = false;
    await discord.post("201", "quick question from thread A");
    await discord.post("202", "quick question from thread B");
    assert.equal(released, false, "both receive calls resolved while the Main turn was held");
    released = true;
    pivot.holdGate.resolve();
    await discord.waitUntil(
      () => discord.botMessages("201").length === 1 && discord.botMessages("202").length === 1,
      "a reply in each thread",
    );
    assert.equal(discord.botMessages("201")[0]!.content, "answer for discord:201");
    assert.equal(discord.botMessages("202")[0]!.content, "answer for discord:202");

    // 10. Health: the messenger connection entry follows the transport.
    const connection = async () => (await core(host).read({ kind: "health" })).find((e) => e.key.endsWith("/connection"))?.status;
    assert.equal(await connection(), "ok");
    discord.setConnection(false);
    assert.notEqual(await connection(), "ok");
    discord.setConnection(true);
    assert.equal(await connection(), "ok");

    // 11. Telemetry saw the core's spans.
    const names = new Set(telemetry.inner.getSpans().map((span) => span.name));
    for (const name of ["pivot.receive", "pivot.route", "pivot.ticket", "pivot.outbox.send"]) assert.ok(names.has(name), `${name} recorded`);
  } finally {
    await host.close();
  }
  await host.done;
});

// The S0 E3 proxy: commits fail (and are dropped) while the predicate matches.
function failing(inner: Storage, shouldFail: (batches: unknown) => boolean): Storage {
  return new Proxy(inner, {
    get(target, key) {
      if (key === "commit") {
        return async (...args: Parameters<Storage["commit"]>) => {
          if (shouldFail(args[0])) throw Object.assign(new Error("disk I/O error (injected)"), { code: "SQLITE_IOERR" });
          return target.commit(...args);
        };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

test("S1a step 12: a failed storage session reopens, and replaying the Trigger makes no second Ticket or ack", OPTIONS, async () => {
  const path = join(dir, "pivot.sqlite");
  let armed = false;
  const failed = deferred<unknown>();
  const reopened = deferred();
  const pivot = await startE2E({
    openStorage: async () => failing(await openNodeSqliteStorage(path), (batches) => armed && JSON.stringify(batches).includes("second message")),
    loop: {
      sleep: async () => {},
      onFailure: (error) => failed.resolve(error),
      onOpen: (_running, attempt) => {
        if (attempt === 2) reopened.resolve();
      },
    },
  });
  const { host, main, discord, telemetry } = pivot;
  try {
    const ask = await discord.post(CHANNEL_ID, ASK);
    await telemetry.waitEnded("pivot.ticket");
    await telemetry.waitEnded("pivot.outbox.send", 2);
    const [ticket] = (await core(host).read({ kind: "thread", threadKey: threadKey(`discord:${ask.id}`) }))?.tickets ?? [];
    assert.ok(ticket);

    armed = true;
    await discord.post(CHANNEL_ID, "second message");
    await withTimeout(failed.promise, "the session to end failed");
    armed = false;
    await withTimeout(reopened.promise, "the reopen");
    // The reopen's catch-up delivers the second message; wait for that turn so the replay's count is measured after it.
    await withTimeout(
      (async () => {
        for (;;) {
          if (main.calls.some((seen) => seen.text.includes("second message"))) return;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      })(),
      "the catch-up of the second message",
    );

    const mainCalls = main.calls.length;
    await discord.replay(ask);
    const again = await core(host).createTicket({ source: SOURCE, triggerId: ask.id, brief: ASK });
    assert.equal(again.ticketId, ticket);
    assert.equal(again.created, false);
    assert.equal(discord.threadCreates.length, 1, "no second thread");
    assert.equal(starts(discord, ask.id).length, 1, "no second start line");
    assert.equal((await core(host).read({ kind: "ticket", ticketId: ticket }))?.stage, "completed");
    assert.deepEqual(await core(host).read({ kind: "open-tickets" }), [], "no duplicate Ticket");
    assert.equal(main.calls.length, mainCalls, "the replay started no Main turn");
  } finally {
    await host.close();
  }
  await host.done;
});
