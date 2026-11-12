// The process the SIGKILL tests kill. It runs the real host assembly on SQLite, the real Discord messenger on the
// persistent fake transport, the built-in Executor and faux models. A kill is process.kill(SIGKILL) at an exact
// program point (a core failpoint, a model call, or a point of the person's script), never at a time.
//
//   node child.ts --dir <dir> --phase run|recover --scenario <name> [--tag <label>] [--restart-limit <n>] [--hold-exec]
//   env PIVOT_KILL_AT=<failpoint>#<hit> | main.call:<n> | exec.call:<n> | quiescent | after-abort
//
// Exit codes: 0 reached quiescence and closed gracefully; 3 reached quiescence but the armed kill point was never hit; 1 error.
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import { startPivotHost, type PivotProbe, type PivotTestHooks } from "@pivot/host";
import { createDiscordMessenger, discordSurfaceOf, DISCORD_EXTENSION_NAME } from "@pivot/extension-messenger";
import { builtinExecutorExtension, createBuiltinExecutor } from "@pivot/core";
import { bashEntry } from "../bash-tool.ts";
import { threadKey, type ExecutorContext, type ExecutorExtension } from "@pivot/extension-api";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { appendAttentionEvent, readAttentionEvents, type AttentionResult } from "../attention/events.ts";
import { appendCompactionEvent, type CompactionResult } from "../compaction/events.ts";
import { parseCards } from "../follow/cards.ts";
import { appendFollowEvent, type FollowResult } from "../follow/events.ts";
import { appendStopEvent, type StopEventInput, type StopResult } from "../stop/events.ts";
import { fauxModels, observedTelemetry, parseReport, parseTrigger, scripted, type Msg } from "../kit.ts";
import { appendEvent, callsPath, discordPath, readEvents, resultPath, type ChildResult, type EventInput, type TicketResult } from "./events.ts";
import { BOT_ID, CHANNEL_ID, createPersistentDiscord, PERSON_ID, type DiscordCall } from "./discord-persistent.ts";
import {
  ANSWER_TEXT,
  ASK_QUESTION,
  attentionExecRouter,
  attentionMainRouter,
  againFor,
  BLOCKED_TEXT,
  COMPACT_ASKS,
  COMPACT_C,
  COMPACT_CONTEXT_WINDOW,
  compactExecRouter,
  compactMainRouter,
  FILLER_AFTER,
  FILLER_PAD,
  FILLER_TURN,
  fillerReplyFor,
  OLD_TEXT,
  STATUS_TEXT,
  execRouter,
  explainFor,
  faultReplyFor,
  followAckFor,
  followExecRouter,
  FOLLOW_TEXT,
  followMainRouter,
  GUILD_ID,
  isAnswerMessage,
  isFollowMessage,
  linkTextFor,
  mainRouter,
  questionFor,
  RELAY_QUESTION,
  resultFor,
  SCENARIOS,
  SOURCE,
  WORLD,
  WRITE_ASK,
  FAILED_TEXT,
  isRetryMessage,
  isStopMessage,
  retryExecRouter,
  RETRY_TEXT,
  stopConfirmFor,
  stopExecRouter,
  stopMainRouter,
  STOP_TEXT,
  type Scenario,
} from "./scenarios.ts";

const { values } = parseArgs({
  options: {
    dir: { type: "string" },
    phase: { type: "string" },
    scenario: { type: "string" },
    tag: { type: "string" },
    "restart-limit": { type: "string" },
    "hold-exec": { type: "boolean" },
  },
});
const dir = values.dir ?? fail("--dir is required");
const phase = values.phase === "run" || values.phase === "recover" ? values.phase : fail("--phase must be run or recover");
const scenario: Scenario = SCENARIOS[values.scenario ?? ""] ?? fail(`unknown scenario ${values.scenario}`);
const tag = values.tag ?? phase;
const holdExec = values["hold-exec"] === true || scenario.holdExec === true;
const restartLimit = values["restart-limit"] !== undefined ? Number(values["restart-limit"]) : undefined;

function fail(message: string): never {
  console.error(`child: ${message}`);
  process.exit(1);
}

type KillSpec =
  | { readonly kind: "failpoint"; readonly name: string; readonly hit: number }
  | { readonly kind: "model"; readonly model: "main" | "exec"; readonly n: number }
  | { readonly kind: "play"; readonly at: "quiescent" | "after-abort" | "compacted" };

function parseKill(text: string | undefined): KillSpec | undefined {
  if (!text) return undefined;
  if (text === "quiescent" || text === "after-abort" || text === "compacted") return { kind: "play", at: text };
  const model = /^(main|exec)\.call:(\d+)$/.exec(text);
  if (model) return { kind: "model", model: model[1] as "main" | "exec", n: Number(model[2]) };
  const failpoint = /^([a-z.-]+)#(\d+)$/.exec(text);
  if (failpoint) return { kind: "failpoint", name: failpoint[1]!, hit: Number(failpoint[2]) };
  return fail(`bad PIVOT_KILL_AT ${text}`);
}
const killText = process.env.PIVOT_KILL_AT || undefined;
const kill = parseKill(killText);

const record = (event: EventInput): void => appendEvent(dir, tag, event);
const stopLog = scenario.stop !== undefined || scenario.retry === true;
const recordStop = (event: StopEventInput): void => {
  if (stopLog) appendStopEvent(dir, tag, event);
};
record({ t: "process-start", phase, killAt: killText ?? null });

// The event is on disk before the signal, and nothing after the kill point runs while the signal is delivered.
function killSelf(at: string): Promise<never> {
  record({ t: "kill", at });
  process.kill(process.pid, "SIGKILL");
  return new Promise<never>(() => {});
}

let version = 0;
let wake: (() => void) | undefined;
const poke = (): void => {
  version += 1;
  wake?.();
};

async function until(check: () => Promise<boolean>, what: string, ms = 90_000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    const seen = version;
    if (await check()) return;
    if (version !== seen) continue;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((resolve, reject) => {
      wake = resolve;
      timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), Math.max(1, deadline - Date.now()));
    }).finally(() => clearTimeout(timer));
    wake = undefined;
  }
}

