import type { ConversationRef, CoreErrorCode, TicketStatus } from "@pivot/core";
import type { EntryId, WebhookRoute } from "@pivot/extension-api";
import { THINKING_LEVELS } from "../config.ts";
import type { ModelChoice } from "../config.ts";

// The one place a raw request becomes a value the rest of the server trusts (boundary discipline). Two Records over
// the union's kinds say what each request is allowed to do, so a new kind that forgets either does not compile.

export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export type Request =
  | { readonly kind: "asset"; readonly name: string }
  | { readonly kind: "access" }
  | { readonly kind: "health" }
  | { readonly kind: "tickets"; readonly status?: readonly TicketStatus[]; readonly cursor?: string; readonly limit?: number }
  | { readonly kind: "ticket"; readonly ticketId: string }
  | { readonly kind: "tasks" }
  | { readonly kind: "history"; readonly conversation: ConversationRef; readonly before?: string; readonly limit?: number }
  | { readonly kind: "follow"; readonly conversation: ConversationRef; readonly after?: string }
  | { readonly kind: "agents"; readonly conversation?: ConversationRef }
  | { readonly kind: "agent"; readonly conversation: ConversationRef }
  | { readonly kind: "say"; readonly text: string; readonly clientMessageId: string; readonly ticketId?: string }
  | { readonly kind: "deliver"; readonly ticketId: string; readonly text: string; readonly clientMessageId: string }
  | {
      readonly kind: "configure";
      readonly conversation: ConversationRef;
      readonly model?: ModelChoice | null;
      readonly thinkingLevel?: ThinkingLevel | null;
    }
  | {
      readonly kind: "webhook";
      readonly entry: EntryId;
      readonly route: WebhookRoute;
      readonly method: "POST" | "GET";
      readonly path: string;
      readonly query: Readonly<Record<string, string>>;
      readonly headers: Readonly<Record<string, string | undefined>>;
      readonly raw: Uint8Array;
    };

export type RequestKind = Request["kind"];

// Whether a request changes Pivot's state. A person's write also needs an Origin (admit.ts); a push route has no
// Origin by nature and is authenticated by the extension instead.
export const WRITES: { readonly [K in RequestKind]: boolean } = {
  asset: false,
  access: false,
  health: false,
  tickets: false,
  ticket: false,
  tasks: false,
  history: false,
  follow: false,
  agents: false,
  agent: false,
  say: true,
  deliver: true,
  configure: true,
  webhook: true,
};

// Who may call a request. "person" is the operator at a browser or a script on the machine (loopback Host, or the
// tailnet allowlist); "push" is an outside system whose sender the extension proves. A Funnel door admits push only.
export const AUTH: { readonly [K in RequestKind]: "person" | "push" } = {
  asset: "person",
  access: "person",
  health: "person",
  tickets: "person",
  ticket: "person",
  tasks: "person",
  history: "person",
  follow: "person",
  agents: "person",
  agent: "person",
  say: "person",
  deliver: "person",
  configure: "person",
  webhook: "push",
};

// Every bound of a person's request lives here and nowhere else; past this module the server trusts its types. A
// webhook's own bounds are the extension API's (WEBHOOK_BODY_BYTES, WEBHOOK_MAX_HEADERS).
export const BOUNDS = { text: 100_000, id: 200, history: 50, tickets: 25, body: 104_096 } as const;

const HISTORY_LIMIT_DEFAULT = 20;
const TICKETS_LIMIT_DEFAULT = 20;
// The Tickets `tasks` reports: everything that has not ended.
export const OPEN_STATUSES: readonly TicketStatus[] = ["working", "attention", "blocked", "idle", "faulted"];

export type ApiErrorCode = CoreErrorCode | "not_found" | "forbidden" | "too_many" | "internal";

export interface ApiError {
  readonly code: ApiErrorCode;
  readonly message: string;
}

// Thrown by the field readers below and caught by the two parsers; no caller outside this module sees it thrown.
export class RequestError extends Error {
  readonly code: ApiErrorCode;
  constructor(code: ApiErrorCode, message: string) {
    super(message);
    this.name = "RequestError";
    this.code = code;
  }
}

// One code maps to one status, here and nowhere else.
export function statusOf(code: ApiErrorCode): number {
  if (code === "invalid_input") return 400;
  if (code === "forbidden") return 403;
  if (code === "unknown_ticket" || code === "not_found") return 404;
  if (code === "trigger_owned" || code === "ticket_stopped") return 409;
  if (code === "too_many") return 429;
  if (code === "unavailable") return 503;
  return 500;
}

type Args = Readonly<Record<string, unknown>>;

export function argsOf(value: unknown): Args {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new RequestError("invalid_input", "args must be an object");
  return value as Args;
}

export function textField(args: Args, name: string, max: number): string {
  const value = args[name];
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    throw new RequestError("invalid_input", `${name} must be a non-empty string of at most ${max} characters`);
  }
  return value;
}

