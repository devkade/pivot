import type { ConversationRef, CoreErrorCode, TicketStatus } from "@pivot/core";
import type { EntryId, WebhookRoute } from "@pivot/extension-api";
import { THINKING_LEVELS } from "../config.ts";
import type { ModelChoice } from "../config.ts";
import { SCOPES, type Scope } from "../entries-panel.ts";
import { ROLES, type Role } from "../models-panel.ts";

// The one place a raw request becomes a value the rest of the server trusts (boundary discipline). Two Records over
// the union's kinds say what each request is allowed to do, so a new kind that forgets either does not compile.

export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export type Request =
  | { readonly kind: "asset"; readonly name: string }
  | { readonly kind: "entries" }
  | { readonly kind: "entry"; readonly id: string; readonly enabled?: boolean; readonly scope?: Scope }
  | { readonly kind: "access" }
  | { readonly kind: "health" }
  | { readonly kind: "tickets"; readonly status?: readonly TicketStatus[]; readonly cursor?: string; readonly limit?: number }
  | { readonly kind: "ticket"; readonly ticketId: string }
  | { readonly kind: "tasks" }
  | { readonly kind: "history"; readonly conversation: ConversationRef; readonly before?: string; readonly limit?: number }
  | { readonly kind: "follow"; readonly conversation: ConversationRef; readonly after?: string }
  | { readonly kind: "agents"; readonly conversation?: ConversationRef }
  | { readonly kind: "agent"; readonly conversation: ConversationRef }
  | { readonly kind: "models" }
  | {
      readonly kind: "model";
      readonly role: Role;
      readonly model?: ModelChoice;
      readonly thinkingLevel?: ThinkingLevel | null;
    }
  | { readonly kind: "jobs" }
  | { readonly kind: "kill-job"; readonly jobId: string }
  // A person closes an answer that never arrived: the core's `dismissReceipt`. Nothing is sent.
  | { readonly kind: "dismiss-receipt"; readonly messageId: string }
  | { readonly kind: "abort"; readonly target: "main" }
  // A person stops one Ticket for good: the core's `stop`, the call Main's stop_ticket makes.
  | { readonly kind: "stop-ticket"; readonly ticketId: string }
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
  entries: false,
  entry: true,
  access: false,
  health: false,
  tickets: false,
  ticket: false,
  tasks: false,
  history: false,
  follow: false,
  agents: false,
  agent: false,
  models: false,
  model: true,
  jobs: false,
  "kill-job": true,
  "dismiss-receipt": true,
  abort: true,
  "stop-ticket": true,
  say: true,
  deliver: true,
  configure: true,
  webhook: true,
};

// Who may call a request. "person" is someone at a browser or a script on the machine (loopback Host, or the
// tailnet allowlist); "push" is an outside system whose sender the extension proves. A Funnel door admits push only.
export const AUTH: { readonly [K in RequestKind]: "person" | "push" } = {
  asset: "person",
  entries: "person",
  entry: "person",
  access: "person",
  health: "person",
  tickets: "person",
  ticket: "person",
  tasks: "person",
  history: "person",
  follow: "person",
  agents: "person",
  agent: "person",
  models: "person",
  model: "person",
  jobs: "person",
  "kill-job": "person",
  "dismiss-receipt": "person",
  abort: "person",
  "stop-ticket": "person",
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

type ApiErrorCode = CoreErrorCode | "not_found" | "forbidden" | "too_many" | "internal";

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

function argsOf(value: unknown): Args {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new RequestError("invalid_input", "args must be an object");
  return value as Args;
}

function textField(args: Args, name: string, max: number): string {
  const value = args[name];
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    throw new RequestError("invalid_input", `${name} must be a non-empty string of at most ${max} characters`);
  }
  return value;
}

function optionalTextField(args: Args, name: string, max: number): string | undefined {
  return args[name] === undefined ? undefined : textField(args, name, max);
}

// The query string's shape: "main" or a Ticket id.
function conversationOfString(raw: string | null | undefined): ConversationRef {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > BOUNDS.id) {
    throw new RequestError("invalid_input", "conversation must be main or a Ticket id");
  }
  return raw === "main" ? "main" : { ticketId: raw };
}

// Absent changes nothing, null clears it, an object names a model of Pi's registry.
function modelField(args: Args): ModelChoice | null | undefined {
  const value = args.model;
  if (value === undefined || value === null) return value;
  if (typeof value !== "object" || Array.isArray(value)) throw new RequestError("invalid_input", "model must be {provider, model} or null");
  const chosen = value as Args;
  return { provider: textField(chosen, "provider", BOUNDS.id), model: textField(chosen, "model", BOUNDS.id) };
}

function levelField(args: Args): ThinkingLevel | null | undefined {
  const value = args.thinkingLevel;
  if (value === undefined || value === null) return value;
  const level = THINKING_LEVELS.find((known) => known === value);
  if (level === undefined) throw new RequestError("invalid_input", `thinkingLevel must be one of ${THINKING_LEVELS.join(", ")}, or null`);
  return level;
}

// Only Main's level may travel without a model: the host then keeps the model it holds, under its own lock.
function modelChange(body: Args): Request {
  const role = body.role;
  if (typeof role !== "string" || !(ROLES as readonly string[]).includes(role)) throw new RequestError("invalid_input", `role must be one of ${ROLES.join(", ")}`);
  const model = modelField(body);
  const thinkingLevel = levelField(body);
  if (model === null || (model === undefined && (role !== "main" || thinkingLevel === undefined))) {
    throw new RequestError("invalid_input", "model must name {provider, model}; a role's model is never cleared");
  }
  return { kind: "model", role: role as Role, ...(model === undefined ? {} : { model }), ...(thinkingLevel === undefined ? {} : { thinkingLevel }) };
}