// Set once the host is open: a failpoint during startup (Recovery) runs before `core` and the probe exist.
let attentionReady = false;

// S5: the Ticket's status and open questions as the core reads them at a program point, appended to the attention log.
async function recordStatus(at: string): Promise<void> {
  if (!scenario.attention || !attentionReady) return;
  const [ask] = writeAsks();
  const ticketId = ask ? await startedTicket(ask.id) : undefined;
  if (ticketId === undefined) return;
  const view = await core().read({ kind: "ticket", ticketId });
  if (view) {
    appendAttentionEvent(dir, tag, { t: "status", at, status: view.status, questions: view.questions.map((q) => ({ id: q.id, blocking: q.blocking })) });
  }
}

const discord = createPersistentDiscord(discordPath(dir), {
  onChange: poke,
  onCall: (call: DiscordCall) => appendFileSync(callsPath(dir), `${JSON.stringify({ tag, ...call })}\n`),
});

let mainCalls = 0;
let execCalls = 0;
const mainSeen = new Set<string>();

const refsOf = (messages: readonly Msg[]) => ({
  triggers: messages.flatMap((m) => (m.role === "user" ? [parseTrigger(m.text)?.ref ?? ""] : [])).filter((ref) => ref !== ""),
  reports: messages.flatMap((m) => (m.role === "user" ? [parseReport(m.text)?.ticketId ?? ""] : [])).filter((id) => id !== ""),
});

const main = scripted(async (messages): Promise<AssistantMessage> => {
  const n = (mainCalls += 1);
  const { triggers, reports } = refsOf(messages);
  for (const ref of triggers) mainSeen.add(ref.slice(ref.lastIndexOf(":") + 1));
  const last = messages.at(-1)!;
  record({ t: "main.call", n, triggers, reports, toolResult: last.role === "toolResult" ? last.text : null });
  const relay = scenario.attention && last.role === "user" ? parseReport(last.text) : undefined;
  if (relay) {
    appendAttentionEvent(dir, tag, {
      t: "relay",
      ticketId: relay.ticketId,
      status: /^status: (\S+)$/m.exec(last.text)?.[1] ?? "none",
      opened: [...last.text.matchAll(RELAY_QUESTION)].map((found) => found[1]!),
    });
  }
  const shown = last.role === "user" ? parseTrigger(last.text) : undefined;
  if (shown) {
    recordStop({ t: "cards", ref: shown.ref, cards: parseCards(shown.body).map((c) => ({ ticketId: c.ticketId, stage: c.stage, delivery: c.delivery })) });
  }
  await recordStatus(`main.call:${n}`);
  poke();
  if (kill?.kind === "model" && kill.model === "main" && kill.n === n) await killSelf(`main.call:${n}`);
  if (stopLog) return stopMainRouter(messages);
  if (scenario.attention) return attentionMainRouter(messages);
  if (scenario.compact) return compactMainRouter(messages);
  return scenario.follow ? followMainRouter(messages) : mainRouter(messages);
});

let heldCalled = false;
let releaseGate!: () => void;
const gateReleased = new Promise<void>((resolve) => {
  releaseGate = resolve;
});
const heldGate = {
  held: () => {
    heldCalled = true;
    poke();
  },
  released: gateReleased,
};
const execScript = scenario.compact
  ? compactExecRouter
  : scenario.stop
  ? stopExecRouter(scenario.stop, heldGate)
  : scenario.retry
    ? retryExecRouter()
    : scenario.attention
  ? attentionExecRouter(scenario.attention, () => appendAttentionEvent(dir, tag, { t: "exec.idle" }))
  : scenario.followExec
    ? followExecRouter(scenario.play === "follow-live" && phase === "run" ? heldGate : undefined)
    : execRouter(scenario, holdExec, phase, heldGate.held);
const exec = scripted(async (messages, signal): Promise<AssistantMessage> => {
  const n = (execCalls += 1);
  record({ t: "exec.call", n, users: messages.filter((m) => m.role === "user").length, results: messages.filter((m) => m.role === "toolResult").length });
  recordStop({
    t: "model-call",
    n,
    file: WRITE_ASK.exec(messages.find((m) => m.role === "user")?.text ?? "")?.[1] ?? null,
    users: messages.filter((m) => m.role === "user").length,
  });
  if (scenario.follow || scenario.attention) appendFollowEvent(dir, tag, { t: "exec.users", n, users: messages.filter((m) => m.role === "user").map((m) => m.text) });
  await recordStatus(`exec.call:${n}`);
  poke();
  if (kill?.kind === "model" && kill.model === "exec" && kill.n === n) await killSelf(`exec.call:${n}`);
  return execScript(messages, signal);
});
// S8: the compact scenario's Main has a small context window (Durable's default policy applies; the host passes none).
function compactModels() {
  const registry = createModels();
  const mainFaux = fauxProvider({ provider: "faux-main", api: "faux-main", models: [{ id: "main-1", contextWindow: COMPACT_CONTEXT_WINDOW, maxTokens: 512 }] });
  const execFaux = fauxProvider({ provider: "faux-exec", api: "faux-exec", models: [{ id: "exec-1" }] });
  registry.setProvider(mainFaux.provider);
  registry.setProvider(execFaux.provider);
  mainFaux.setResponses(Array.from({ length: 300 }, () => main.factory));
  execFaux.setResponses(Array.from({ length: 300 }, () => exec.factory));
  return { models: registry, mainModel: { provider: "faux-main", modelId: "main-1" }, executorModel: { provider: "faux-exec", modelId: "exec-1" } };
}
const models = scenario.compact ? compactModels() : fauxModels(main, exec).config;

const base = observedTelemetry();
const endedSpans = new Map<string, number>();
const telemetry: TelemetryContext = {
  get metrics() {
    return base.metrics;
  },
  get propagation() {
    return base.propagation;
  },
  startSpan(options, callback) {
    return base.startSpan(options, async (span) => {
      try {
        return await callback(span);
      } finally {
        endedSpans.set(options.name, (endedSpans.get(options.name) ?? 0) + 1);
        poke();
      }
    });
  },
};

