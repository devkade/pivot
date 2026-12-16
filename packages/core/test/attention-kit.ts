import assert from "node:assert/strict";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { statusEmphasisPrefix, type ExecutorConversation, type ExecutorExtension } from "@pivot/extension-api";
import { createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import type { FailpointName, TicketStatus } from "../src/index.ts";
import { ACK, FOLLOW_MARKER, newTicket, periodsSettled, post, userTexts } from "./follow-kit.ts";
import { parseCandidates, parseReportLines } from "./follow-format.ts";
import {
  call,
  conversationOf,
  deferred,
  lastOf,
  observedTelemetry,
  parseReport,
  parseTrigger,
  say,
  scripted,
  SOURCE,
  startPivot,
  waitIdleReport,
  withTimeout,
  type Last,
  type ObservedTelemetry,
  type Scripted,
  type StartConfig,
  type Started,
} from "./kit.ts";
import { crashAt, fell, profileExecutor, shield } from "./recovery-kit.ts";
import { ticketIdFrom } from "./ticket-alias-kit.ts";

export { ACK, FOLLOW_MARKER, newTicket, periodsSettled, post };

export const QUESTION = "limit to after 2020?";
export const BLOCKING_QUESTION = "which range should I cover?";
export const ANSWER_TEXT = "yes, after 2020 only";
export const ASK_BODY = "did the easy part";
export const BLOCK_BODY = "cannot go on without the range";
export const resultFor = (brief: string): string => `RESULT:${brief}`;

// ---------------------------------------------------------------- the scripted Executor model, driving the REAL report tool

export type ReportArgs = {
  state: "progress" | "idle" | "ready" | "blocked" | "failed" | "dropped";
  text: string;
  evidence?: string;
  question?: string;
  blocking?: boolean;
  withdraw?: string[];
};

export const rep = (args: ReportArgs): AssistantMessage => call("report", args);

// One assistant message with several tool calls: a "mixed round". Durable runs them in call order and the model's next
// request follows after every result (assumption A1, proved by MX1).
export const round = (...calls: ReportArgs[]): AssistantMessage =>
  fauxAssistantMessage(calls.map((args) => fauxToolCall("report", args)), { stopReason: "toolUse" });

interface QContext {
  // The text of the first user message of the conversation: the Assignment's brief.
  readonly brief: string;
  readonly last: Last;
  // Model calls made for this brief before this one.
  readonly index: number;
  // True when the request ends with the brief itself: the first request of the first run.
  readonly first: boolean;
  // Tool results in the request: how many tool rounds the run has had.
  readonly toolResults: number;
  // Every user message of the request.
  readonly users: readonly string[];
}

type QHandler = (context: QContext) => AssistantMessage | undefined | Promise<AssistantMessage | undefined>;

export interface ExecQ extends Scripted {
  // The user messages of every request, in call order (all briefs).
  readonly requests: string[][];
  // How many tool results each request carried, in call order.
  readonly toolResultsAt: number[];
  lastRequest(): string[];
  callsOf(brief: string): number;
}

// The Executor's model. The handler plans a step; `undefined` falls back to the default: after a tool result the run
// ends with text, any other request reports `ready` with `RESULT:<brief>`. An answer or follow-up (a user message)
// therefore ends the Ticket, as in the S4 kit.
export function execForQuestions(handler: QHandler = () => undefined): ExecQ {
  const requests: string[][] = [];
  const toolResultsAt: number[] = [];
  const calls: Last[] = [];
  const conversations: Last[][] = [];
  const perBrief = new Map<string, number>();
  const waiters: { count: number; resolve: () => void }[] = [];
  return {
    calls,
    conversations,
    requests,
    toolResultsAt,
    lastRequest: () => requests.at(-1) ?? [],
    callsOf: (brief) => perBrief.get(brief) ?? 0,
    whenCalls(count) {
      if (calls.length >= count) return Promise.resolve();
      return new Promise((resolve) => waiters.push({ count, resolve }));
    },
    factory: async (context) => {
      const users = userTexts(context.messages);
      const brief = users[0] ?? "";
      const last = lastOf(context.messages);
      const index = perBrief.get(brief) ?? 0;
      perBrief.set(brief, index + 1);
      const toolResults = context.messages.filter((message) => message.role === "toolResult").length;
      requests.push(users);
      toolResultsAt.push(toolResults);
      calls.push(last);
      conversations.push(conversationOf(context.messages));
      for (const waiter of waiters) if (calls.length >= waiter.count) waiter.resolve();
      const planned = await handler({ brief, last, index, first: last.role === "user" && last.text === brief, toolResults, users });
      if (planned) return planned;
      if (last.role === "toolResult") return say("finished");
      return rep({ state: "ready", text: resultFor(brief), evidence: "checked" });
    },
  };
}

// ---------------------------------------------------------------- the scripted Main

const messageOf = (relay: string): string => relay.slice(relay.indexOf("\n\n") + 2);

export interface MainQ extends Scripted {
  // The result text of every deliver tool call, in order.
  readonly deliverResults: string[];
  // Every Report relay Main saw, parsed.
  relays(): { readonly ticketId: string; readonly thread: string; readonly body: string; readonly lines: ReturnType<typeof parseReportLines> }[];
  whenRelays(count: number): Promise<void>;
}

// Reads only the machine-consumed fields of the relay text. The person's text decides what Main does:
//   ANSWER:<ticketId>      deliver with answers = the FIRST question on that ticket's card
//   ANSWERALL:<ticketId>   deliver with answers = every question on that ticket's card
//   ASK:<ticketId>:<ids>   deliver with exactly these ids (comma separated; empty: no answers), whatever the card says
//   PLAIN:<ticketId>       deliver without answers
//   NEW:                   create a ticket;  QUICK: reply only;  anything else: do nothing (the answer is never linked)
// After a deliver result it replies once in the message's thread. A Report relay becomes one reply in the report's thread:
// the body, then one line per question it carries.
export function mainForAnswers(): MainQ {
  let pendingThread: string | undefined;
  const deliverResults: string[] = [];
  const inner = scripted((last: Last) => {
    if (last.role === "toolResult") {
      if (pendingThread === undefined) return say("ok");
      deliverResults.push(last.text);
      const threadKey = pendingThread;
      pendingThread = undefined;
      return call("reply", { threadKey, text: ACK });
    }
    const trigger = parseTrigger(last.text);
    if (trigger) {
      const message = messageOf(last.text);
      const { cards } = parseCandidates(last.text);
      const deliverTo = (ticketId: string, answers?: readonly string[]) => {
        pendingThread = trigger.thread;
        return call("deliver", { triggerRef: trigger.ref, ticketId, ...(answers === undefined ? {} : { answers: [...answers] }) });
      };
      const idsOn = (ticketId: string): string[] => (cards.find((card) => card.ticketId === ticketId)?.question ?? []).map((question) => question.id);
      const all = /^ANSWERALL:(\S+)/.exec(message);
      if (all) return deliverTo(all[1]!, idsOn(all[1]!));
      const one = /^ANSWER:(\S+)/.exec(message);
      if (one) return deliverTo(one[1]!, idsOn(one[1]!).slice(0, 1));
      const explicit = /^ASK:([^:\s]+):(\S*)/.exec(message);
      if (explicit) return deliverTo(explicit[1]!, explicit[2] === "" ? undefined : explicit[2]!.split(","));
      const plain = /^PLAIN:(\S+)/.exec(message);
      if (plain) return deliverTo(plain[1]!);
      if (message.startsWith("NEW:")) return call("create_ticket", { triggerRef: trigger.ref, brief: message });
      if (message.startsWith("QUICK:")) return call("reply", { threadKey: trigger.thread, text: "noted" });
      return say("ok");
    }
    const fault = /^\[fault ticket (\S+)\] reply in thread (\S+)/.exec(last.text);
    if (fault) return call("reply", { threadKey: fault[2]!, text: `FAULT:${ticketIdFrom(fault[1]!)}` });
    const report = parseReport(last.text);
    if (report) {
      const relay = /^reportRef=(\S+) threadKey=(\S+)$/m.exec(last.text);
      if (relay) return call("reply", { reportRef: relay[1]!, threadKey: relay[2]! });
      const lines = parseReportLines(last.text);
      return call("reply", { threadKey: report.thread, text: [report.body, ...lines.questions.map((question) => askLine(question.id, question.text))].join("\n") });
    }
    return say("ok");
  });
  const relays = () =>
    inner.calls.flatMap((last) => {
      const report = parseReport(last.text);
      return report ? [{ ...report, lines: parseReportLines(last.text) }] : [];
    });
  const seen = (count: number): boolean => relays().length >= count;
  return {
    ...inner,
    deliverResults,
    relays,
    async whenRelays(count) {
      while (!seen(count)) await withTimeout(inner.whenCalls(inner.calls.length + 1), `${count} relayed Reports`);
    },
  };
}

// The numbered line a core-rendered question card carries: how a test counts "the person was asked once".
export const askLine = (_id: string, text: string): string => `1. ${text}`;

/** The exact raw channel text of a core-rendered question card (the test channel does not render emphasis markers). */
export const askCard = (state: "progress" | "blocked", body: string, text: string): string =>
  `${statusEmphasisPrefix(state, body, "en")}${body}\n\n${askLine("q1", text)}\nReply with a number, no selection or a comment.`;

// ---------------------------------------------------------------- reading the world

export async function viewOf(pivot: Started, ticketId: string) {
  const view = await pivot.core.read({ kind: "ticket", ticketId });
  assert.ok(view, `Ticket ${ticketId} exists`);
  return view;
}

export async function statusOf(pivot: Started, ticketId: string): Promise<TicketStatus> {
  return (await viewOf(pivot, ticketId)).status;
}

export const questionIds = async (pivot: Started, ticketId: string): Promise<string[]> => (await viewOf(pivot, ticketId)).questions.map((question) => question.id);

export function waitStatus(pivot: Started, telemetry: ObservedTelemetry, ticketId: string, status: TicketStatus): Promise<void> {
  if (status === "idle") return waitIdleReport(pivot.core, ticketId);
  return telemetry.waitFor(async () => (await statusOf(pivot, ticketId)) === status, `Ticket ${ticketId} to read ${status}`);
}

// Parses the status line and question list the report tool appends to its result text.
export function parseStatusLine(toolResult: string): { readonly status: string | undefined; readonly questions: { readonly id: string; readonly blocking: boolean; readonly text: string }[] } {
  const status = /; status (\S+?)(?:;|$)/.exec(toolResult)?.[1];
  const list = /; open questions: (.*)$/.exec(toolResult)?.[1];
  const questions = (list === undefined ? [] : list.split("; ")).flatMap((item) => {
    const match = /^(\S+) \((blocking|non-blocking)\) (".*")$/.exec(item);
    return match ? [{ id: match[1]!, blocking: match[2] === "blocking", text: JSON.parse(match[3]!) as string }] : [];
  });
  return { status, questions };
}

export const countOf = (texts: readonly string[], needle: string): number => texts.filter((text) => text.includes(needle)).length;

// ---------------------------------------------------------------- an Executor extension with the self-check loop

// The durable extension's nudge loop, as the contract defines it (extension-api SelfCheckInput), on top of recovery-kit's
// profileExecutor: a run that ended without a Report is nudged twice under fixed keys, then the extension reports `failed`.
// The core tests cannot import the real extension, so MX5 to MX7 use this copy of the rule.
export function selfCheckExecutor(base: ReturnType<typeof profileExecutor> = profileExecutor({ submit: true })) {
  const nudges: string[] = [];
  const loops: Promise<void>[] = [];
  const guarded = async (body: () => Promise<void>): Promise<void> => {
    try {
      await body();
    } catch {
      // The session was closed under the loop (a test ending or a crash); the real extension ends its loop the same way.
    }
  };
  const extension: ExecutorExtension = {
    ...base.extension,
    async start(assignment, context) {
      await base.extension.start(assignment, context);
      const conversation = context.conversation!;
      const first = await conversation.submit(assignment.brief, `assign:${assignment.number}`);
      loops.push(
        guarded(async () => {
          let run = first;
          for (let nudge = 1; ; nudge++) {
            const outcome = await run.outcome;
            if (outcome.reported || outcome.status === "aborted") return;
            if (nudge > 2) {
              await context.core.report({ ticketId: assignment.ticketId, state: "failed", text: "ended three runs without reporting" });
              return;
            }
            nudges.push(`nudge:${assignment.number}:${nudge}`);
            run = await conversation.submit("You ended without reporting; check your work and call report.", `nudge:${assignment.number}:${nudge}`);
          }
        }),
      );
    },
  };
  return { ...base, extension, nudges, whenIdle: () => Promise.all(loops).then(() => undefined) };
}

// ---------------------------------------------------------------- a world

export type ExecutorKit = ReturnType<typeof profileExecutor>;

interface AttentionOptions extends Pick<StartConfig, "testHooks" | "restartLimit" | "resumeWaitMs" | "now" | "compaction"> {
  readonly exec?: ExecQ;
  readonly main?: MainQ;
  readonly executor?: ExecutorKit;
}

export interface AttentionWorld {
  readonly pivot: Started;
  readonly main: MainQ;
  readonly exec: ExecQ;
  readonly executor: ExecutorKit;
  readonly telemetry: ObservedTelemetry;
  // A new Ticket with the brief; resolves once the Executor extension was started for it.
  ticket(brief?: string): Promise<{ readonly ticketId: string; readonly startThread: string }>;
  // The person posts in a Ticket thread.
  say(thread: string, text: string): ReturnType<typeof post>;
}

export async function withAttention(options: AttentionOptions, body: (world: AttentionWorld) => Promise<void>): Promise<void> {
  const main = options.main ?? mainForAnswers();
  const exec = options.exec ?? execForQuestions();
  const executor = options.executor ?? profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  const pivot = await startPivot({
    main,
    exec,
    executor: executor.extension,
    telemetry,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.testHooks ? { testHooks: options.testHooks } : {}),
    ...(options.restartLimit === undefined ? {} : { restartLimit: options.restartLimit }),
    ...(options.resumeWaitMs === undefined ? {} : { resumeWaitMs: options.resumeWaitMs }),
    ...(options.compaction === undefined ? {} : { compaction: options.compaction }),
  });
  let started = 0;
  const world: AttentionWorld = {
    pivot,
    main,
    exec,
    executor,
    telemetry,
    async ticket(brief = "work") {
      const trigger = await pivot.messenger.emit({ text: `start ${brief}`, addressed: false });
      started += 1;
      const { ticketId, startThread } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief });
      await executor.whenStarted(started);
      return { ticketId, startThread };
    },
    say: (thread, text) => post(pivot, thread, text),
  };
  try {
    await body(world);
  } finally {
    await pivot.stop();
  }
}