export function optionalTextField(args: Args, name: string, max: number): string | undefined {
  return args[name] === undefined ? undefined : textField(args, name, max);
}

export function limitField(args: Args, fallback: number, max: number): number {
  const value = args.limit;
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) {
    throw new RequestError("invalid_input", `limit must be an integer from 1 to ${max}`);
  }
  return value;
}

// The socket's shape: "main" or {ticketId}.
export function conversationField(args: Args): ConversationRef {
  const value = args.conversation;
  if (value === "main") return "main";
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return { ticketId: textField(value as Args, "ticketId", BOUNDS.id) };
  }
  throw new RequestError("invalid_input", 'conversation must be "main" or {ticketId}');
}

// The query string's shape: "main" or a Ticket id.
export function conversationOfString(raw: string | null | undefined): ConversationRef {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > BOUNDS.id) {
    throw new RequestError("invalid_input", "conversation must be main or a Ticket id");
  }
  return raw === "main" ? "main" : { ticketId: raw };
}

// Absent changes nothing, null clears it, an object names a model of Pi's registry.
export function modelField(args: Args): ModelChoice | null | undefined {
  const value = args.model;
  if (value === undefined || value === null) return value;
  if (typeof value !== "object" || Array.isArray(value)) throw new RequestError("invalid_input", "model must be {provider, model} or null");
  const chosen = value as Args;
  return { provider: textField(chosen, "provider", BOUNDS.id), model: textField(chosen, "model", BOUNDS.id) };
}

export function levelField(args: Args): ThinkingLevel | null | undefined {
  const value = args.thinkingLevel;
  if (value === undefined || value === null) return value;
  const level = THINKING_LEVELS.find((known) => known === value);
  if (level === undefined) throw new RequestError("invalid_input", `thinkingLevel must be one of ${THINKING_LEVELS.join(", ")}, or null`);
  return level;
}

function statusesOf(raw: unknown): readonly TicketStatus[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.some((value) => typeof value !== "string")) throw new RequestError("invalid_input", "status must be a Ticket status or a list of them");
  return list as TicketStatus[];
}

export type Parsed = { readonly ok: true; readonly request: Request } | { readonly ok: false; readonly error: ApiError };

function parsed(build: () => Request): Parsed {
  try {
    return { ok: true, request: build() };
  } catch (error) {
    if (error instanceof RequestError) return { ok: false, error: { code: error.code, message: error.message } };
    throw error;
  }
}

export interface RawRequest {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  // Already bounded by the shell (BOUNDS.body) before it gets here; absent for a GET.
  readonly body?: unknown;
}

// A webhook route the shell already matched by path; the Request it becomes carries the entry it is mounted under, so
// nothing downstream can attribute it to another entry.
export interface WebhookMatch {
  readonly entry: EntryId;
  readonly route: WebhookRoute;
  readonly path: string;
}

export function webhookRequest(
  match: WebhookMatch,
  input: { readonly method: "POST" | "GET"; readonly query: Readonly<Record<string, string>>; readonly headers: Readonly<Record<string, string | undefined>>; readonly raw: Uint8Array },
): Request {
  return { kind: "webhook", entry: match.entry, route: match.route, path: match.path, ...input };
}

const asset = (pathname: string): string | undefined => (pathname === "/" || pathname === "/index.html" ? "index.html" : pathname.startsWith("/api/") ? undefined : pathname.slice(1));