const settleHold = scenario.play === "follow-wait";
let settleHeld = false;
let releaseSettle!: () => void;
const settleReleased = new Promise<void>((resolve) => {
  releaseSettle = resolve;
});

let probe: PivotProbe | undefined;
let receiveFailed = false;
const testHooks: PivotTestHooks = {
  async failpoint(name, hit) {
    record({ t: "failpoint", name, hit });
    recordStop({ t: "failpoint", name, hit });
    poke();
    if (scenario.receiveFailsOnce && name === "receive.before-commit" && !receiveFailed) {
      receiveFailed = true;
      throw new Error("injected receive failure");
    }
    if (name === "deliver.after-handoff") releaseGate();
    if (name === "report.after-commit" || name === "report.after-attention-commit" || name === "deliver.after-commit") await recordStatus(name);
    if (settleHold && phase === "run") {
      if (name === "settle.before-seal" && hit === 1) {
        settleHeld = true;
        poke();
        await settleReleased;
      }
      // Releases the held seal only after deliver's first commit is queued: the hook returns, the microtasks that issue
      // that commit drain, and this later commit of the single writer completes after it.
      if (name === "deliver.before-commit" && hit === 1) {
        const [ask] = writeAsks();
        const ticketId = ask ? await startedTicket(ask.id) : undefined;
        if (ticketId === undefined) throw new Error("no Ticket to release the held seal for");
        setImmediate(() => void theProbe().periods(ticketId).then(releaseSettle));
      }
    }
    if (kill?.kind === "failpoint" && kill.name === name && kill.hit === hit) await killSelf(`${name}#${hit}`);
  },
  onOpen(p) {
    probe = p;
  },
};

// Counts the runs the extension submitted and the runs that ended, so quiescence can tell an Executor that is still going from
// one that has ended its run and waits for the person.
let runsSubmitted = 0;
let runsEnded = 0;
function tracked(context: ExecutorContext): ExecutorContext {
  const conversation = context.conversation;
  if (!conversation) return context;
  const ended = (): void => {
    runsEnded += 1;
    poke();
  };
  return {
    ...context,
    conversation: {
      async submit(input, key, options) {
        const run = await conversation.submit(input, key, options);
        runsSubmitted += 1;
        void run.outcome.then(ended, ended);
        return run;
      },
    },
  };
}

const bash = bashEntry(join(dir, "home"));
const executorConfig = { workRoot: join(dir, "work"), agentHome: join(dir, "home"), agentExtensions: bash.agentExtensions };
const builtin = createBuiltinExecutor(executorConfig);
const executor: ExecutorExtension = {
  ...builtin,
  async start(assignment, context) {
    record({ t: "extension.start", ticketId: assignment.ticketId });
    appendFollowEvent(dir, tag, {
      t: "start",
      ticketId: assignment.ticketId,
      reason: assignment.reason,
      number: assignment.number,
      sealed: await probe!.sealed(assignment.ticketId),
    });
    recordStop({ t: "start", ticketId: assignment.ticketId, number: assignment.number, reason: assignment.reason });
    const started = await builtin.start(assignment, tracked(context));
    if (scenario.extensionReports) {
      const file = WRITE_ASK.exec(assignment.brief)?.[1] ?? "unknown";
      void context.core
        .report({ ticketId: assignment.ticketId, state: "ready", text: resultFor(file), evidence: "reported by the extension" })
        .catch((error: unknown) => console.error("child: extension report failed", error));
    }
    return started;
  },
  async deliver(ticketId, input, context, delivery) {
    appendFollowEvent(dir, tag, { t: "deliver", ticketId, key: delivery.key });
    recordStop({ t: "deliver", ticketId, key: delivery.key });
    return builtin.deliver(ticketId, input, tracked(context), delivery);
  },
};

// A rejected receive marks its thread behind and asks for a retry; this scenario releases the retry by hand so the
// order of the two notes is decided by the script, not by a timer.
const retries: (() => void)[] = [];
const messenger = createDiscordMessenger(
  {
    entry: SOURCE.entry,
    guildId: GUILD_ID,
    channelId: CHANNEL_ID,
    getToken: async () => "discord-token-placeholder-kill",
    nonceWindowMs: discord.state().nonceWindowMs,
    ...(scenario.receiveFailsOnce ? { catchUp: { schedule: (fn: () => void) => void retries.push(fn) } } : {}),
  },
  discord,
);

const host = await startPivotHost({
  ...models,
  openStorage: () => openNodeSqliteStorage(join(dir, "pivot.sqlite")),
  telemetry,
  extensions: [
    { name: "@pivot/extension-messenger", facet: definePivotExtensionFacet(discordSurfaceOf(messenger), { entryId: messenger.name }) },
    { name: "test-executor", facet: definePivotExtensionFacet(executor, { entryId: executor.name, durable: builtinExecutorExtension(executorConfig) }) },
    bash.facet,
  ],
  executors: { test: { extension: builtin.name } },
  defaultExecutor: "test",
  messengers: [DISCORD_EXTENSION_NAME],
  testHooks,
  ...(restartLimit !== undefined ? { restartLimit } : {}),
  loop: { onFailure: (error, attempt) => console.error(`child: session failed on attempt ${attempt}`, error instanceof Error ? error.message : error) },
});

const core = () => {
  const running = host.current();
  if (!running) throw new Error("Pivot is not open");
  return running.core;
};
const theProbe = (): PivotProbe => probe ?? fail("no probe: onOpen did not run");

record({ t: "ready" });
attentionReady = true;
console.log("ready");

const personMessages = () => discord.messages(CHANNEL_ID).filter((m) => m.author.id === PERSON_ID);
const writeAsks = () => personMessages().filter((m) => WRITE_ASK.test(m.content));
const threadBotTexts = (id: string): string[] | undefined => discord.state().channels[id]?.messages.filter((m) => m.author.id === BOT_ID).map((m) => m.content);

async function startedTicket(triggerId: string): Promise<string | undefined> {
  const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId });
  return disposition?.kind === "main-session" ? disposition.started[0] : undefined;
}

