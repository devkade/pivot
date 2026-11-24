import { request as httpRequest, type IncomingMessage } from "node:http";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { InMemoryTelemetryContext, type SpanOptions, type TelemetryContext, type TelemetrySpan } from "@earendil-works/pi-telemetry";

export type Last = { readonly role: string; readonly text: string };

function lastOf(messages: readonly Message[]): Last {
  const last = messages.findLast((message) => (message.role as string) !== "system");
  if (!last) return { role: "none", text: "" };
  const content = last.content as string | { type: string; text?: string }[];
  const text = typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
  return { role: last.role, text };
}

export const say = (text: string): AssistantMessage => fauxAssistantMessage([fauxText(text)]);
export const call = (name: string, args: Parameters<typeof fauxToolCall>[1]): AssistantMessage =>
  fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

export function parseTrigger(text: string): { ref: string } | undefined {
  const match = /^\[trigger (\S+)\] /.exec(text);
  return match ? { ref: match[1]! } : undefined;
}

export interface Scripted {
  readonly factory: FauxResponseFactory;
  readonly calls: Last[];
  whenCalls(count: number): Promise<void>;
}

export function scripted(router: (last: Last) => AssistantMessage): Scripted {
  const calls: Last[] = [];
  const waiters: { count: number; resolve: () => void }[] = [];
  return {
    calls,
    factory: async (context) => {
      const last = lastOf(context.messages);
      calls.push(last);
      for (const waiter of waiters) if (calls.length >= waiter.count) waiter.resolve();
      return router(last);
    },
    whenCalls(count) {
      if (calls.length >= count) return Promise.resolve();
      return withTimeout(new Promise<void>((resolve) => waiters.push({ count, resolve })), `${count} model calls`);
    },
  };
}

// `reasoning`: both models take thinking levels beyond "off", which a picker and a clamp behave differently against.
export function fauxModels(main: Scripted, exec?: Scripted, options: { readonly reasoning?: boolean } = {}) {
  const thinking = options.reasoning === true ? { reasoning: true } : {};
  const models = createModels();
  // A non-zero cost on main-1 only, so a catalogue test can tell a model that has one from exec-1's faux default of all zeros.
  const mainFaux = fauxProvider({ provider: "faux-main", api: "faux-main", models: [{ id: "main-1", ...thinking, cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } }] });
  const execFaux = fauxProvider({ provider: "faux-exec", api: "faux-exec", models: [{ id: "exec-1", ...thinking }] });
  models.setProvider(mainFaux.provider);
  models.setProvider(execFaux.provider);
  mainFaux.setResponses(Array.from({ length: 200 }, () => main.factory));
  execFaux.setResponses(Array.from({ length: 200 }, () => exec?.factory ?? (() => say("unused"))));
  return {
    models,
    mainModel: { provider: "faux-main", modelId: "main-1" },
    executorModel: { provider: "faux-exec", modelId: "exec-1" },
  };
}

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export function withTimeout<T>(promise: Promise<T>, what: string, ms = 15_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}


// An in-memory telemetry context that can await ended spans by name.
export interface ObservedTelemetry extends TelemetryContext {
  waitEnded(name: string, count?: number): Promise<void>;
}

export function observedTelemetry(): ObservedTelemetry {
  const inner = new InMemoryTelemetryContext();
  const ended = new Map<string, number>();
  const waiters: { name: string; count: number; resolve: () => void }[] = [];
  return {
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

export const loopback = (server: { readonly port: number }, extra: Record<string, string> = {}): Record<string, string> => ({ host: `127.0.0.1:${server.port}`, ...extra });

export interface Answer {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly text: string;
  json(): unknown;
  close?(): void;
}

// node:http, not fetch: fetch owns the Host header, and the door is about what a Host header may claim.
export function send(port: number, path: string, options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: string; readonly stream?: boolean } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: options.headers ?? {}, setHost: false }, (res: IncomingMessage) => {
      const answer = (text: string): Answer => ({ status: res.statusCode ?? 0, headers: res.headers, text, json: () => JSON.parse(text) as unknown });
      if (options.stream === true) {
        // Left open: the stream bound is only observable while the first stream is still live.
        res.on("data", () => undefined);
        resolve({ ...answer(""), close: () => res.destroy() });
        return;
      }
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (text += chunk));
      res.on("end", () => resolve(answer(text)));
    });
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}
