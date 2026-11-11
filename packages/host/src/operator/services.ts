import type { ModelThinkingLevel, Models } from "@earendil-works/pi-ai";
import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { AgentSettings, ConsoleCore, ConversationEntry, ConversationRef, EntryWatch, TicketStatus } from "@pivot/core";
import { threadKey } from "@pivot/extension-api";
import { THINKING_LEVELS } from "../config.ts";
import { OPERATOR_HOME_THREAD, OPERATOR_EXTENSION, type OperatorErrorCode } from "./protocol.ts";

export class ServiceError extends Error {
  readonly code: OperatorErrorCode;
  constructor(code: OperatorErrorCode, message: string) {
    super(message);
    this.name = "ServiceError";
    this.code = code;
  }
}

export interface Sink {
  update(update: unknown): void;
  end(reason?: string): void;
}

export interface Opened {
  // Called once, after the subscription's response was sent: updates may flow from here.
  start(sink: Sink): void;
  stop(): Promise<void>;
}

export type Member =
  | { readonly kind: "call"; run(args: unknown): Promise<unknown> }
  | { readonly kind: "subscribe"; open(args: unknown): Promise<Opened> };

export type ServiceTable = ReadonlyMap<string, Member>;

export interface ServiceDeps {
  // The open Pivot's core, read at every call: Pivot reopens after a failed session.
  readonly core: () => ConsoleCore | undefined;
  // The Source instance of what the operator says: the deployment's instance.
  readonly instance: string;
  // Pi's model registry, which knows which models exist, what a thinking level means for each, and each one's window.
  readonly models: () => Models;
  readonly now?: () => number;
}

const HISTORY_LIMIT_DEFAULT = 20;
const HISTORY_LIMIT_MAX = 50;
// Keeps one update frame well under the frame maximum.
const FOLLOW_BATCH = 10;
const TEXT_MAX = 100_000;
const ID_MAX = 200;
const TICKETS_LIMIT_MAX = 25;
const OPEN_STATUSES: readonly TicketStatus[] = ["working", "attention", "blocked", "idle", "faulted"];

type Args = Readonly<Record<string, unknown>>;

function argsOf(value: unknown): Args {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new ServiceError("invalid_input", "args must be an object");
  return value as Args;
}

function text(args: Args, name: string, max: number): string {
  const value = args[name];
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    throw new ServiceError("invalid_input", `${name} must be a non-empty string of at most ${max} characters`);
  }
  return value;
}

function optionalText(args: Args, name: string, max: number): string | undefined {
  return args[name] === undefined ? undefined : text(args, name, max);
}

function limitOf(args: Args, fallback: number, max: number): number {
  const value = args.limit;
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) {
    throw new ServiceError("invalid_input", `limit must be an integer from 1 to ${max}`);
  }
  return value;
}

function conversationOf(args: Args): ConversationRef {
  const value = args.conversation;
  if (value === "main") return "main";
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return { ticketId: text(value as Args, "ticketId", ID_MAX) };
  }
  throw new ServiceError("invalid_input", 'conversation must be "main" or {ticketId}');
}

// Absent changes nothing, null clears it, an object names a model of Pi's registry.
function modelOf(args: Args): { readonly provider: string; readonly model: string } | null | undefined {
  const value = args.model;
  if (value === undefined || value === null) return value;
  if (typeof value !== "object" || Array.isArray(value)) throw new ServiceError("invalid_input", "model must be {provider, model} or null");
  const chosen = value as Args;
  return { provider: text(chosen, "provider", ID_MAX), model: text(chosen, "model", ID_MAX) };
}

function thinkingLevelOf(args: Args): ModelThinkingLevel | null | undefined {
  const value = args.thinkingLevel;
  if (value === undefined || value === null) return value;
  const level = THINKING_LEVELS.find((known) => known === value);
  if (level === undefined) throw new ServiceError("invalid_input", `thinkingLevel must be one of ${THINKING_LEVELS.join(", ")}, or null`);
  return level;
}

