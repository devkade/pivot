import type { FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import type { Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import type { Trigger } from "@pivot/extension-api";
import { BLOCKING_QUESTION, execForQuestions, mainForAnswers, QUESTION, rep, round, waitStatus, type ExecQ } from "./attention-kit.ts";
import { deliverInput, OTHER_THREAD, periodsSettled, post, userTexts } from "./follow-kit.ts";
import { call, conversationOf, deferred, lastOf, observedTelemetry, parseTrigger, relayNames, say, SOURCE, startPivot, withTimeout, type Last, type ObservedTelemetry, type Scripted, type Started } from "./kit.ts";
import { parseTicketList } from "./read-format.ts";
import { profileExecutor, shield } from "./recovery-kit.ts";

export { OTHER_THREAD, SOURCE };

export const T0 = 1_700_000_000_000;

export interface Clock {
  readonly now: () => number;
  set(time: number): void;
  advance(ms: number): number;
}

export function clockAt(start = T0): Clock {
  let time = start;
  return {
    now: () => time,
    set(next) {
      time = next;
    },
    advance(ms) {
      time += ms;
      return time;
    },
  };
}

// What a Ticket's scripted Executor does with its brief.
export type Kind = "working" | "attention" | "blocked" | "idle" | "completed" | "dropped" | "stopped" | "resumable" | "verbose" | "wide" | "news";

const HOLDS = new Set<Kind>(["working", "stopped"]);

function untilAborted(signal: AbortSignal | undefined, release: Promise<void>): Promise<void> {
  const aborted = new Promise<void>((resolve) => {
    if (signal === undefined || signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
  return Promise.race([aborted, release]);
}

export const VERBOSE_QUESTIONS = 8;
export const NEWS_NOTE = "the brief's premise changed: the config file is gone";

// `working` and `stopped` Tickets hold their model call until the conversation is aborted or `release` settles;
// `resumable` completes once and holds the run that a follow-up starts; `verbose` reports eight long questions in one round;
// `news` sends a news report (the progress tool's `note`) and then completes.
export function execForReads(kinds: ReadonlyMap<string, Kind>, release: Promise<void>): ExecQ {
  const inner = execForQuestions((context) => {
    if (kinds.get(context.brief) === "news" && context.toolResults === 1) return rep({ state: "ready", text: "done after the note", evidence: "checked" });
    if (!context.first) return undefined;
    switch (kinds.get(context.brief)) {
      case "news":
        return call("progress", { step: "reading the brief", note: NEWS_NOTE });
      case "attention":
        return rep({ state: "progress", text: "did the easy part", question: QUESTION });
      case "blocked":
        return rep({ state: "blocked", text: "cannot go on without the range", question: BLOCKING_QUESTION });
      case "idle":
        return rep({ state: "idle", text: "waiting for the build" });
      case "dropped":
        return rep({ state: "dropped", text: "nothing to do here" });
      case "wide":
        return round(
          ...Array.from({ length: VERBOSE_QUESTIONS }, (_, index) => ({
            state: "progress" as const,
            text: `step ${index}`,
            question: `${"q".repeat(200)} ${index}`,
          })),
        );
      case "verbose":
        return round(
          ...Array.from({ length: VERBOSE_QUESTIONS }, (_, index) => ({
            state: "progress" as const,
            text: `${"r".repeat(5000)} ${index}`,
            question: `${"q".repeat(1500)} ${index}`,
          })),
        );
      default:
        return undefined;
    }
  });
  const factory: FauxResponseFactory = async (...args) => {
    const [context, options] = args;
    const users = userTexts(context.messages);
    const kind = kinds.get(users[0] ?? "");
    if (kind !== undefined && (HOLDS.has(kind) || (kind === "resumable" && users.length > 1))) {
      await untilAborted(options?.signal, release);
      return say("aborted");
    }
    return inner.factory(...args);
  };
  return { ...inner, factory };
}

const messageOf = (relay: string): string => relay.slice(relay.indexOf("\n\n") + 2);

export interface MainReads extends Scripted {
  // The text of every tool result Main saw, in order.
  readonly results: string[];
  // The text of the results of the read calls a `CALL:` or `STATUS?` message made, in order.
  readonly readResults: string[];
  whenReadResults(count: number): Promise<void>;
  // Resolves with the first tool result (past or future) the predicate accepts.
  whenResult(predicate: (text: string) => boolean): Promise<string>;
}

// Besides everything mainForAnswers does:
//   CALL:<tool> <json args>   call that tool once, then reply in the message's thread with its result text
//   STATUS?                   call find_tickets with no arguments, then reply `ids: <the ticket ids it listed>`
export function mainForReads(): MainReads {
  const answers = mainForAnswers();
  const calls: Last[] = [];
  const conversations: Last[][] = [];
  const results: string[] = [];
  const readResults: string[] = [];
  const callWaiters: { count: number; resolve: () => void }[] = [];
  const resultWaiters: { count: number; resolve: () => void }[] = [];
  const matchWaiters: { predicate: (text: string) => boolean; resolve: (text: string) => void }[] = [];
  let pending: { readonly thread: string; readonly mode: "text" | "ids" } | undefined;
  let recorded = 0;

  const factory: FauxResponseFactory = async (...args) => {
    const [context] = args;
    const last = lastOf(context.messages);
    calls.push(last);
    conversations.push(conversationOf(context.messages));
    for (const waiter of callWaiters) if (calls.length >= waiter.count) waiter.resolve();

    // A tool result is not always the last message: create_ticket's acknowledgement lands after it.
    const tools = context.messages.filter((message) => message.role === "toolResult");
    if (tools.length < recorded) recorded = tools.length;
    for (const message of tools.slice(recorded)) {
      const text = lastOf([message]).text;
      results.push(text);
      for (const waiter of matchWaiters) if (waiter.predicate(text)) waiter.resolve(text);
    }
    recorded = tools.length;

    if (last.role === "toolResult") {
      if (pending) {
        const mine = pending;
        pending = undefined;
        readResults.push(last.text);
        for (const waiter of resultWaiters) if (readResults.length >= waiter.count) waiter.resolve();
        const text = mine.mode === "ids" ? `ids: ${parseTicketList(last.text).items.map((item) => item.ticketId).join(",")}` : last.text;
        return call("reply", { threadKey: mine.thread, text });
      }
      return answers.factory(...args);
    }
    const trigger = parseTrigger(last.text);
    if (trigger) {
      const message = messageOf(last.text);
      const command = /^CALL:(\w+)(?: (.*))?$/s.exec(message);
      if (command) {
        pending = { thread: trigger.thread, mode: "text" };
        return call(command[1]!, command[2] === undefined ? {} : (JSON.parse(command[2]) as Parameters<typeof call>[1]));
      }
      if (message.startsWith("STATUS?")) {
        pending = { thread: trigger.thread, mode: "ids" };
        return call("find_tickets", {});
      }
    }
    return answers.factory(...args);
  };

  return {
    calls,
    conversations,
    results,
    readResults,
    factory,
    whenCalls(count) {
      if (calls.length >= count) return Promise.resolve();
      return new Promise((resolve) => callWaiters.push({ count, resolve }));
    },
    whenResult(predicate) {
      const known = results.find(predicate);
      if (known !== undefined) return Promise.resolve(known);
      return withTimeout(new Promise<string>((resolve) => matchWaiters.push({ predicate, resolve })), "a matching tool result");
    },
    whenReadResults(count) {
      if (readResults.length >= count) return Promise.resolve();
      return new Promise((resolve) => resultWaiters.push({ count, resolve }));
    },
  };
}

export interface ReadWorld {
  readonly pivot: Started;
  readonly main: MainReads;
  readonly exec: ExecQ;
  readonly telemetry: ObservedTelemetry;
  readonly clock: Clock;
  readonly kinds: Map<string, Kind>;
  readonly parts: SharedParts;
  // Lets every held model call return without a Report.
  release(): void;
  // A new Ticket whose Executor plays `kind`; resolves once the Ticket reads as that kind (a `stopped` one is stopped).
  ticket(brief: string, kind?: Kind): Promise<{ readonly ticketId: string; readonly startThread: string; readonly trigger: Trigger }>;
  // Posts `CALL:<tool> <args>` in the channel and resolves with the tool's result text.
  call(tool: string, args?: Record<string, unknown>): Promise<string>;
  // Delivers a message posted in `thread` to the Ticket.
  deliver(ticketId: string, thread: string, text: string, attachThread?: boolean): Promise<Trigger>;
  // A message in `OTHER_THREAD` pointing at the Ticket's Start Thread, delivered with attachThread: the Ticket follows OTHER_THREAD.
  attach(ticketId: string, startThread: string): Promise<void>;
}

// Everything that survives a reopen: the fakes, the storage and the clock.
export interface SharedParts {
  readonly clock: Clock;
  readonly kinds: Map<string, Kind>;
  readonly main: MainReads;
  readonly exec: ExecQ;
  readonly executor: ReturnType<typeof profileExecutor>;
  readonly storage: Storage;
  readonly messenger: FakeMessenger;
  readonly released: ReturnType<typeof deferred<void>>;
}

export function sharedParts(): SharedParts {
  const clock = clockAt();
  const kinds = new Map<string, Kind>();
  const released = deferred<void>();
  return {
    clock,
    kinds,
    main: mainForReads(),
    exec: execForReads(kinds, released.promise),
    executor: profileExecutor({ submit: true }),
    storage: new MemoryStorage(),
    messenger: createFakeMessenger({ now: clock.now }),
    released,
  };
}

export interface ReadOptions {
  readonly restartLimit?: number;
  readonly parts?: SharedParts;
  // The instance's display zone; absent: UTC, what every read-tool test parsed before.
  readonly timeZone?: string;
}

export async function withReads(options: ReadOptions, body: (world: ReadWorld) => Promise<void>): Promise<void> {
  const parts = options.parts ?? sharedParts();
  const { clock, kinds, main, exec, executor } = parts;
  const telemetry = observedTelemetry();
  const pivot = await startPivot({
    main,
    exec,
    executor: executor.extension,
    messenger: parts.messenger,
    storage: shield(parts.storage),
    telemetry,
    now: clock.now,
    ...(options.restartLimit === undefined ? {} : { restartLimit: options.restartLimit }),
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
  });
  let started = 0;
  const world: ReadWorld = {
    pivot,
    main,
    exec,
    telemetry,
    clock,
    kinds,
    parts,
    release: () => parts.released.resolve(),
    async ticket(brief, kind = "completed") {
      kinds.set(brief, kind);
      const trigger = await pivot.messenger.emit({ text: `start ${brief}`, addressed: false });
      started += 1;
      const { ticketId, startThread } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief });
      await executor.whenStarted(started);
      if (kind === "attention" || kind === "blocked" || kind === "idle" || kind === "working" || kind === "verbose" || kind === "wide") {
        await waitStatus(pivot, telemetry, ticketId, kind === "verbose" || kind === "wide" ? "attention" : kind);
        if (kind === "verbose" || kind === "wide") {
          await telemetry.waitFor(
            async () => ((await pivot.core.read({ kind: "ticket", ticketId }))?.questions.length ?? 0) === VERBOSE_QUESTIONS,
            `Ticket ${ticketId} to hold all its questions`,
          );
          if (kind === "wide") {
            const lastStep = `step ${VERBOSE_QUESTIONS - 1}`;
            await telemetry.waitFor(
              async () => main.calls.some((last) => relayNames(last.text, ticketId) && last.text.includes(lastStep)),
              `Main to see the last Report of ${ticketId}`,
            );
          }
        }
      } else if (kind === "stopped") {
        await pivot.core.stop({ ticketId });
        await waitStatus(pivot, telemetry, ticketId, "stopped");
      } else {
        await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), `Ticket ${ticketId} to end and seal`);
      }
      await withTimeout(pivot.probe.mainIdle(), "Main to finish the Report relays");
      return { ticketId, startThread, trigger };
    },
    async call(tool, args = {}) {
      const before = main.readResults.length;
      await pivot.messenger.emit({ text: `CALL:${tool} ${JSON.stringify(args)}`, addressed: true });
      await withTimeout(main.whenReadResults(before + 1), `the ${tool} result`);
      await withTimeout(pivot.probe.mainIdle(), "Main to finish the call");
      return main.readResults[before]!;
    },
    async deliver(ticketId, thread, text, attachThread) {
      const trigger = await post(pivot, thread, text);
      await pivot.core.deliver(deliverInput(ticketId, trigger, attachThread));
      return trigger;
    },
    async attach(ticketId, startThread) {
      const link = await post(pivot, OTHER_THREAD, `see {thread:${startThread}}`);
      const result = await pivot.core.deliver(deliverInput(ticketId, link, true));
      if (!result.attached) throw new Error("expected the thread to be attached");
    },
  };
  try {
    await body(world);
  } finally {
    await pivot.stop();
  }
}

export async function ticketsOf(pivot: Started, query: { where?: Parameters<Started["core"]["read"]>[0] extends infer Q ? (Q extends { kind: "tickets"; where?: infer W } ? W : never) : never; limit?: number; cursor?: string } = {}) {
  return pivot.core.read({ kind: "tickets", ...query });
}