function statusesOf(raw: unknown): readonly TicketStatus[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.some((value) => typeof value !== "string")) throw new RequestError("invalid_input", "status must be a Ticket status or a list of them");
  return list as TicketStatus[];
}

type Parsed = { readonly ok: true; readonly request: Request } | { readonly ok: false; readonly error: ApiError };

function parsed(build: () => Request): Parsed {
  try {
    return { ok: true, request: build() };
  } catch (error) {
    if (error instanceof RequestError) return { ok: false, error: { code: error.code, message: error.message } };
    throw error;
  }
}

interface RawRequest {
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

// The asset a GET outside /api/ names, or `undefined`. One directory deep at most and never `.` or `..`: the page's
// layers live in state/, parts/ and shells/. The allowlist (assets.ts), not this check, decides whether the file exists.
const ASSET_NAME_RE = /^(?:[\w-][\w.-]*\/)?[\w-][\w.-]*$/;
function asset(pathname: string): string | undefined {
  if (pathname === "/" || pathname === "/index.html") return "index.html";
  const name = pathname.slice(1);
  return pathname.startsWith("/api/") || !ASSET_NAME_RE.test(name) ? undefined : name;
}

// A path id is percent-encoded by the client; an escape that does not decode is the caller's input, not a fault.
function pathId(segment: string, what: string): string {
  try {
    return decodeURIComponent(segment);
  } catch (error) {
    if (error instanceof URIError) throw new RequestError("invalid_input", `the ${what} id is not valid percent-encoding`);
    throw error;
  }
}

// A path id that names something the request acts on: decoded, and within the id bound.
function boundedPathId(segment: string, what: string): string {
  const id = pathId(segment, what);
  if (id.length === 0 || id.length > BOUNDS.id) throw new RequestError("invalid_input", `the ${what} id must be at most ${BOUNDS.id} characters`);
  return id;
}

// The routes that carry a Ticket's, a job's or a Receipt's id in the path; `undefined` for any other path.
function idRoute(method: string, path: string): Request | undefined {
  const ticket = /^\/api\/tickets\/([^/]+)$/.exec(path);
  if (method === "GET" && ticket) return { kind: "ticket", ticketId: pathId(ticket[1]!, "Ticket") };
  const killJob = /^\/api\/jobs\/([^/]+)\/kill$/.exec(path);
  if (method === "POST" && killJob) return { kind: "kill-job", jobId: boundedPathId(killJob[1]!, "job") };
  const dismiss = /^\/api\/receipts\/([^/]+)\/dismiss$/.exec(path);
  if (method === "POST" && dismiss) return { kind: "dismiss-receipt", messageId: boundedPathId(dismiss[1]!, "Receipt") };
  const stopTicket = /^\/api\/tickets\/([^/]+)\/stop$/.exec(path);
  if (method === "POST" && stopTicket) return { kind: "stop-ticket", ticketId: boundedPathId(stopTicket[1]!, "Ticket") };
  return undefined;
}

/** The only parser of a person's HTTP request. Unknown route or method: `not_found`. */
export function parseRequest(raw: RawRequest): Parsed {
  const { method, path, query } = raw;
  const body = argsOf(raw.body ?? {});
  return parsed((): Request => {
    if (method === "GET" && !path.startsWith("/api/")) {
      const name = asset(path);
      if (name === undefined) throw new RequestError("not_found", "no such route");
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
    const entry = /^\/api\/entries\/([^/]+)$/.exec(path);
    if (method === "POST" && entry) {
      const id = pathId(entry[1]!, "entry");
      if (id.length > BOUNDS.id) throw new RequestError("invalid_input", `the entry id must be at most ${BOUNDS.id} characters`);
      const enabled = body.enabled;
      if (enabled !== undefined && typeof enabled !== "boolean") throw new RequestError("invalid_input", "enabled must be true or false");
      const scope = body.scope;
      if (scope !== undefined && !(SCOPES as readonly unknown[]).includes(scope)) throw new RequestError("invalid_input", `scope must be one of ${SCOPES.join(", ")}`);
      if (enabled === undefined && scope === undefined) throw new RequestError("invalid_input", "say enabled, scope or both");
      return { kind: "entry", id, ...(enabled === undefined ? {} : { enabled }), ...(scope === undefined ? {} : { scope: scope as Scope }) };
    }
    const routed = idRoute(method, path);
    if (routed !== undefined) return routed;
    if (method === "GET") {
      if (path === "/api/access") return { kind: "access" };
      if (path === "/api/entries") return { kind: "entries" };
      if (path === "/api/health") return { kind: "health" };
      if (path === "/api/tasks") return { kind: "tasks" };
      if (path === "/api/jobs") return { kind: "jobs" };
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
      if (path === "/api/models") return { kind: "models" };
    }
    if (method === "POST") {
      if (path === "/api/abort") {
        if (body.target !== "main") throw new RequestError("invalid_input", 'target must be "main"');
        return { kind: "abort", target: "main" };
      }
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
      // A role's model is the settings file's `models.main` / `models.executor`: the choice a restart reads back.
      if (path === "/api/models") return modelChange(body);
    }
    throw new RequestError("not_found", "no such route");
  });
}