export function createServices(deps: ServiceDeps): ServiceTable {
  const now = deps.now ?? Date.now;
  const need = (): ConsoleCore => {
    const core = deps.core();
    if (core === undefined) throw new ServiceError("unavailable", "Pivot is not open");
    return core;
  };
  const table = new Map<string, Member>();
  const call = (name: string, run: (args: Args) => Promise<unknown>): void => void table.set(name, { kind: "call", run: (args) => run(argsOf(args)) });

  call("chat.say", async (args) => {
    const body = text(args, "text", TEXT_MAX);
    const clientMessageId = text(args, "clientMessageId", ID_MAX);
    const ticketId = optionalText(args, "ticketId", ID_MAX);
    const core = need();
    let thread: string = OPERATOR_HOME_THREAD;
    if (ticketId !== undefined) {
      const view = await core.read({ kind: "ticket", ticketId });
      if (view === undefined) throw new ServiceError("unknown_ticket", `no Ticket ${ticketId}`);
      if (view.start.source.extension !== OPERATOR_EXTENSION) throw new ServiceError("invalid_input", `Ticket ${ticketId} was not started by the operator`);
      thread = view.startThread;
    }
    return core.receive({
      source: { extension: OPERATOR_EXTENSION, instance: deps.instance },
      triggerId: clientMessageId,
      threadKeys: [threadKey(thread)],
      author: { id: OPERATOR_EXTENSION },
      text: body,
      addressed: true,
      receivedAt: now(),
      raw: {},
    });
  });

  // The operator's own route into a Ticket's Executor: no Main turn in between. A Ticket the operator did not start is
  // still fair game, unlike `chat.say`, where Main would answer in a thread it does not own.
  call("chat.deliver", async (args) => {
    const ticketId = text(args, "ticketId", ID_MAX);
    const body = text(args, "text", TEXT_MAX);
    const clientMessageId = text(args, "clientMessageId", ID_MAX);
    const core = need();
    const before = await core.read({ kind: "ticket", ticketId });
    if (before === undefined) throw new ServiceError("unknown_ticket", `no Ticket ${ticketId}`);
    const received = await core.receive(
      {
        source: { extension: OPERATOR_EXTENSION, instance: deps.instance },
        triggerId: clientMessageId,
        threadKeys: [threadKey(before.startThread)],
        author: { id: OPERATOR_EXTENSION },
        text: body,
        addressed: true,
        receivedAt: now(),
        raw: {},
      },
      { deliverTo: ticketId },
    );
    const after = await core.read({ kind: "ticket", ticketId });
    return { ...received, ticketId, status: (after ?? before).status };
  });

  call("chat.history", async (args) => {
    const before = optionalText(args, "before", ID_MAX);
    return need().entries({ conversation: conversationOf(args), limit: limitOf(args, HISTORY_LIMIT_DEFAULT, HISTORY_LIMIT_MAX), ...(before === undefined ? {} : { before }) });
  });

  table.set("chat.follow", {
    kind: "subscribe",
    async open(raw) {
      const args = argsOf(raw);
      const conversation = conversationOf(args);
      const after = optionalText(args, "after", ID_MAX);
      const pending: ConversationEntry[][] = [];
      let sink: Sink | undefined;
      const send = (entries: readonly ConversationEntry[]): void => {
        for (let at = 0; at < entries.length; at += FOLLOW_BATCH) sink?.update({ entries: entries.slice(at, at + FOLLOW_BATCH) });
      };
      const watch: EntryWatch = await need().watchEntries({ conversation, ...(after === undefined ? {} : { after }) }, (entries) => {
        if (sink === undefined) pending.push([...entries]);
        else send(entries);
      });
      return {
        start(opened) {
          sink = opened;
          for (const batch of pending.splice(0)) send(batch);
          void watch.closed.then(() => opened.end("closed"));
        },
        stop: () => watch.stop(),
      };
    },
  });

  // The model and level a conversation's next request asks for. The level is clamped to what the model supports: the
  // catalogue offers the levels each model has, and a provider silently ignores one its model does not.
  call("agent.configure", async (args) => {
    const conversation = conversationOf(args);
    const model = modelOf(args);
    const level = thinkingLevelOf(args);
    const core = need();
    const registry = deps.models();
    if (model !== undefined && model !== null && registry.getModel(model.provider, model.model) === undefined) {
      throw new ServiceError("invalid_input", "model must name a provider and a model Pi's registry knows");
    }
    // What the request leaves in effect: its own model, else the one the conversation uses now. No model either way leaves
    // nothing to clamp to, and the level is stored as asked.
    let clamped = level;
    if (level !== undefined && level !== null) {
      const effective = model === undefined ? (await core.read({ kind: "agent", conversation }))?.model : (model ?? undefined);
      const supported = effective === undefined ? undefined : registry.getModel(effective.provider, effective.model);
      if (supported !== undefined) clamped = clampThinkingLevel(supported, level);
    }
    return core.setAgent({
      conversation,
      ...(model === undefined ? {} : { model }),
      ...(clamped === undefined ? {} : { thinkingLevel: clamped }),
    });
  });

  call("agent.settings", async (args) => (await need().read({ kind: "agent", conversation: conversationOf(args) })) ?? null);

  // Every model with a credential in Pi, with the window and the levels a picker offers; reads only.
  call("agent.catalogue", async () => {
    const available = await deps.models().getAvailable();
    return {
      items: available.map((model) => ({
        provider: model.provider,
        model: model.id,
        contextWindow: model.contextWindow,
        thinkingLevels: getSupportedThinkingLevels(model),
        cost: { input: model.cost.input, output: model.cost.output },
      })),
    };
  });

  call("tickets.list", async (args) => {
    const status = args.status;
    const statuses = status === undefined ? undefined : Array.isArray(status) ? status : [status];
    const cursor = optionalText(args, "cursor", ID_MAX);
    return need().read({
      kind: "tickets",
      ...(statuses === undefined ? {} : { where: { status: statuses as TicketStatus[] } }),
      limit: limitOf(args, 20, TICKETS_LIMIT_MAX),
      ...(cursor === undefined ? {} : { cursor }),
    });
  });

  call("tickets.get", async (args) => {
    const view = await need().read({ kind: "ticket", ticketId: text(args, "ticketId", ID_MAX) });
    if (view === undefined) throw new ServiceError("unknown_ticket", "no such Ticket");
    return view;
  });

  call("tasks.inspect", async () => {
    const { items, total, counts, asOf } = await need().read({ kind: "tickets", where: { status: OPEN_STATUSES }, limit: TICKETS_LIMIT_MAX });
    return { items, total, counts, asOf };
  });

  call("health.read", async () => ({ entries: await need().read({ kind: "health" }) }));

  return table;
}
