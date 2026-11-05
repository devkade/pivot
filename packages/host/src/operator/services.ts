import type { ConversationEntry, ConversationRef, EntryWatch, S9Core, TicketStatus } from "@pivot/core";
import { threadKey } from "@pivot/plugin-sdk";
import { OPERATOR_HOME_THREAD, OPERATOR_PLUGIN, type OperatorErrorCode } from "./protocol.ts";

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
  readonly core: () => S9Core | undefined;
  // The Source instance of what the operator says: the deployment's instance.
  readonly instance: string;
  readonly now?: () => number;
}

export const HISTORY_LIMIT_DEFAULT = 20;
export const HISTORY_LIMIT_MAX = 50;
// Keeps one update frame well under the frame maximum.
export const FOLLOW_BATCH = 10;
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

export function createServices(deps: ServiceDeps): ServiceTable {
  const now = deps.now ?? Date.now;
  const need = (): S9Core => {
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
      if (view.start.source.plugin !== OPERATOR_PLUGIN) throw new ServiceError("invalid_input", `Ticket ${ticketId} was not started by the operator`);
      thread = view.startThread;
    }
    return core.receive({
      source: { plugin: OPERATOR_PLUGIN, instance: deps.instance },
      triggerId: clientMessageId,
      threadKeys: [threadKey(thread)],
      author: { id: OPERATOR_PLUGIN },
      text: body,
      addressed: true,
      receivedAt: now(),
      raw: {},
    });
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
