// The process the Watchdog SIGKILL tests kill. It runs the real host assembly on SQLite, the real Discord messenger on the
// persistent fake transport, an Executor with the built-in profile but no self-check (so an ended run leaves the Ticket open),
// a scripted Main that answers a Watchdog notice with a marker text, and a Watchdog on a manual clock that starts at
// Date.now() and is advanced by hours by this script. A kill is process.kill(SIGKILL) at an exact program point (a core
// failpoint, a Watchdog hook or a model call), never at a time.
//
//   node child.ts --dir <dir> --phase run|recover --scenario stalled|progress [--tag <label>]
//   env PIVOT_KILL_AT=<failpoint>#<hit> | watchdog.before-raise#<hit> | watchdog.after-raise#<hit> | main.call:<n> | exec.call:<n> | quiescent
//
// Exit codes: 0 reached quiescence and closed gracefully; 3 reached quiescence but the armed kill point was never hit; 1 error.
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { startPivotHost, type PivotProbe, type PivotTestHooks } from "@pivot/host";
import { createDiscordMessenger, discordSurfaceOf, DISCORD_EXTENSION_NAME } from "@pivot/extension-messenger";
import { builtinExecutorExtension, createBuiltinExecutor } from "@pivot/core";
import { bashEntry } from "../bash-tool.ts";
import type { Clock, ExecutorAPI, Trigger } from "@pivot/extension-api";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createWatchdog, DEFAULT_WATCHDOG_CONFIG, type TickSummary, type Watchdog } from "@pivot/extension-watchdog";
import { createManualClock } from "@pivot/extension-watchdog/testing";
import { call, fauxModels, openedIn, parseReport, parseTrigger, say, scripted, type Msg } from "../kit.ts";
import { BOT_ID, CHANNEL_ID, createPersistentDiscord, PERSON_ID, type DiscordCall } from "../recovery/discord-persistent.ts";
import { appendEvent, callsPath, discordPath, resultPath, type ChildResult, type EventInput, type TicketResult } from "../recovery/events.ts";
import { askFor, GUILD_ID, HELLO, SOURCE, START_LINE, WRITE_ASK } from "../recovery/scenarios.ts";
import {
  appendWatchdogEvent,
  markerFor,
  MARKER,
  noticeFields,
  PROGRESS_TEXT,
  readWatchdogEvents,
  WATCHDOG_INSTANCE,
  WATCHDOG_SOURCE,
  type WatchdogEventInput,
  type WatchdogResult,
} from "./events.ts";
import { changeSignal, waitUntil } from "@pivot/extension-api/testing";

const { values } = parseArgs({
  options: {
    dir: { type: "string" },
    phase: { type: "string" },
    scenario: { type: "string" },
    tag: { type: "string" },
  },
});
const dir = values.dir ?? fail("--dir is required");
const phase = values.phase === "run" || values.phase === "recover" ? values.phase : fail("--phase must be run or recover");
const scenario = values.scenario === "stalled" || values.scenario === "progress" ? values.scenario : fail(`unknown scenario ${values.scenario}`);
const tag = values.tag ?? phase;

function fail(message: string): never {
  console.error(`child: ${message}`);
  process.exit(1);
}

type KillSpec =
  | { readonly kind: "failpoint"; readonly name: string; readonly hit: number }
  | { readonly kind: "model"; readonly model: "main" | "exec"; readonly n: number }
  | { readonly kind: "play"; readonly at: "quiescent" };

function parseKill(text: string | undefined): KillSpec | undefined {
  if (!text) return undefined;
  if (text === "quiescent") return { kind: "play", at: text };
  const model = /^(main|exec)\.call:(\d+)$/.exec(text);
  if (model) return { kind: "model", model: model[1] as "main" | "exec", n: Number(model[2]) };
  const failpoint = /^([a-z.-]+)#(\d+)$/.exec(text);
  if (failpoint) return { kind: "failpoint", name: failpoint[1]!, hit: Number(failpoint[2]) };
  return fail(`bad PIVOT_KILL_AT ${text}`);
}
const killText = process.env.PIVOT_KILL_AT || undefined;
const kill = parseKill(killText);

