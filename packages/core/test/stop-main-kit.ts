import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { resultOf } from "./concurrent-kit.ts";
import { mainForFollowUps } from "./follow-kit.ts";
import { call, conversationOf, deferred, lastOf, observedTelemetry, parseReport, parseTrigger, say, withTimeout, type Last, type ObservedTelemetry, type Scripted, type Started } from "./kit.ts";
import { gatedExec, hooksOf, startStopPivot, stopExecutor, type GatedExec, type StopExecutor, type WorldOptions } from "./stop-kit.ts";
import { ticketIdFrom } from "../src/slug.ts";

const messageOf = (relay: string): string => relay.slice(relay.indexOf("\n\n") + 2);

export type StopTool = "stop_ticket";

// The whole decision table for the one tool: a person's message `STOP:<id>`. Nothing else (a Report, a fault, a timer
// or Watchdog Trigger) ever maps to stop_ticket.
export function decide(relayText: string): { readonly tool: StopTool; readonly ticketId: string; readonly thread: string } | undefined {
  const trigger = parseTrigger(relayText);
  if (!trigger) return undefined;
  const match = /^STOP:(\S*)/.exec(messageOf(relayText));
  if (!match) return undefined;
  return { tool: "stop_ticket", ticketId: match[1]!, thread: trigger.thread };
}

export interface ToolResultSeen {
  readonly tool: string;
  readonly text: string;
  readonly isError: boolean;
}

export interface MainStops extends Scripted {
  readonly results: ToolResultSeen[];
  readonly decisions: { readonly tool: StopTool; readonly ticketId: string; readonly relay: string }[];
}

export interface MainStopsOptions {
  // The Start Thread of a ticket, as Main would read it from the candidate card; a request from another thread gets a
  // second reply there.
  readonly startThreadOf?: (ticketId: string) => string | undefined;
  // Stands in for a Durable replay of the safe tool call (a crash after the stop, before the reply): the first
  // stop_ticket result is followed by the same call again before the reply.
  readonly replayStop?: boolean;
  // Answers every relay the two tools do not handle; mainForFollowUps when absent.
  readonly fallback?: Scripted;
}

export const replyTextFor = (_tool: StopTool, ticketId: string): string => `STOPPED:${ticketId}`;

// The tool result's ticket id (`ticket <slug>-<id> ...`, so the bare id is taken out), or the id Main asked about when the
// result is an error.
const ticketOfResult = (text: string, asked: string): string => {
  const shown = /^ticket (\S+) /.exec(text)?.[1];
  return shown === undefined ? asked : ticketIdFrom(shown);
};

// Scripted Main: `STOP:<id>` calls stop_ticket then reply with the result's ticket id; everything else (a relayed
// `failed` Report included) behaves as mainForFollowUps.
export function mainForStops(options: MainStopsOptions = {}): MainStops {
  const fallback = options.fallback ?? mainForFollowUps();
  const calls: Last[] = [];
  const conversations: Last[][] = [];
  const results: ToolResultSeen[] = [];
  const decisions: MainStops["decisions"] = [];
  const waiters: { count: number; resolve: () => void }[] = [];
  let pending: { tool: StopTool; ticketId: string; thread: string; replayed: boolean } | undefined;
  let replies: { threadKey: string; text: string }[] = [];
  return {
    calls,
    conversations,
    results,
    decisions,
    factory: async (...args) => {
      const [context] = args;
      const last = lastOf(context.messages);
      calls.push(last);
      conversations.push(conversationOf(context.messages));
      for (const waiter of waiters) if (calls.length >= waiter.count) waiter.resolve();
      const message = context.messages.at(-1) as (Message & { toolName?: string; isError?: boolean }) | undefined;
      if (last.role === "toolResult" && pending && message?.toolName === pending.tool) {
        results.push({ tool: pending.tool, text: last.text, isError: message.isError === true });
        if (options.replayStop && pending.tool === "stop_ticket" && !pending.replayed) {
          pending.replayed = true;
          return call("stop_ticket", { ticketId: pending.ticketId });
        }
        const ticketId = ticketOfResult(last.text, pending.ticketId);
        const text = replyTextFor(pending.tool, ticketId);
        replies = [{ threadKey: pending.thread, text }];
        const start = options.startThreadOf?.(ticketId);
        if (start !== undefined && start !== pending.thread) replies.push({ threadKey: start, text });
        pending = undefined;
      }
      if (last.role === "toolResult" && replies.length > 0) return call("reply", replies.shift()!);
      if (last.role === "toolResult" && message?.toolName === "reply") return say("ok");
      const decision = decide(last.text);
      if (decision) {
        decisions.push({ tool: decision.tool, ticketId: decision.ticketId, relay: last.text });
        pending = { ...decision, replayed: false };
        return call(decision.tool, { ticketId: decision.ticketId });
      }
      return fallback.factory(...args);
    },
    whenCalls(count) {
      if (calls.length >= count) return Promise.resolve();
      return new Promise((resolve) => waiters.push({ count, resolve }));
    },
  };
}