/** The only parser of a person's HTTP request. Unknown route or method: `not_found`. */
export function parseRequest(raw: RawRequest): Parsed {
  const { method, path, query } = raw;
  const body = argsOf(raw.body ?? {});
  return parsed((): Request => {
    if (method === "GET" && !path.startsWith("/api/")) {
      const name = asset(path);
      if (name === undefined || name.includes("/")) throw new RequestError("not_found", "no such route");
      return { kind: "asset", name };
    }
    const limit = (name: string, max: number): number | undefined => {
      const value = query.get(name);
      if (value === null) return undefined;
      const parsedNumber = Number(value);
      if (!Number.isInteger(parsedNumber) || parsedNumber < 1 || parsedNumber > max) throw new RequestError("invalid_input", `${name} must be an integer from 1 to ${max}`);
      return parsedNumber;
    };
    const optional = (name: string): string | undefined => {
      const value = query.get(name);
      if (value === null) return undefined;
      if (value.length === 0 || value.length > BOUNDS.id) throw new RequestError("invalid_input", `${name} must be at most ${BOUNDS.id} characters`);
      return value;
    };
    const ticket = /^\/api\/tickets\/([^/]+)$/.exec(path);
    if (method === "GET" && ticket) return { kind: "ticket", ticketId: decodeURIComponent(ticket[1]!) };
    if (method === "GET") {
      if (path === "/api/access") return { kind: "access" };
      if (path === "/api/health") return { kind: "health" };
      if (path === "/api/tasks") return { kind: "tasks" };
      if (path === "/api/tickets") {
        const statuses = statusesOf(query.getAll("status").length === 0 ? undefined : query.getAll("status"));
        const cursor = optional("cursor");
        const size = limit("limit", BOUNDS.tickets);
        return {
          kind: "tickets",
          ...(statuses === undefined ? {} : { status: statuses }),
          ...(cursor === undefined ? {} : { cursor }),
          limit: size ?? TICKETS_LIMIT_DEFAULT,
        };
      }
      if (path === "/api/history") {
        const before = optional("before");
        return {
          kind: "history",
          conversation: conversationOfString(query.get("conversation")),
          ...(before === undefined ? {} : { before }),
          limit: limit("limit", BOUNDS.history) ?? HISTORY_LIMIT_DEFAULT,
        };
      }
      if (path === "/api/follow") {
        const after = optional("after");
        return { kind: "follow", conversation: conversationOfString(query.get("conversation")), ...(after === undefined ? {} : { after }) };
      }
      if (path === "/api/agents") return { kind: "agents", conversation: conversationOfString(query.get("conversation")) };
      if (path === "/api/agent") return { kind: "agent", conversation: conversationOfString(query.get("conversation")) };
    }
    if (method === "POST") {
      if (path === "/api/say") {
        const ticketId = optionalTextField(body, "ticketId", BOUNDS.id);
        return {
          kind: "say",
          text: textField(body, "text", BOUNDS.text),
          clientMessageId: textField(body, "clientMessageId", BOUNDS.id),
          ...(ticketId === undefined ? {} : { ticketId }),
        };
      }
      if (path === "/api/deliver") {
        return {
          kind: "deliver",
          ticketId: textField(body, "ticketId", BOUNDS.id),
          text: textField(body, "text", BOUNDS.text),
          clientMessageId: textField(body, "clientMessageId", BOUNDS.id),
        };
      }
      if (path === "/api/agent") {
        const model = modelField(body);
        const thinkingLevel = levelField(body);
        return {
          kind: "configure",
          conversation: conversationOfString(typeof body.conversation === "string" ? body.conversation : undefined),
          ...(model === undefined ? {} : { model }),
          ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
        };
      }
    }
    throw new RequestError("not_found", "no such route");
  });
}

/** The socket's args, as the same Request union: one validator, two wires, until the socket goes (issue 11). */
export function parseCall(member: string, rawArgs: unknown): Parsed {
  return parsed((): Request => {
    const args = argsOf(rawArgs);
    switch (member) {
      case "chat.say": {
        const ticketId = optionalTextField(args, "ticketId", BOUNDS.id);
        return { kind: "say", text: textField(args, "text", BOUNDS.text), clientMessageId: textField(args, "clientMessageId", BOUNDS.id), ...(ticketId === undefined ? {} : { ticketId }) };
      }
      case "chat.deliver":
        return { kind: "deliver", ticketId: textField(args, "ticketId", BOUNDS.id), text: textField(args, "text", BOUNDS.text), clientMessageId: textField(args, "clientMessageId", BOUNDS.id) };
      case "chat.history": {
        const before = optionalTextField(args, "before", BOUNDS.id);
        return { kind: "history", conversation: conversationField(args), ...(before === undefined ? {} : { before }), limit: limitField(args, HISTORY_LIMIT_DEFAULT, BOUNDS.history) };
      }
      case "chat.follow": {
        const after = optionalTextField(args, "after", BOUNDS.id);
        return { kind: "follow", conversation: conversationField(args), ...(after === undefined ? {} : { after }) };
      }
      case "agent.configure": {
        const model = modelField(args);
        const thinkingLevel = levelField(args);
        return { kind: "configure", conversation: conversationField(args), ...(model === undefined ? {} : { model }), ...(thinkingLevel === undefined ? {} : { thinkingLevel }) };
      }
      case "agent.settings":
        return { kind: "agent", conversation: conversationField(args) };
      case "agent.catalogue":
        return { kind: "agents" };
      case "tickets.list": {
        const statuses = statusesOf(args.status);
        const cursor = optionalTextField(args, "cursor", BOUNDS.id);
        return { kind: "tickets", ...(statuses === undefined ? {} : { status: statuses }), ...(cursor === undefined ? {} : { cursor }), limit: limitField(args, TICKETS_LIMIT_DEFAULT, BOUNDS.tickets) };
      }
      case "tickets.get":
        return { kind: "ticket", ticketId: textField(args, "ticketId", BOUNDS.id) };
      case "tasks.inspect":
        return { kind: "tasks" };
      case "health.read":
        return { kind: "health" };
      default:
        throw new RequestError("not_found", `unknown member ${member}`);
    }
  });
}