// ---------------------------------------------------------------- crash and reopen

export type AttentionVariant =
  | "ask" // the Executor asks a non-blocking question in its first round and ends its run
  | "block" // the Executor reports blocked with a question and ends its run
  | "answer-ask" // as ask; the person answers (Main delivers with answers) and the crash is on the answer path
  | "answer-block" // as block; the same
  | "ready-open" // a question, then in the same run a ready Report with the question still open
  | "quiet-ask" // as ask; no crash: the process is closed once the Ticket sits in Attention
  | "quiet-block"; // as block; the same, in Blocked

export const askingVariant = (variant: AttentionVariant): boolean => variant.endsWith("ask") || variant === "ready-open";

function handlerFor(variant: AttentionVariant): QHandler {
  return (context) => {
    const { first, toolResults } = context;
    if (variant === "ready-open") {
      if (first) return rep({ state: "progress", text: ASK_BODY, question: QUESTION });
      return toolResults === 1 ? rep({ state: "ready", text: resultFor("work"), evidence: "checked" }) : undefined;
    }
    if (!first) return undefined;
    return askingVariant(variant)
      ? rep({ state: "progress", text: ASK_BODY, question: QUESTION })
      : rep({ state: "blocked", text: BLOCK_BODY, question: BLOCKING_QUESTION });
  };
}