// The seal commits just before settle.after-seal fires, and the event is on disk before any kill there, so the count
// over every process is how many Tickets are sealed for good.
const sealedTickets = (): number => readEvents(dir).filter((e) => e.t === "failpoint" && e.name === "settle.after-seal").length;

async function ticketsDone(): Promise<boolean> {
  const asks = writeAsks();
  if (asks.length === 0 || sealedTickets() < asks.length) return false;
  for (const ask of asks) {
    const ticketId = await startedTicket(ask.id);
    if (ticketId === undefined) return false;
    if ((await core().read({ kind: "ticket", ticketId }))?.stage !== "completed") return false;
    if ((await core().read({ kind: "receipt", messageId: `ack:${ticketId}` }))?.status !== "sent") return false;
    const file = WRITE_ASK.exec(ask.content)![1]!;
    if (!threadBotTexts(ask.id)?.includes(resultFor(file))) return false;
  }
  return (await theProbe().pendingReceipts()).length === 0;
}

async function faultsDone(): Promise<boolean> {
  const asks = writeAsks();
  if (asks.length === 0) return false;
  for (const ask of asks) {
    const ticketId = await startedTicket(ask.id);
    if (ticketId === undefined || !threadBotTexts(ask.id)?.includes(faultReplyFor(ticketId))) return false;
  }
  return (await theProbe().pendingReceipts()).length === 0;
}

// What Main has been shown in any process: a recover that has nothing left to relay makes no Main call of its own.
const mainSeenEver = (): Set<string> => {
  const seen = new Set(mainSeen);
  for (const e of readEvents(dir)) if (e.t === "main.call") for (const ref of e.triggers) seen.add(ref.slice(ref.lastIndexOf(":") + 1));
  return seen;
};

async function notesDone(): Promise<boolean> {
  const notes = personMessages();
  if (notes.length === 0) return false;
  const seen = mainSeenEver();
  for (const note of notes) {
    const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId: note.id });
    if (disposition?.kind !== "main-session" || !seen.has(note.id)) return false;
  }
  return true;
}

async function abortedDone(): Promise<boolean> {
  const asks = writeAsks();
  if (asks.length === 0) return false;
  const acked = asks.every((ask) => threadBotTexts(ask.id)?.some((text) => text.startsWith("On it:")) === true);
  return acked && (await theProbe().pendingReceipts()).length === 0;
}

// S3 two-abort: every ask's Ticket is either completed with its result in its thread or stopped, and the completed ones
// are sealed.
async function mixedDone(): Promise<boolean> {
  const asks = writeAsks();
  if (asks.length === 0) return false;
  let completed = 0;
  for (const ask of asks) {
    const ticketId = await startedTicket(ask.id);
    if (ticketId === undefined) return false;
    const stage = (await core().read({ kind: "ticket", ticketId }))?.stage;
    if ((await core().read({ kind: "receipt", messageId: `ack:${ticketId}` }))?.status !== "sent") return false;
    if (stage === "completed") {
      const file = WRITE_ASK.exec(ask.content)![1]!;
      if (!threadBotTexts(ask.id)?.includes(resultFor(file))) return false;
      completed += 1;
    } else if (stage !== "stopped") return false;
  }
  return sealedTickets() >= completed && (await theProbe().pendingReceipts()).length === 0;
}

const channelStates = () => Object.entries(discord.state().channels);

// Every follow-up or link message the person posted, in whichever channel or thread.
const followMessages = () =>
  channelStates().flatMap(([channelId, channel]) =>
    channel.messages.filter((m) => m.author.id === PERSON_ID && isFollowMessage(m.content)).map((m) => ({ id: m.id, channelId })),
  );

// S4: the Ticket is Completed, both results are in the thread of the message that asked for them, every follow-up was
// delivered and acknowledged there, and no period is open.
async function followedDone(): Promise<boolean> {
  const [ask] = writeAsks();
  const follows = followMessages();
  if (!ask || follows.length === 0) return false;
  const ticketId = await startedTicket(ask.id);
  if (ticketId === undefined) return false;
  if (!threadBotTexts(ask.id)?.includes(resultFor(WRITE_ASK.exec(ask.content)![1]!))) return false;
  if ((await core().read({ kind: "ticket", ticketId }))?.stage !== "completed") return false;
  for (const follow of follows) {
    const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId: follow.id });
    if (disposition?.kind !== "main-session" || !disposition.delivered.includes(ticketId)) return false;
    const texts = threadBotTexts(follow.channelId) ?? [];
    if (!texts.includes(followAckFor(ticketId)) || !texts.includes(resultFor(WORLD.file))) return false;
  }
  if ((await theProbe().periods(ticketId)).some((period) => period.status === "open")) return false;
  return (await theProbe().sealed(ticketId)) && (await theProbe().pendingReceipts()).length === 0;
}

// S4: the Ticket is Stopped and every follow-up was answered with the explanation, never delivered.
async function stoppedFollowDone(): Promise<boolean> {
  const [ask] = writeAsks();
  const follows = followMessages();
  if (!ask || follows.length === 0) return false;
  const ticketId = await startedTicket(ask.id);
  if (ticketId === undefined || (await core().read({ kind: "ticket", ticketId }))?.stage !== "stopped") return false;
  for (const follow of follows) {
    const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId: follow.id });
    if (disposition?.kind !== "main-session" || disposition.delivered.length > 0) return false;
    if (!threadBotTexts(follow.channelId)?.includes(explainFor(ticketId))) return false;
  }
  return (await theProbe().pendingReceipts()).length === 0;
}

const answerMessages = () =>
  channelStates().flatMap(([channelId, channel]) =>
    channel.messages.filter((m) => m.author.id === PERSON_ID && isAnswerMessage(m.content)).map((m) => ({ id: m.id, channelId })),
  );

