import type { AssistantMessage, JsonObject, Message } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { InMemoryTelemetryContext, type SpanOptions, type TelemetryContext, type TelemetrySpan } from "@earendil-works/pi-telemetry";
import { ticketIdFrom } from "@pivot/core";
import { within } from "@pivot/extension-api/testing";

export type Msg = { readonly role: string; readonly text: string };

// The shared waits (`@pivot/extension-api/testing`), under the names the e2e tests already use.
export { within as withTimeout };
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
      return within(new Promise<void>((resolve) => waiters.push({ count, resolve })), `${count} model calls`);
    },
  };
}

export function fauxModels(main: Scripted, exec: Scripted) {
  const models = createModels();
  const mainFaux = fauxProvider({ provider: "faux-main", api: "faux-main", models: [{ id: "main-1" }] });
  const execFaux = fauxProvider({ provider: "faux-exec", api: "faux-exec", models: [{ id: "exec-1" }] });
  models.setProvider(mainFaux.provider);
  models.setProvider(execFaux.provider);
  // One wrapper instance for every slot: the plan-first shim carries a plan result to the next request.
  const shimmed = planBeforeCreate(main.factory);
  mainFaux.setResponses(Array.from({ length: 300 }, () => shimmed));
  execFaux.setResponses(Array.from({ length: 300 }, () => exec.factory));
  return {
    execFaux,
    config: {
      models,
      mainModel: { provider: "faux-main", modelId: "main-1" },
      executorModel: { provider: "faux-exec", modelId: "exec-1" },
      // The host enforces the plan gate; these scripted Mains open Tickets through the plan-first shim and the card is
      // approved as written, since a test cannot ask a person.
      planApproval: "off" as const,
    },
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
      return within(new Promise<void>((resolve) => waiters.push({ name, count, resolve })), `${count} ended ${name} span(s)`);
    },
  };
}

// A scripted Main that calls create_ticket without a plan is first given one, then the same call with its planId: the
// host enforces the gate, and every e2e Main still reads as one that plans before it opens a Ticket.
export function planBeforeCreate(factory: FauxResponseFactory): FauxResponseFactory {
  let pending: JsonObject[] = [];
  return async (context, options, state, model) => {
    const last = context.messages.findLast((message) => (message.role as string) !== "system");
    if (pending.length > 0 && last?.role === "toolResult") {
      // Each pending create is answered by its own plan's result, in order: two creates in one turn must not share a card.
      const plans = context.messages.filter((message) => message.role === "toolResult" && /^plan plan-\S+ rev /.test(textOf(message))).slice(-pending.length);
      if (plans.length === pending.length) {
        const batch = pending;
        pending = [];
        return fauxAssistantMessage(
          batch.map((args, index) => {
            const planId = /^plan (plan-\S+)/.exec(textOf(plans[index]!))![1]!;
            return fauxToolCall("create_ticket", { ...args, planId });
          }),
          { stopReason: "toolUse" },
        );
      }
    }
    const response = await factory(context, options, state, model);
    const creates: AssistantMessage["content"][number][] = [];
    const others: AssistantMessage["content"][number][] = [];
    for (const part of response.content) {
      if (part.type !== "toolCall" || part.name !== "create_ticket") {
        others.push(part);
        continue;
      }
      if ("planId" in part.arguments && part.arguments.planId !== undefined) {
        others.push(part);
        continue;
      }
      creates.push(part);
    }
    if (creates.length === 0) return response;
    const calls = creates.filter((part) => part.type === "toolCall");
    pending = calls.map((part) => part.arguments);
    return fauxAssistantMessage(
      [...others, ...calls.map((part) => fauxToolCall("plan", planInputFor(part.arguments)))],
      { stopReason: "toolUse" },
    );
  };
}

function planInputFor(args: JsonObject): JsonObject {
  const brief = typeof args.brief === "string" ? args.brief : "";
  const title = typeof args.title === "string" && args.title.trim() !== "" ? args.title : brief.split("\n")[0]!.slice(0, 60);
  return {
    title,
    goal: brief,
    inputs: [brief],
    deliverables: [{ path: ".", kind: "dir" }],
    stop: "the brief is done",
    criteria: [{ id: "C1", statement: "the checks pass", kind: "command", check: { cmd: ["true"] } }],
  };
}