export interface AttentionRecovered {
  readonly pivot: Started;
  readonly messenger: FakeMessenger;
  readonly telemetry: ObservedTelemetry;
  readonly storage: Storage;
  readonly main: MainQ;
  readonly exec: ExecQ;
  readonly executor: ExecutorKit;
  // `executor.conversations` under the `Recovered`-shaped name `recovery-kit`'s own stories carry, so an
  // `AttentionRecovered` needs no adapter to feed `assertQuietReopen`'s counters.
  readonly conversations: readonly ExecutorConversation[];
  readonly ticketId: string;
  readonly startThread: string;
  reopen(): Promise<AttentionRecovered>;
}

// Cumulative, caller-named counts a quiet reopen must move by zero (recovery-kit's `assertQuietReopen`): `main`/`exec`
// Scripted calls and the executor's starts/deliveries, all shared across opens.
export const attentionCounters = (recovered: Pick<AttentionRecovered, "main" | "exec" | "executor">) => (): Record<string, number> => ({
  mainCalls: recovered.main.calls.length,
  execCalls: recovered.exec.calls.length,
  starts: recovered.executor.starts.length,
  deliveries: recovered.executor.deliveries.length,
});

const answered = (variant: AttentionVariant): boolean => variant.startsWith("answer-");

// Plays a Ticket that asks, killing the process at the named point (or closing it cleanly for the quiet variants), then
// reopens over the same storage and fakes. The answer path (answer-*) posts the person's answer before the kill.
interface AttentionStory {
  readonly main: MainQ;
  readonly exec: ExecQ;
  readonly executor: ExecutorKit;
  readonly storage: Storage;
  readonly messenger: FakeMessenger;
  readonly ticketId: string;
  readonly startThread: string;
  open(platform: FakeMessenger): Promise<AttentionRecovered>;
}