const record = (event: EventInput): void => appendEvent(dir, tag, event);
const recordWatchdog = (event: WatchdogEventInput): void => appendWatchdogEvent(dir, tag, event);
record({ t: "process-start", phase, killAt: killText ?? null });

// The event is on disk before the signal, and nothing after the kill point runs while the signal is delivered.
function killSelf(at: string): Promise<never> {
  record({ t: "kill", at });
  process.kill(process.pid, "SIGKILL");
  return new Promise<never>(() => {});
}

// Each place the world changes pokes; a wait re-checks only then, or fails at its deadline.
const changes = changeSignal();
const poke = changes.poke;

const until = (check: () => Promise<boolean>, what: string): Promise<void> =>
  waitUntil(check, what, { ms: 90_000, pollMs: Number.POSITIVE_INFINITY, wake: changes.wake });

const discord = createPersistentDiscord(discordPath(dir), {
  onChange: poke,
  onCall: (call: DiscordCall) => appendFileSync(callsPath(dir), `${JSON.stringify({ tag, ...call })}\n`),
});

let mainCalls = 0;
let execCalls = 0;

const refsOf = (messages: readonly Msg[]) => ({
  triggers: messages.flatMap((m) => (m.role === "user" ? [parseTrigger(m.text)?.ref ?? ""] : [])).filter((ref) => ref !== ""),
  reports: messages.flatMap((m) => (m.role === "user" ? [parseReport(m.text)?.ticketId ?? ""] : [])).filter((id) => id !== ""),
});

const main = scripted(async (messages): Promise<AssistantMessage> => {
  const n = (mainCalls += 1);
  const { triggers, reports } = refsOf(messages);
  const last = messages.at(-1)!;
  record({ t: "main.call", n, triggers, reports, toolResult: last.role === "toolResult" ? last.text : null });
  poke();
  if (kill?.kind === "model" && kill.model === "main" && kill.n === n) await killSelf(`main.call:${n}`);
  // Main's start line in the new Ticket's thread; the core posts nothing there at creation.
  const opened = openedIn(last);
  if (opened) return call("reply", { threadKey: opened.thread, text: START_LINE });
  if (last.role === "toolResult") return say("ok");
  if (parseReport(last.text)) return say("noted");
  const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
  if (!trigger) return say("ok");
  const lines = trigger.body.split("\n");
  if (lines.some((line) => line.startsWith("WATCHDOG NOTICE"))) {
    const fields = noticeFields(trigger.body);
    recordWatchdog({ t: "notice", ref: trigger.ref, kind: fields.kind ?? "", ticket: fields.ticket ?? null });
    return call("reply", { threadKey: trigger.thread, text: markerFor(fields) });
  }
  const ask = lines.find((line) => WRITE_ASK.test(line));
  if (ask) return call("create_ticket", { triggerRef: trigger.ref, brief: ask });
  return say("noted");
});

const exec = scripted(async (messages): Promise<AssistantMessage> => {
  const n = (execCalls += 1);
  record({ t: "exec.call", n, users: messages.filter((m) => m.role === "user").length, results: messages.filter((m) => m.role === "toolResult").length });
  poke();
  if (kill?.kind === "model" && kill.model === "exec" && kill.n === n) await killSelf(`exec.call:${n}`);
  const results = messages.filter((m) => m.role === "toolResult").length;
  if (scenario === "progress" && results === 0) return call("report", { state: "progress", text: PROGRESS_TEXT });
  return say("nothing to do");
});
const { config: models } = fauxModels(main, exec);

let probe: PivotProbe | undefined;
const testHooks: PivotTestHooks = {
  async failpoint(name, hit) {
    record({ t: "failpoint", name, hit });
    poke();
    if (kill?.kind === "failpoint" && kill.name === name && kill.hit === hit) await killSelf(`${name}#${hit}`);
  },
  onOpen(p) {
    probe = p;
  },
};