// S5, before the answer: the Ticket reads `kind`, Main asked the person once in the Ticket thread, the acknowledgement is
// sent, and the Executor ended its run after the Report (it said so itself and every submitted run has ended).
async function waitingDone(kind: "attention" | "blocked"): Promise<boolean> {
  const [ask] = writeAsks();
  const ticketId = ask ? await startedTicket(ask.id) : undefined;
  if (!ask || ticketId === undefined) return false;
  const view = await core().read({ kind: "ticket", ticketId });
  if (view?.status !== kind || view.questions.length === 0) return false;
  if (!threadBotTexts(ask.id)?.includes(questionFor(kind === "attention" ? ASK_QUESTION : BLOCKED_TEXT))) return false;
  if ((await core().read({ kind: "receipt", messageId: `ack:${ticketId}` }))?.status !== "sent") return false;
  if (!readAttentionEvents(dir).some((e) => e.t === "exec.idle") || runsSubmitted !== runsEnded) return false;
  return (await theProbe().pendingReceipts()).length === 0;
}

// S5, after the answer: the Ticket is Completed with the second result in its thread, every answer was delivered to it, no
// period is open and the conversation is sealed.
async function answeredDone(): Promise<boolean> {
  const [ask] = writeAsks();
  const answers = answerMessages();
  if (!ask || answers.length === 0) return false;
  const ticketId = await startedTicket(ask.id);
  if (ticketId === undefined) return false;
  if (!threadBotTexts(ask.id)?.includes(resultFor(WORLD.file))) return false;
  if ((await core().read({ kind: "ticket", ticketId }))?.stage !== "completed") return false;
  if ((await core().read({ kind: "receipt", messageId: `ack:${ticketId}` }))?.status !== "sent") return false;
  for (const answer of answers) {
    const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId: answer.id });
    if (disposition?.kind !== "main-session" || !disposition.delivered.includes(ticketId)) return false;
  }
  if ((await theProbe().periods(ticketId)).some((period) => period.status === "open")) return false;
  return (await theProbe().sealed(ticketId)) && (await theProbe().pendingReceipts()).length === 0;
}

const attentionDone = (kind: "attention" | "blocked") => async (): Promise<boolean> =>
  answerMessages().length > 0 ? answeredDone() : waitingDone(kind);

const messagesWhere = (matches: (content: string) => boolean) =>
  channelStates().flatMap(([channelId, channel]) =>
    channel.messages.filter((m) => m.author.id === PERSON_ID && matches(m.content)).map((m) => ({ id: m.id, channelId, content: m.content })),
  );
const stopMessages = () => messagesWhere(isStopMessage);
const retryMessages = () => messagesWhere(isRetryMessage);
// Every Write ask of the person, in the channel or in a Ticket thread (a later ask in a stopped Ticket's thread starts a new Ticket).
const everyAsk = () => messagesWhere((content) => WRITE_ASK.test(content));

// S6: every Ticket is Completed with its result in its start thread or Stopped; at least one is Stopped, and every `stop`
// the person wrote was handled by Main (a main-session Disposition) and confirmed once in the thread it was written in.
async function stoppedDone(): Promise<boolean> {
  const stops = stopMessages();
  if (stops.length === 0) return false;
  const ticketOfAsk = new Map<string, string>();
  let completed = 0;
  let stopped = 0;
  for (const ask of everyAsk()) {
    const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId: ask.id });
    const ticketId = disposition?.kind === "main-session" ? disposition.started[0] : undefined;
    if (ticketId === undefined) return false;
    ticketOfAsk.set(ask.id, ticketId);
    if ((await core().read({ kind: "receipt", messageId: `ack:${ticketId}` }))?.status !== "sent") return false;
    const stage = (await core().read({ kind: "ticket", ticketId }))?.stage;
    if (stage === "stopped") stopped += 1;
    else if (stage === "completed") {
      // A top-level ask opens its own thread; an ask inside a thread starts its Ticket in that thread.
      const thread = ask.channelId === CHANNEL_ID ? ask.id : ask.channelId;
      if (!threadBotTexts(thread)?.includes(resultFor(WRITE_ASK.exec(ask.content)![1]!))) return false;
      completed += 1;
    } else return false;
  }
  if (stopped === 0) return false;
  for (const stop of stops) {
    const ticketId = ticketOfAsk.get(stop.channelId);
    if (ticketId === undefined) return false;
    const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId: stop.id });
    if (disposition?.kind !== "main-session") return false;
    if (!threadBotTexts(stop.channelId)?.includes(stopConfirmFor(ticketId))) return false;
  }
  return sealedTickets() >= completed && (await theProbe().pendingReceipts()).length === 0;
}

// S6: the first run failed, the person asked for a retry (the core's retry path is called directly, not through
// Main; the retry_ticket tool is gone), and the second run's result is in the thread.
async function retriedDone(): Promise<boolean> {
  const [ask] = writeAsks();
  const retries = retryMessages();
  if (!ask || retries.length === 0) return false;
  const ticketId = await startedTicket(ask.id);
  if (ticketId === undefined) return false;
  const texts = threadBotTexts(ask.id) ?? [];
  const file = WRITE_ASK.exec(ask.content)![1]!;
  if (!texts.includes(FAILED_TEXT) || !texts.includes(resultFor(file))) return false;
  if ((await core().read({ kind: "ticket", ticketId }))?.stage !== "completed") return false;
  if ((await core().read({ kind: "receipt", messageId: `ack:${ticketId}` }))?.status !== "sent") return false;
  for (const retry of retries) {
    const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId: retry.id });
    if (disposition?.kind !== "main-session") return false;
  }
  if ((await theProbe().periods(ticketId)).some((period) => period.status === "open")) return false;
  return sealedTickets() >= 1 && (await theProbe().sealed(ticketId)) && (await theProbe().pendingReceipts()).length === 0;
}

// S6: the person's RETRY_TEXT still arrives as a Trigger (Main does nothing with it, the tool is gone), and this
// drives core.retry directly for the Ticket on the candidate card, the call a future stall decider would make. Runs
// once per process (the run, after the ask, and every recover): core.retry is idempotent, so a repeat after a kill or
// after the retry already finished is a no-op.
async function retryIfNeeded(): Promise<void> {
  if (!scenario.retry || retryMessages().length === 0) return;
  const [ask] = writeAsks();
  const ticketId = ask ? await startedTicket(ask.id) : undefined;
  if (ticketId === undefined) return;
  const stage = (await core().read({ kind: "ticket", ticketId }))?.stage;
  if (stage === "completed" || stage === "stopped" || stage === "dropped") return;
  await core().retry({ ticketId });
}

