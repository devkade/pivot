// The process the SIGKILL tests kill. It runs the real host assembly on SQLite, the real Discord messenger on the
// persistent fake transport, the real Durable executor plugin and faux models. A kill is process.kill(SIGKILL) at an exact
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
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import { startPivotHost, type PivotProbe, type PivotTestHooks } from "@pivot/host";
import { createDiscordMessenger, DISCORD_PLUGIN_NAME } from "@pivot/plugin-messenger";
import { createDurableExecutor, durableExecutorExtension, PLUGIN_NAME as EXECUTOR } from "@pivot/plugin-executor-durable";
import type { ExecutorPlugin } from "@pivot/plugin-sdk";
import { definePivotPluginFacet } from "@pivot/plugin-sdk/chord";
import { fauxModels, observedTelemetry, parseReport, parseTrigger, scripted, type Msg } from "../kit.ts";
import { appendEvent, callsPath, discordPath, readEvents, resultPath, type ChildResult, type EventInput, type TicketResult } from "./events.ts";
import { BOT_ID, CHANNEL_ID, createPersistentDiscord, PERSON_ID, type DiscordCall } from "./discord-persistent.ts";
import { execRouter, faultReplyFor, mainRouter, resultFor, SCENARIOS, SOURCE, WRITE_ASK, type Scenario } from "./scenarios.ts";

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
  | { readonly kind: "play"; readonly at: "quiescent" | "after-abort" };

function parseKill(text: string | undefined): KillSpec | undefined {
  if (!text) return undefined;
  if (text === "quiescent" || text === "after-abort") return { kind: "play", at: text };
  const model = /^(main|exec)\.call:(\d+)$/.exec(text);
  if (model) return { kind: "model", model: model[1] as "main" | "exec", n: Number(model[2]) };
  const failpoint = /^([a-z.-]+)#(\d+)$/.exec(text);
  if (failpoint) return { kind: "failpoint", name: failpoint[1]!, hit: Number(failpoint[2]) };
  return fail(`bad PIVOT_KILL_AT ${text}`);
}
const killText = process.env.PIVOT_KILL_AT || undefined;
const kill = parseKill(killText);

const record = (event: EventInput): void => appendEvent(dir, tag, event);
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
  poke();
  if (kill?.kind === "model" && kill.model === "main" && kill.n === n) await killSelf(`main.call:${n}`);
  return mainRouter(messages);
});

let heldCalled = false;
const execScript = execRouter(scenario, holdExec, phase, () => {
  heldCalled = true;
  poke();
});
const exec = scripted(async (messages, signal): Promise<AssistantMessage> => {
  const n = (execCalls += 1);
  record({ t: "exec.call", n, users: messages.filter((m) => m.role === "user").length, results: messages.filter((m) => m.role === "toolResult").length });
  poke();
  if (kill?.kind === "model" && kill.model === "exec" && kill.n === n) await killSelf(`exec.call:${n}`);
  return execScript(messages, signal);
});
const { config: models } = fauxModels(main, exec);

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

let probe: PivotProbe | undefined;
let receiveFailed = false;
const testHooks: PivotTestHooks = {
  async failpoint(name, hit) {
    record({ t: "failpoint", name, hit });
    poke();
    if (scenario.receiveFailsOnce && name === "receive.before-commit" && !receiveFailed) {
      receiveFailed = true;
      throw new Error("injected receive failure");
    }
    if (kill?.kind === "failpoint" && kill.name === name && kill.hit === hit) await killSelf(`${name}#${hit}`);
  },
  onOpen(p) {
    probe = p;
  },
};

const executorConfig = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
const durable = createDurableExecutor(executorConfig);
const executor: ExecutorPlugin = {
  ...durable,
  async start(assignment, context) {
    record({ t: "plugin.start", ticketId: assignment.ticketId });
    const started = await durable.start(assignment, context);
    if (scenario.pluginReports) {
      const file = WRITE_ASK.exec(assignment.brief)?.[1] ?? "unknown";
      void context.core
        .report({ ticketId: assignment.ticketId, state: "ready", text: resultFor(file), evidence: "reported by the plugin" })
        .catch((error: unknown) => console.error("child: plugin report failed", error));
    }
    return started;
  },
};

// A rejected receive marks its thread behind and asks for a retry; this scenario releases the retry by hand so the
// order of the two notes is decided by the script, not by a timer.
const retries: (() => void)[] = [];
const messenger = createDiscordMessenger(
  {
    instance: SOURCE.instance,
    guildId: "guild-kill",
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
  plugins: [
    { name: "@pivot/plugin-messenger", facet: definePivotPluginFacet(messenger) },
    { name: EXECUTOR, facet: definePivotPluginFacet(executor, { durable: durableExecutorExtension(executorConfig) }) },
  ],
  executor: EXECUTOR,
  messengers: [DISCORD_PLUGIN_NAME],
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

const QUIESCENCE: Record<Scenario["quiescence"], () => Promise<boolean>> = {
  mixed: mixedDone,
  tickets: ticketsDone,
  notes: notesDone,
  aborted: abortedDone,
  settled: async () => (await ticketsDone()) || (await faultsDone()),
};
const quiescent = (): Promise<void> => until(QUIESCENCE[scenario.quiescence], `quiescence (${scenario.quiescence})`);

async function play(): Promise<void> {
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

async function collect(): Promise<ChildResult> {
  const dispositionKindByTriggerId: Record<string, string> = {};
  const ticketIds = new Set<string>();
  for (const message of personMessages()) {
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
  return { tickets, openTickets, pendingReceipts: await theProbe().pendingReceipts(), dispositionKindByTriggerId };
}

async function finish(code: number): Promise<never> {
  writeFileSync(resultPath(dir), JSON.stringify(await collect()));
  await host.close();
  await host.done;
  return process.exit(code);
}

try {
  if (phase === "run") await play();
  await quiescent();
  record({ t: "quiescent" });
  console.log("quiescent");
  if (kill?.kind === "play" && kill.at === "quiescent") await killSelf("quiescent");
  await finish(kill !== undefined ? 3 : 0);
} catch (error) {
  console.error("child: failed:", error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
}