export type CallPlan = (last: Last, index: number) => AssistantMessage;

export const readyFor =
  (name: string): CallPlan =>
  (last, index) =>
    last.role === "toolResult" ? say("finished") : call("report", { state: "ready", text: index === 0 ? resultOf(name) : `${resultOf(name)}#${index}`, evidence: `checked ${name}` });

export interface PerCallExec extends Scripted {
  // Lets call `index` (0-based, counted per name, tool results included) of that name answer.
  release(name: string, index: number): void;
  // Lets every call of that name answer, now and later.
  open(name: string): void;
  whenCall(name: string, index: number): Promise<void>;
  callsOf(name: string): number;
}

// One faux provider serves every Executor conversation, so each call is routed on the name in the conversation's first
// `do <name>` user message. Every call waits until released or opened; an abort ends the wait with an aborted answer.
export function perCallExec(names: readonly string[], plans: Readonly<Record<string, CallPlan>> = {}): PerCallExec {
  const entries = new Map(
    names.map((name) => [name, { calls: 0, opened: false, gates: new Map<number, ReturnType<typeof deferred<void>>>(), waiters: [] as { index: number; resolve: () => void }[] }]),
  );
  const calls: Last[] = [];
  const conversations: Last[][] = [];
  const entryOf = (name: string) => {
    const entry = entries.get(name);
    if (!entry) throw new Error(`perCallExec: no plan for "${name}"`);
    return entry;
  };
  const gateOf = (name: string, index: number) => {
    const gates = entryOf(name).gates;
    if (!gates.has(index)) gates.set(index, deferred<void>());
    return gates.get(index)!;
  };
  return {
    calls,
    conversations,
    factory: async (context, streamOptions) => {
      const last = lastOf(context.messages);
      calls.push(last);
      conversations.push(conversationOf(context.messages));
      const name = context.messages.map((message) => /do (\S+)/.exec(textOf(message))?.[1]).find((found) => found !== undefined && entries.has(found)) ?? "";
      const entry = entryOf(name);
      const index = entry.calls++;
      for (const waiter of entry.waiters) if (entry.calls > waiter.index) waiter.resolve();
      if (!entry.opened) {
        const signal = streamOptions?.signal;
        const aborted = new Promise<"aborted">((resolve) => {
          if (signal?.aborted) resolve("aborted");
          else signal?.addEventListener("abort", () => resolve("aborted"), { once: true });
        });
        if ((await Promise.race([gateOf(name, index).promise.then(() => "released" as const), aborted])) === "aborted") {
          return fauxAssistantMessage("", { stopReason: "aborted" });
        }
      }
      return (plans[name] ?? readyFor(name))(last, index);
    },
    whenCalls() {
      throw new Error("perCallExec: use whenCall(name, index)");
    },
    release: (name, index) => gateOf(name, index).resolve(),
    open(name) {
      const entry = entryOf(name);
      entry.opened = true;
      for (const gate of entry.gates.values()) gate.resolve();
    },
    whenCall(name, index) {
      const entry = entryOf(name);
      if (entry.calls > index) return Promise.resolve();
      return withTimeout(new Promise<void>((resolve) => entry.waiters.push({ index, resolve })), `call ${index} of ${name}`, 15_000);
    },
    callsOf: (name) => entryOf(name).calls,
  };
}

const textOf = (message: Message): string => {
  if ((message.role as string) !== "user") return "";
  const content = message.content as string | { type: string; text?: string }[];
  return typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
};

export const isFailedRelay = (last: Last): boolean => parseReport(last.text) !== undefined && /^\[report ticket \S+\] state: failed/.test(last.text);

export interface MainStopWorld {
  readonly pivot: Started;
  readonly main: MainStops;
  readonly exec: GatedExec;
  readonly executor: StopExecutor;
  readonly telemetry: ObservedTelemetry;
}

export async function withMainStops(
  options: WorldOptions & MainStopsOptions,
  body: (world: MainStopWorld) => Promise<void>,
): Promise<void> {
  const main = mainForStops(options);
  const exec = gatedExec(options);
  const executor = stopExecutor();
  const telemetry = observedTelemetry();
  const pivot = await startStopPivot({
    main,
    exec,
    executor: executor.extension,
    telemetry,
    ...(options.holds ? { testHooks: hooksOf(...options.holds) } : {}),
    ...(options.stopWaitMs === undefined ? {} : { stopWaitMs: options.stopWaitMs }),
    ...(options.resumeWaitMs === undefined ? {} : { resumeWaitMs: options.resumeWaitMs }),
    ...(options.restartLimit === undefined ? {} : { restartLimit: options.restartLimit }),
    ...(options.onReport ? { onReport: options.onReport } : {}),
  });
  try {
    await body({ pivot, main, exec, executor, telemetry });
  } finally {
    await pivot.stop();
  }
}
