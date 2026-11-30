import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { InMemoryTelemetryContext, type SpanOptions, type TelemetryContext, type TelemetrySpan } from "@earendil-works/pi-telemetry";
import { ticketIdFrom } from "@pivot/core";

export type Msg = { readonly role: string; readonly text: string };

export function withTimeout<T>(promise: Promise<T>, what: string, ms = 20_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Polls a synchronous predicate (a fake's in-memory state, no change event to await) until it holds or the timeout fires.
export function pollUntil(predicate: () => boolean, what: string, ms = 20_000): Promise<void> {
  if (predicate()) return Promise.resolve();
  let timer: ReturnType<typeof setInterval>;
  const poll = new Promise<void>((resolve) => {
    timer = setInterval(() => {
      if (predicate()) resolve();
    }, 10);
  }).finally(() => clearInterval(timer));
  return withTimeout(poll, what, ms);
}

function textOf(message: Message): string {
  const content = message.content as string | { type: string; text?: string }[];
  return typeof content === "string" ? content : content.flatMap((p) => (p.type === "text" ? [p.text ?? ""] : [])).join("");
}

export const say = (text: string): AssistantMessage => fauxAssistantMessage([fauxText(text)]);
export const call = (name: string, args: Parameters<typeof fauxToolCall>[1]): AssistantMessage =>
  fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

// The core's relay formats (packages/core/src/receive.ts and report.ts).
export function parseTrigger(text: string): { ref: string; thread: string; body: string } | undefined {
  const match = /^\[trigger (\S+)\] .* in thread (\S+)\n?([\s\S]*)$/.exec(text);
  return match ? { ref: match[1]!, thread: match[2]!, body: match[3]!.trim() } : undefined;
}
// The Ticket a Main call was just told it opened: create_ticket's result, or the core's `[ticket … created …]` entry that
// follows it in the same request (whichever a scripted Main sees last). Only a new Ticket, never `already existed`.
export function openedIn(last: { readonly role: string; readonly text: string }): { readonly thread: string } | undefined {
  const match =
    last.role === "toolResult" ? /^ticket \S+ created; its thread is (\S+);/.exec(last.text) : last.role === "user" ? /^\[ticket \S+ created from \S+; its thread is (\S+)\]/.exec(last.text) : null;
  return match ? { thread: match[1]! } : undefined;
}
export function parseReport(text: string): { ticketId: string; thread: string; body: string } | undefined {
  const match = /^\[report ticket (\S+)\] state: \w+; reply in thread (\S+)\n([^\n]*)/.exec(text);
  // The header shows `<slug>-<ticketId>`; the bare id is what the core and the assertions name.
  return match ? { ticketId: ticketIdFrom(match[1]!), thread: match[2]!, body: match[3]! } : undefined;
}

export interface Scripted {
  readonly factory: FauxResponseFactory;
  // The last non-system message of every model call, in order.
  readonly calls: Msg[];
  whenCalls(count: number): Promise<void>;
}

// router gets every message of the call (system dropped), so a script can see its whole conversation.
export function scripted(router: (messages: readonly Msg[], signal?: AbortSignal) => AssistantMessage | Promise<AssistantMessage>): Scripted {
  const calls: Msg[] = [];
  const waiters: { count: number; resolve: () => void }[] = [];
  return {
    calls,
    factory: async (context, options) => {
      const messages = context.messages.filter((m) => (m.role as string) !== "system").map((m) => ({ role: m.role, text: textOf(m) }));
      calls.push(messages.at(-1) ?? { role: "none", text: "" });
      for (const waiter of waiters) if (calls.length >= waiter.count) waiter.resolve();
      return router(messages, options?.signal);
    },
    whenCalls(count) {
      if (calls.length >= count) return Promise.resolve();
      return withTimeout(new Promise<void>((resolve) => waiters.push({ count, resolve })), `${count} model calls`);
    },
  };
}

export function fauxModels(main: Scripted, exec: Scripted) {
  const models = createModels();
  const mainFaux = fauxProvider({ provider: "faux-main", api: "faux-main", models: [{ id: "main-1" }] });
  const execFaux = fauxProvider({ provider: "faux-exec", api: "faux-exec", models: [{ id: "exec-1" }] });
  models.setProvider(mainFaux.provider);
  models.setProvider(execFaux.provider);
  mainFaux.setResponses(Array.from({ length: 300 }, () => main.factory));
  execFaux.setResponses(Array.from({ length: 300 }, () => exec.factory));
  return {
    execFaux,
    config: { models, mainModel: { provider: "faux-main", modelId: "main-1" }, executorModel: { provider: "faux-exec", modelId: "exec-1" } },
  };
}

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// An in-memory telemetry context that can await ended spans by name.
export interface ObservedTelemetry extends TelemetryContext {
  readonly inner: InMemoryTelemetryContext;
  waitEnded(name: string, count?: number): Promise<void>;
}

export function observedTelemetry(): ObservedTelemetry {
  const inner = new InMemoryTelemetryContext();
  const ended = new Map<string, number>();
  const waiters: { name: string; count: number; resolve: () => void }[] = [];
  return {
    inner,
    get metrics() {
      return inner.metrics;
    },
    get propagation() {
      return inner.propagation;
    },
    startSpan<T>(options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>): Promise<T> {
      return inner.startSpan(options, async (span) => {
        try {
          return await callback(span);
        } finally {
          const count = (ended.get(options.name) ?? 0) + 1;
          ended.set(options.name, count);
          for (const waiter of waiters) if (waiter.name === options.name && count >= waiter.count) waiter.resolve();
        }
      });
    },
    waitEnded(name, count = 1) {
      if ((ended.get(name) ?? 0) >= count) return Promise.resolve();
      return withTimeout(new Promise<void>((resolve) => waiters.push({ name, count, resolve })), `${count} ended ${name} span(s)`);
    },
  };
}