const bash = bashEntry(join(dir, "home"));
const executorConfig = { workRoot: join(dir, "work"), agentHome: join(dir, "home"), agentExtensions: bash.agentExtensions };
const builtin: ExecutorAPI = {
  ...createBuiltinExecutor(executorConfig),
  // A stalled external adapter may end a run without reporting. A held model call is working, not this fixture's stall.
  async start(assignment, context) {
    if (!context.conversation) throw new Error("the fixture needs its Executor conversation");
    const run = await context.conversation.submit(assignment.brief, `assign:${assignment.number}`);
    await run.outcome;
    poke(); // readyToStall also waits for the run to end, not just for its model call to start.
  },
};
const messenger = createDiscordMessenger(
  {
    entry: SOURCE.entry,
    guildId: GUILD_ID,
    channelId: CHANNEL_ID,
    getToken: async () => "discord-token-placeholder-kill",
    nonceWindowMs: discord.state().nonceWindowMs,
  },
  discord,
);

const manual = createManualClock(Date.now());
const clock: Clock = { now: manual.now, every: () => ({ cancel() {} }) };
let watchdog: Watchdog | undefined;
let watchdogStarted = false;
const hookHits = { "before-raise": 0, "after-raise": 0 };
async function hook(at: keyof typeof hookHits): Promise<void> {
  const name = `watchdog.${at}`;
  const hit = (hookHits[at] += 1);
  record({ t: "failpoint", name, hit });
  poke();
  if (kill?.kind === "failpoint" && kill.name === name && kill.hit === hit) await killSelf(`${name}#${hit}`);
}

const host = await startPivotHost({
  ...models,
  openStorage: () => openNodeSqliteStorage(join(dir, "pivot.sqlite")),
  extensions: [
    { name: "@pivot/extension-messenger", facet: definePivotExtensionFacet(discordSurfaceOf(messenger), { entryId: messenger.name }) },
    { name: "test-executor", facet: definePivotExtensionFacet(builtin, { entryId: builtin.name, durable: builtinExecutorExtension() }) },
    bash.facet,
  ],
  executors: { test: { extension: builtin.name } },
  defaultExecutor: "test",
  messengers: [DISCORD_EXTENSION_NAME],
  testHooks,
  watchdogs: [
    (reader) => {
      const inner = createWatchdog({
        reader,
        clock,
        config: { entry: WATCHDOG_INSTANCE },
        onEvent: (event) =>
          recordWatchdog({
            t: "watchdog.event",
            type: event.type,
            id: "id" in event ? event.id : null,
            phase: "phase" in event ? event.phase : null,
          }),
        hooks: {
          beforeRaise: () => hook("before-raise"),
          afterRaise: () => hook("after-raise"),
        },
      });
      watchdog = inner;
      return {
        ...inner,
        async start(...args: Parameters<Watchdog["start"]>) {
          const handle = await inner.start(...args);
          watchdogStarted = true;
          poke();
          return handle;
        },
      };
    },
  ],
  loop: {
    onOpen: (running) => {
      const core = running.core as { receive: (trigger: Trigger) => Promise<{ readonly result: string }> };
      const original = core.receive.bind(core);
      core.receive = async (trigger) => {
        const outcome = await original(trigger);
        if (trigger.source.entry === WATCHDOG_SOURCE.entry) recordWatchdog({ t: "receive", id: trigger.triggerId, result: outcome.result });
        return outcome;
      };
    },
    onFailure: (error, attempt) => console.error(`child: session failed on attempt ${attempt}`, error instanceof Error ? error.message : error),
  },
});

const core = () => {
  const running = host.current();
  if (!running) throw new Error("Pivot is not open");
  return running.core;
};
const theProbe = (): PivotProbe => probe ?? fail("no probe: onOpen did not run");

record({ t: "ready" });
console.log("ready");

const threadBotTexts = (id: string): string[] => discord.state().channels[id]?.messages.filter((m) => m.author.id === BOT_ID).map((m) => m.content) ?? [];
const writeAsks = () => discord.messages(CHANNEL_ID).filter((m) => m.author.id === PERSON_ID && WRITE_ASK.test(m.content));

async function startedTicket(triggerId: string): Promise<string | undefined> {
  const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId });
  return disposition?.kind === "main-session" ? disposition.started[0] : undefined;
}

async function theTicket() {
  const [ask] = writeAsks();
  const ticketId = ask ? await startedTicket(ask.id) : undefined;
  if (ask === undefined || ticketId === undefined) return undefined;
  const view = await core().read({ kind: "ticket", ticketId });
  return view ? { ask, ticketId, view } : undefined;
}