const QUIESCENCE: Record<Scenario["quiescence"], () => Promise<boolean>> = {
  stopped: stoppedDone,
  "completed-after-retry": retriedDone,
  attention: attentionDone("attention"),
  blocked: attentionDone("blocked"),
  followed: followedDone,
  "stopped-follow": stoppedFollowDone,
  mixed: mixedDone,
  tickets: ticketsDone,
  notes: notesDone,
  aborted: abortedDone,
  settled: async () => (await ticketsDone()) || (await faultsDone()),
  compacted: compactedDone,
};
const quiescent = (): Promise<void> => until(QUIESCENCE[scenario.quiescence], `quiescence (${scenario.quiescence})`);

// S8: every step of the compact play is idempotent, so a recover continues the story where the kill cut it.
const botSaid = (match: (content: string) => boolean): boolean =>
  channelStates().some(([, channel]) => channel.messages.some((m) => m.author.id === BOT_ID && match(m.content)));
async function postOnce(text: string): Promise<void> {
  if (!personMessages().some((m) => m.content === text)) await discord.post(CHANNEL_ID, text);
}
const compactAskId = (file: string): string | undefined => personMessages().find((m) => WRITE_ASK.exec(m.content)?.[1] === file)?.id;
const compactTicketsReady = async (): Promise<boolean> =>
  COMPACT_ASKS.every((ask) => {
    const id = compactAskId(ask.file);
    const texts = id === undefined ? undefined : threadBotTexts(id);
    return texts?.includes(ask === COMPACT_C ? resultFor(ask.file) : `working on ${ask.file}`) === true;
  });
async function compactionHealth(): Promise<{ status: string; detail: string | null }> {
  const entry = (await core().read({ kind: "health" })).find((e) => e.key === "core/main-compaction");
  return { status: entry?.status ?? "none", detail: entry?.detail ?? null };
}
const fillerAnswered = (text: string) => async (): Promise<boolean> => botSaid((content) => content === fillerReplyFor(text));
async function compactedDone(): Promise<boolean> {
  if (!botSaid((content) => content.startsWith("status:")) || !botSaid((content) => content.startsWith("resumed "))) return false;
  const id = compactAskId(COMPACT_C.file);
  if (id === undefined || threadBotTexts(id)?.includes(againFor(COMPACT_C.file)) !== true) return false;
  const ticketId = await startedTicket(id);
  if (ticketId === undefined || (await theProbe().periods(ticketId)).some((period) => period.status === "open")) return false;
  return (await theProbe().sealed(ticketId)) && (await theProbe().pendingReceipts()).length === 0;
}

async function playCompact(): Promise<void> {
  for (const ask of scenario.asks) await postOnce(ask);
  await until(compactTicketsReady, "the three Tickets to report");
  await postOnce(FILLER_PAD);
  await until(fillerAnswered(FILLER_PAD), "the padding filler's reply");
  await theProbe().mainIdle();
  appendCompactionEvent(dir, tag, { t: "compaction-pending", compactions: await theProbe().mainCompactions() });
  await postOnce(FILLER_TURN);
  // compact-limit: a compaction cut off on every open fails its turn; the person's next message compacts again.
  const retried = async (): Promise<boolean> =>
    scenario.compactRetry === true && ((await fillerAnswered(FILLER_AFTER)()) || (await compactionHealth()).status === "degraded");
  await until(async () => (await fillerAnswered(FILLER_TURN)()) || (await retried()), "the filler turn or a degraded compaction");
  if (!(await fillerAnswered(FILLER_TURN)())) {
    await postOnce(FILLER_AFTER);
    await until(fillerAnswered(FILLER_AFTER), "the reply after a failed compaction");
  }
  await theProbe().mainIdle();
  appendCompactionEvent(dir, tag, { t: "compacted", compactions: await theProbe().mainCompactions() });
  if (kill?.kind === "play" && kill.at === "compacted") await killSelf("compacted");
  await postOnce(STATUS_TEXT);
  await until(async () => botSaid((content) => content.startsWith("status:")), "the status reply");
  await postOnce(OLD_TEXT);
}