export async function crashAttention(point: FailpointName | undefined, hit: number, variant: AttentionVariant, restartLimit?: number): Promise<AttentionRecovered> {
  const story = await playAttention(point, hit, variant, restartLimit);
  return story.open(story.messenger.restart());
}

export async function playAttention(point: FailpointName | undefined, hit: number, variant: AttentionVariant, restartLimit?: number): Promise<AttentionStory> {
  const main = mainForAnswers();
  const exec = execForQuestions(handlerFor(variant));
  const executor = profileExecutor({ submit: true });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  const crash = point === undefined ? undefined : crashAt(point, hit);
  const telemetry = observedTelemetry();
  const first = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger,
    storage: crash ? crash.wrap(base) : shield(base),
    ...(crash ? { testHooks: crash.hooks } : {}),
    ...(restartLimit === undefined ? {} : { restartLimit }),
    telemetry,
  });
  const { ticketId, startThread } = await newTicket(first, () => executor.whenStarted(1));

  const quiescent = async (): Promise<void> => {
    await withTimeout(exec.whenCalls(2), "the Executor's question round and its closing request");
    await waitStatus(first, telemetry, ticketId, askingVariant(variant) ? "attention" : "blocked");
    await withTimeout(first.probe.mainIdle(), "Main to finish relaying");
  };
  if (answered(variant) || variant.startsWith("quiet-")) await quiescent();
  if (answered(variant)) void post(first, startThread, `ANSWER:${ticketId} ${ANSWER_TEXT}`).catch(() => undefined);
  if (crash) await fell(first, crash);
  else await first.stop();

  const open = async (platform: FakeMessenger): Promise<AttentionRecovered> => {
    const reopened = observedTelemetry();
    const pivot = await startPivot({
      main,
      exec,
      executor: executor.extension,
      messenger: platform,
      storage: shield(base),
      ...(restartLimit === undefined ? {} : { restartLimit }),
      telemetry: reopened,
    });
    return { pivot, messenger: platform, telemetry: reopened, storage: base, main, exec, executor, conversations: executor.conversations, ticketId, startThread, reopen: () => open(platform.restart()) };
  };
  return { main, exec, executor, storage: base, messenger, ticketId, startThread, open };
}

