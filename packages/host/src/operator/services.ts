import type { Models } from "@earendil-works/pi-ai";
import { CoreError, type ConsoleCore } from "@pivot/core";
import { handle, type ServerIdentity } from "../server/handle.ts";
import { parseCall, type ApiErrorCode, type Request } from "../server/request.ts";
import { openStream } from "../server/stream.ts";
import type { OperatorErrorCode } from "./protocol.ts";

// The socket is a thin adapter onto the server's own operations (`server/handle.ts`): its member names map to the one
// Request union, and nothing is decided here that the HTTP server decides elsewhere. It goes away with the console
// process (issue 11); until then both wires serve through the same switch.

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
  // The Source instance of what the user says: the deployment's instance.
  readonly instance: string;
  // Pi's model registry, which knows which models exist, what a thinking level means for each, and each one's window.
  readonly models: () => Models;
  readonly now?: () => number;
}

const MEMBERS = ["chat.say", "chat.deliver", "chat.history", "agent.configure", "agent.settings", "agent.catalogue", "tickets.list", "tickets.get", "tasks.inspect", "health.read"] as const;

// Every code the operations raise is already an operator error code; only the socket's own frame codes are not.
const serviceError = (code: ApiErrorCode, message: string): ServiceError => new ServiceError(code as OperatorErrorCode, message);

// A CoreError already carries an operator code and the socket renders it itself; everything else becomes a
// ServiceError, so a fault the socket cannot name stays "internal".
function faultOf(error: unknown): unknown {
  if (error instanceof ServiceError || error instanceof CoreError) return error;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? serviceError(code as ApiErrorCode, error instanceof Error ? error.message : "error") : serviceError("internal", "internal error");
}

function requestOf(member: string, args: unknown): Request {
  const parsed = parseCall(member, args);
  if (parsed.ok) return parsed.request;
  throw serviceError(parsed.error.code, parsed.error.message);
}

export function createServices(deps: ServiceDeps): ServiceTable {
  const identity: ServerIdentity = { instance: deps.instance, home: "", defaultHome: true };
  const handleDeps = {
    core: deps.core,
    models: deps.models,
    identity,
    access: (): unknown => ({ state: "off" }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  };
  const run = async (member: string, args: unknown): Promise<unknown> => {
    try {
      const reply = await handle(requestOf(member, args), handleDeps);
      // Every member but `chat.follow` answers with a value; the socket sends it as the call's result.
      return reply.kind === "json" ? reply.body : null;
    } catch (error) {
      throw faultOf(error);
    }
  };

  const table = new Map<string, Member>();
  for (const member of MEMBERS) table.set(member, { kind: "call", run: (args) => run(member, args) });

  table.set("chat.follow", {
    kind: "subscribe",
    async open(args) {
      const request = requestOf("chat.follow", args);
      if (request.kind !== "follow") throw serviceError("internal", "internal error");
      const core = deps.core();
      if (core === undefined) throw serviceError("unavailable", "Pivot is not open");
      const stream = await openStream(core, request.conversation, request.after).catch((error: unknown) => {
        throw faultOf(error);
      });
      return {
        start: (sink) => stream.start({ entries: (entries) => sink.update({ entries }), end: (reason) => sink.end(reason) }),
        stop: () => stream.stop(),
      };
    },
  });

  return table;
}