async function play(): Promise<void> {
  if (scenario.compact) return playCompact();
  switch (scenario.play) {
    case "asks":
      for (const ask of scenario.asks) await discord.post(CHANNEL_ID, ask);
      return;
    case "gateway-drop":
      discord.dropGateway(true);
      for (const ask of scenario.asks) await discord.post(CHANNEL_ID, ask);
      discord.dropGateway(false);
      return;
    case "receive-fails-once": {
      const [first, second] = scenario.asks as readonly [string, string];
      await discord.post(CHANNEL_ID, first);
      await until(async () => retries.length > 0, "the rejected receive to ask for a retry");
      await discord.post(CHANNEL_ID, second);
      for (const retry of retries.splice(0)) retry();
      return;
    }
    case "abort-then-kill": {
      for (const ask of scenario.asks) await discord.post(CHANNEL_ID, ask);
      await until(abortedDone, "the acknowledgement");
      await until(async () => execCalls > 0, "the Executor to start");
      const [open] = await core().read({ kind: "open-tickets" });
      if (!open) throw new Error("no open Ticket to abort");
      await theProbe().abortTicket(open.ticketId);
      // abortTask returns before the Ticket's abort handler commits terminal; the handler ends the Ticket span last.
      await until(async () => (endedSpans.get("pivot.ticket") ?? 0) > 0, "the abort to commit");
      if (kill?.kind === "play" && kill.at === "after-abort") await killSelf("after-abort");
      return;
    }
    case "follow": {
      for (const ask of scenario.asks) await discord.post(CHANNEL_ID, ask);
      await until(ticketsDone, "the first result");
      await discord.post(writeAsks()[0]!.id, FOLLOW_TEXT);
      return;
    }
    case "follow-live": {
      for (const ask of scenario.asks) await discord.post(CHANNEL_ID, ask);
      await until(async () => heldCalled, "the held Executor's first model call");
      await discord.post(writeAsks()[0]!.id, FOLLOW_TEXT);
      return;
    }
    case "follow-wait": {
      for (const ask of scenario.asks) await discord.post(CHANNEL_ID, ask);
      await until(async () => settleHeld, "the first period to reach its seal");
      await discord.post(writeAsks()[0]!.id, FOLLOW_TEXT);
      return;
    }
    case "link": {
      for (const ask of scenario.asks) await discord.post(CHANNEL_ID, ask);
      await until(ticketsDone, "the first result");
      const root = await discord.post(CHANNEL_ID, "TOPIC: a different conversation", { addressed: false });
      const side = await discord.createThreadFromMessage(CHANNEL_ID, root.id, "side conversation");
      await discord.post(side.id, linkTextFor(writeAsks()[0]!.id));
      return;
    }
    case "stopped": {
      for (const ask of scenario.asks) await discord.post(CHANNEL_ID, ask);
      await until(abortedDone, "the acknowledgement");
      await until(async () => execCalls > 0, "the Executor to start");
      const [open] = await core().read({ kind: "open-tickets" });
      if (!open) throw new Error("no open Ticket to abort");
      await theProbe().abortTicket(open.ticketId);
      await until(async () => (await core().read({ kind: "ticket", ticketId: open.ticketId }))?.stage === "stopped", "the abort to commit");
      await discord.post(writeAsks()[0]!.id, FOLLOW_TEXT);
      return;
    }
    case "attention-away":
      if (phase === "run") for (const ask of scenario.asks) await discord.post(CHANNEL_ID, ask);
      return;
    case "stop": {
      for (const ask of scenario.asks) await discord.post(CHANNEL_ID, ask);
      await until(async () => heldCalled, "the held Executor's model call");
      const target = writeAsks().find((m) => WRITE_ASK.exec(m.content)?.[1] === scenario.stop!.target);
      if (!target) throw new Error("no ask for the stop target");
      await discord.post(target.id, STOP_TEXT);
      return;
    }
    case "stop-resumed": {
      for (const ask of scenario.asks) await discord.post(CHANNEL_ID, ask);
      await until(ticketsDone, "the first result");
      const [ask] = writeAsks();
      const ticketId = ask ? await startedTicket(ask.id) : undefined;
      if (!ask || ticketId === undefined) throw new Error("no Ticket to resume");
      await discord.post(ask.id, FOLLOW_TEXT);
      await until(
        async () => heldCalled && (threadBotTexts(ask.id) ?? []).includes(followAckFor(ticketId)),
        "the resumed Executor's model call to be held and the follow-up to be acknowledged",
      );
      await discord.post(ask.id, STOP_TEXT);
      return;
    }
    case "retry": {
      for (const ask of scenario.asks) await discord.post(CHANNEL_ID, ask);
      const [ask] = writeAsks();
      await until(async () => (threadBotTexts(ask!.id) ?? []).includes(FAILED_TEXT), "the failed Report to reach the thread");
      await discord.post(ask!.id, RETRY_TEXT);
      return;
    }
    case "attention": {
      if (phase === "run") for (const ask of scenario.asks) await discord.post(CHANNEL_ID, ask);
      if (answerMessages().length > 0) return;
      await until(attentionDone(scenario.quiescence === "blocked" ? "blocked" : "attention"), "the Ticket to wait for the person");
      // A process that already reached quiescence while waiting and was killed there means the person is away: a recover
      // keeps waiting and does not answer for them.
      const away = readEvents(dir).some((e) => e.t === "quiescent");
      if (kill?.kind === "play" && kill.at === "quiescent") {
        record({ t: "quiescent" });
        console.log("quiescent");
        await killSelf("quiescent");
      }
      if (!away) await discord.post(writeAsks()[0]!.id, ANSWER_TEXT);
      return;
    }
    case "abort-held": {
      for (const ask of scenario.asks) await discord.post(CHANNEL_ID, ask);
      await until(async () => heldCalled, "the held Executor's first model call");
      const heldAsk = writeAsks().find((m) => WRITE_ASK.exec(m.content)?.[1] === scenario.holdFor);
      const ticketId = heldAsk ? await startedTicket(heldAsk.id) : undefined;
      if (ticketId === undefined) throw new Error("no Ticket for the held ask");
      await theProbe().abortTicket(ticketId);
      // The Ticket reads stopped once the abort handler's terminal commit is durable; the abort's span end pokes the wait.
      await until(async () => (await core().read({ kind: "ticket", ticketId }))?.stage === "stopped", "the abort to commit");
      if (kill?.kind === "play" && kill.at === "after-abort") await killSelf("after-abort");
    }
  }
}

async function collectFollow(ticketIds: readonly string[]): Promise<FollowResult> {
  const periods: Record<string, Awaited<ReturnType<PivotProbe["periods"]>>> = {};
  const sealed: Record<string, boolean> = {};
  const ticketThreads: Record<string, readonly string[]> = {};
  for (const ticketId of ticketIds) {
    periods[ticketId] = await theProbe().periods(ticketId);
    sealed[ticketId] = await theProbe().sealed(ticketId);
    ticketThreads[ticketId] = (await core().read({ kind: "ticket", ticketId }))?.threads ?? [];
  }
  const threads: Record<string, readonly string[]> = {};
  for (const [channelId] of channelStates()) {
    if (channelId === CHANNEL_ID) continue;
    const key = `discord:${channelId}`;
    threads[key] = (await core().read({ kind: "thread", threadKey: threadKey(key) }))?.tickets ?? [];
  }
  const dispositions: Record<string, { kind: string; started: readonly string[]; delivered: readonly string[] }> = {};
  for (const follow of followMessages()) {
    const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId: follow.id });
    dispositions[follow.id] =
      disposition?.kind === "main-session"
        ? { kind: disposition.kind, started: disposition.started, delivered: disposition.delivered }
        : { kind: disposition?.kind ?? "none", started: [], delivered: [] };
  }
  return { periods: periods as FollowResult["periods"], sealed, threads, ticketThreads, dispositions };
}