// Lets a recovered story run to its end: the answer (unless one was already posted, or the Ticket ends on its own), then
// the Ticket Completed and sealed.
export async function finishStory(recovered: AttentionRecovered, variant: AttentionVariant): Promise<void> {
  const { pivot, telemetry, ticketId, startThread } = recovered;
  if (!answered(variant) && variant !== "ready-open") await post(pivot, startThread, `ANSWER:${ticketId} ${ANSWER_TEXT}`);
  await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the Ticket to complete and seal");
  assert.equal(await pivot.probe.sealed(ticketId), true, "the Executor conversation is sealed");
  await telemetry.waitFor(async () => (await pivot.probe.pendingReceipts()).length === 0, "the receipts to settle");
  assert.deepEqual(await pivot.core.read({ kind: "open-tickets" }), []);
}

// Reopens over the same storage, killing every open at the given point, until the open period faults (restart limit).
// Returns the messenger of the open that saw the fault; that open is stopped.
export async function reopenKilling(point: FailpointName, loop: {
  readonly main: MainQ;
  readonly exec: ExecQ;
  readonly executor: ExecutorKit;
  readonly base: Storage;
  readonly messenger: FakeMessenger;
  readonly restartLimit: number;
  readonly ticketId: string;
}): Promise<FakeMessenger> {
  let messenger = loop.messenger;
  for (let kills = 0; ; kills++) {
    assert.ok(kills <= loop.restartLimit + 3, "the ticket faulted within the bound");
    messenger = messenger.restart();
    const crash = crashAt(point, 1);
    const telemetry = observedTelemetry();
    const opened = await startPivot({
      main: loop.main,
      exec: loop.exec,
      executor: loop.executor.extension,
      messenger,
      storage: crash.wrap(loop.base),
      testHooks: crash.hooks,
      restartLimit: loop.restartLimit,
      telemetry,
    }).then(
      (started) => ({ started }),
      (error: unknown) => ({ error }),
    );
    if ("error" in opened) {
      await crash.hit;
      continue;
    }
    const faulted = async (): Promise<boolean> => (await opened.started.core.read({ kind: "ticket", ticketId: loop.ticketId }))?.status === "faulted";
    const outcome = await Promise.race([
      crash.hit.then(() => "crashed" as const),
      telemetry.waitFor(faulted, "the ticket to fault").then(() => "faulted" as const),
    ]);
    if (outcome === "crashed") {
      await fell(opened.started, crash);
      continue;
    }
    await withTimeout(opened.started.probe.mainIdle(), "Main to tell the person");
    await opened.started.stop();
    return messenger;
  }
}

export { deferred };