// The Ticket is open with an ended (not hung) run, its acknowledgement sent and, for progress, its Report stored.
async function readyToStall(): Promise<boolean> {
  const ticket = await theTicket();
  if (ticket?.view.stage !== "open") return false;
  if (!threadBotTexts(ticket.ask.id).includes(START_LINE)) return false;
  const activity = (await core().read({ kind: "ticket", ticketId: ticket.ticketId, activity: true }))?.activity;
  if (activity?.lastRun?.ended !== "answered" || activity.run !== undefined || activity.jobRunning) return false;
  return scenario === "stalled" || ticket.view.latestReport !== undefined;
}

let ticks = 0;
async function tick(): Promise<TickSummary> {
  await until(async () => watchdog !== undefined && watchdogStarted, "the Watchdog to start");
  const summary = await watchdog!.tick();
  recordWatchdog({ t: "tick", n: (ticks += 1), status: summary.status, raised: summary.raised });
  return summary;
}

const markersIn = (threadId: string): number => threadBotTexts(threadId).filter((text) => text.startsWith(MARKER)).length;

// The notice is posted in the Ticket thread, every Receipt is final, and the Ticket is still open and acknowledged.
async function noticedDone(): Promise<boolean> {
  const ticket = await theTicket();
  if (ticket?.view.stage !== "open") return false;
  if (markersIn(ticket.ask.id) === 0) return false;
  return (await theProbe().pendingReceipts()).length === 0;
}

const NO_TICK: TickSummary = { status: "done", findings: 0, raised: [] };
let raisedTick = NO_TICK;
let lastTick = NO_TICK;

async function play(): Promise<void> {
  if (phase === "run") await discord.post(CHANNEL_ID, askFor(HELLO.file, HELLO.content));
  await until(readyToStall, "the Ticket to be open and acknowledged");
  await tick();
  manual.advance(DEFAULT_WATCHDOG_CONFIG.stalledAfterMs + 3_600_000);
  raisedTick = await tick();
  lastTick = await tick();
  await until(noticedDone, "the notice to be posted and every Receipt final");
}

async function collect(): Promise<ChildResult & { readonly watchdog: WatchdogResult }> {
  const ticket = (await theTicket()) ?? fail("no Ticket at quiescence");
  const ack = threadBotTexts(ticket.ask.id).includes(START_LINE) ? "sent" : null;
  const dispositions: Record<string, string> = {};
  const ids = new Set<string>();
  for (const event of readWatchdogEvents(dir)) if (event.t === "tick") for (const id of event.raised) ids.add(id);
  for (const id of [...ids].sort()) {
    dispositions[id] = (await core().read({ kind: "disposition", source: WATCHDOG_SOURCE, triggerId: id }))?.kind ?? "none";
  }
  const disposition = await core().read({ kind: "disposition", source: SOURCE, triggerId: ticket.ask.id });
  const result: TicketResult = {
    ticketId: ticket.ticketId,
    displayId: ticket.view.displayId,
    startThread: ticket.view.startThread,
    stage: ticket.view.stage,
    assignments: ticket.view.assignments,
    outcome: null,
    ack,
    seal: null,
  };
  return {
    tickets: [result],
    openTickets: (await core().read({ kind: "open-tickets" })).map((t) => t.ticketId),
    pendingReceipts: await theProbe().pendingReceipts(),
    dispositionKindByTriggerId: { [ticket.ask.id]: disposition?.kind ?? "none" },
    watchdog: {
      ticketId: ticket.ticketId,
      startThread: ticket.view.startThread,
      stage: ticket.view.stage,
      ack,
      latestReport: ticket.view.latestReport?.text ?? null,
      raisedTick: { status: raisedTick.status, raised: raisedTick.raised },
      lastTick: { status: lastTick.status, raised: lastTick.raised },
      dispositions,
    },
  };
}

async function finish(code: number): Promise<never> {
  writeFileSync(resultPath(dir), JSON.stringify(await collect()));
  await host.close();
  await host.done;
  return process.exit(code);
}

try {
  await play();
  record({ t: "quiescent" });
  console.log("quiescent");
  if (kill?.kind === "play" && kill.at === "quiescent") await killSelf("quiescent");
  await finish(kill !== undefined ? 3 : 0);
} catch (error) {
  console.error("child: failed:", error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
}