async function collectAttention(ticketIds: readonly string[]): Promise<AttentionResult> {
  const views: Record<string, AttentionResult["views"][string]> = {};
  const sealed: Record<string, boolean> = {};
  const periods: Record<string, Awaited<ReturnType<PivotProbe["periods"]>>> = {};
  for (const ticketId of ticketIds) {
    const view = await core().read({ kind: "ticket", ticketId });
    if (view) views[ticketId] = { stage: view.stage, status: view.status, questions: view.questions.map((q) => ({ id: q.id, blocking: q.blocking })) };
    sealed[ticketId] = await theProbe().sealed(ticketId);
    periods[ticketId] = await theProbe().periods(ticketId);
  }
  const answers: Record<string, { kind: string; started: readonly string[]; delivered: readonly string[] }> = {};
  for (const answer of answerMessages()) {
    const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId: answer.id });
    answers[answer.id] =
      disposition?.kind === "main-session"
        ? { kind: disposition.kind, started: disposition.started, delivered: disposition.delivered }
        : { kind: disposition?.kind ?? "none", started: [], delivered: [] };
  }
  return { views, sealed, periods: periods as AttentionResult["periods"], answers };
}

async function collectStop(ticketIds: readonly string[]): Promise<StopResult> {
  const status: Record<string, string> = {};
  for (const ticketId of ticketIds) status[ticketId] = (await core().read({ kind: "ticket", ticketId }))?.status ?? "none";
  const messages: Record<string, { kind: string; started: readonly string[]; delivered: readonly string[] }> = {};
  for (const message of [...stopMessages(), ...retryMessages()]) {
    const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId: message.id });
    messages[message.id] =
      disposition?.kind === "main-session"
        ? { kind: disposition.kind, started: disposition.started, delivered: disposition.delivered }
        : { kind: disposition?.kind ?? "none", started: [], delivered: [] };
  }
  return { status, messages };
}

async function collectCompaction(): Promise<CompactionResult> {
  const ticketByFile: Record<string, string> = {};
  const stages: Record<string, string> = {};
  const statuses: Record<string, string> = {};
  for (const ask of COMPACT_ASKS) {
    const id = compactAskId(ask.file);
    const disposition = id === undefined ? undefined : await core().read({ kind: "disposition", source: SOURCE, triggerId: id });
    const ticketId = disposition?.kind === "main-session" ? disposition.started[0] : undefined;
    if (ticketId === undefined) continue;
    ticketByFile[ask.file] = ticketId;
    const view = await core().read({ kind: "ticket", ticketId });
    stages[ticketId] = view?.stage ?? "none";
    statuses[ticketId] = view?.status ?? "none";
  }
  return { compactions: await theProbe().mainCompactions(), health: await compactionHealth(), ticketByFile, stages, statuses };
}

async function collect(): Promise<
  ChildResult & { readonly follow?: FollowResult; readonly attention?: AttentionResult; readonly stop?: StopResult; readonly compaction?: CompactionResult }
> {
  const dispositionKindByTriggerId: Record<string, string> = {};
  const ticketIds = new Set<string>();
  for (const message of scenario.stop ? messagesWhere(() => true) : personMessages()) {
    const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId: message.id });
    dispositionKindByTriggerId[message.id] = disposition?.kind ?? "none";
    if (disposition?.kind === "main-session") for (const id of disposition.started) ticketIds.add(id);
  }
  const tickets: TicketResult[] = [];
  for (const ticketId of [...ticketIds].sort()) {
    const view = await core().read({ kind: "ticket", ticketId });
    if (!view) throw new Error(`Ticket ${ticketId} is in a Disposition but unreadable`);
    const ack = await core().read({ kind: "receipt", messageId: `ack:${ticketId}` });
    let seal: TicketResult["seal"] = null;
    if (view.stage === "completed") {
      const execCallsBefore = execCalls;
      const late = await theProbe().submitLate(ticketId, "one more thing");
      seal = { status: late.status, reported: late.reported, execCallsUnchanged: execCalls === execCallsBefore };
    }
    tickets.push({
      ticketId,
      startThread: view.startThread,
      stage: view.stage,
      assignments: view.assignments,
      outcome: view.outcome ? { text: view.outcome.text, evidence: view.outcome.evidence ?? null } : null,
      ack: ack?.status ?? null,
      seal,
    });
  }
  const openTickets = (await core().read({ kind: "open-tickets" })).map((t) => t.ticketId);
  const result: ChildResult = { tickets, openTickets, pendingReceipts: await theProbe().pendingReceipts(), dispositionKindByTriggerId };
  if (scenario.attention) return { ...result, attention: await collectAttention(tickets.map((t) => t.ticketId)) };
  if (scenario.compact) return { ...result, compaction: await collectCompaction() };
  const ids = tickets.map((t) => t.ticketId);
  if (!scenario.follow) return result;
  return { ...result, follow: await collectFollow(ids), ...(stopLog ? { stop: await collectStop(ids) } : {}) };
}

async function finish(code: number): Promise<never> {
  writeFileSync(resultPath(dir), JSON.stringify(await collect()));
  await host.close();
  await host.done;
  return process.exit(code);
}

try {
  if (scenario.compact) appendCompactionEvent(dir, tag, { t: "health", at: "open", ...(await compactionHealth()) });
  if (phase === "run" || scenario.attention || scenario.compact) await play();
  await retryIfNeeded();
  await quiescent();
  await recordStatus("quiescent");
  if (scenario.compact) appendCompactionEvent(dir, tag, { t: "health", at: "quiescent", ...(await compactionHealth()) });
  record({ t: "quiescent" });
  console.log("quiescent");
  if (kill?.kind === "play" && kill.at === "quiescent") await killSelf("quiescent");
  await finish(kill !== undefined ? 3 : 0);
} catch (error) {
  console.error("child: failed:", error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
}
