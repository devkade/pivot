import type { ConversationRef, InboxAction, InboxReportRef, TicketStatus } from "@pivot/core";
import type { EntryId, WebhookRoute } from "@pivot/extension-api";
import { THINKING_LEVELS } from "../config.ts";
import type { ModelChoice } from "../config.ts";
import { SCOPES, type Scope } from "../entries-panel.ts";
import { ROLES, type Role } from "../models-panel.ts";
import { compactionRoute, type CompactionRequest } from "./compaction-route.ts";
import { BOUNDS, conversationOfString, imageFields, optionalTextField, RequestError, sayTextField, textField, type ApiError, type Args } from "./request-fields.ts";

export { BOUNDS, RequestError, statusOf, type ApiError } from "./request-fields.ts";

// The one place a raw request becomes a value the rest of the server trusts (boundary discipline). Two Records over
// the union's kinds say what each request is allowed to do, so a new kind that forgets either does not compile.

export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export type Request =
  | { readonly kind: "asset"; readonly name: string }
  | { readonly kind: "entries" }
  | { readonly kind: "entry"; readonly id: string; readonly enabled?: boolean; readonly scope?: Scope }
  | { readonly kind: "access" }
  // This checkout's stand against its origin: read-only, and nothing an update would do.
  | { readonly kind: "update" }
  | { readonly kind: "health" }
  | { readonly kind: "tickets"; readonly status?: readonly TicketStatus[]; readonly cursor?: string; readonly limit?: number }
  // The Inbox: its marks, then one write to them. The action names the Ticket in the path and the Report or question in the body.
  | { readonly kind: "inbox" }
  | { readonly kind: "inbox-write"; readonly action: InboxAction; readonly mark?: boolean }
  | { readonly kind: "ticket"; readonly ticketId: string }
  // One file inside a Ticket's working folder, read-only. The path is relative to that folder and confined to it.
  | { readonly kind: "file"; readonly ticketId: string; readonly path: string }
  | { readonly kind: "main-file"; readonly path: string }
  | { readonly kind: "tasks" }
  | { readonly kind: "history"; readonly conversation: ConversationRef; readonly before?: string; readonly limit?: number }
  | { readonly kind: "follow"; readonly conversation: ConversationRef; readonly after?: string; readonly blocks?: boolean }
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
  // A person's `/clear`: Main's context starts over, and nothing durable is dropped (the console's /clear command).
  | { readonly kind: "clear"; readonly requestId: string }
  | CompactionRequest
  // A person stops one Ticket for good: the core's `stop`, the call Main's stop_ticket makes.
  | { readonly kind: "stop-ticket"; readonly ticketId: string }
  // A message to Main, optionally about one Ticket and, from a Report's own document, about that one Report of it.
  | { readonly kind: "say"; readonly text: string; readonly images?: readonly { readonly data: string; readonly mimeType: string }[]; readonly clientMessageId: string; readonly ticketId?: string; readonly report?: InboxReportRef }
  | { readonly kind: "deliver"; readonly ticketId: string; readonly text: string; readonly clientMessageId: string }
  // A person answers an Interview card without a Main turn: the ids close and one message reaches the Executor.
  | { readonly kind: "answer"; readonly ticketId: string; readonly answers: readonly { readonly questionId: string; readonly text: string }[]; readonly clientMessageId: string }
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
  update: false,
  health: false,
  tickets: false,
  inbox: false,
  "inbox-write": true,
  ticket: false,
  file: false,
  "main-file": false,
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
  clear: true,
  compaction: false,
  compact: true,
  "abort-compaction": true,
  "stop-ticket": true,
  say: true,
  deliver: true,
  answer: true,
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
  update: "person",
  health: "person",
  tickets: "person",
  inbox: "person",
  "inbox-write": "person",
  ticket: "person",
  file: "person",
  "main-file": "person",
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
  clear: "person",
  compaction: "person",
  compact: "person",
  "abort-compaction": "person",
  "stop-ticket": "person",
  say: "person",
  deliver: "person",
  answer: "person",
  configure: "person",
  webhook: "push",
};

const HISTORY_LIMIT_DEFAULT = 20;
const TICKETS_LIMIT_DEFAULT = 20;
// The Tickets `tasks` reports: everything that can still be worked on, a failed or faulted one included (it can be retried).
export const OPEN_STATUSES: readonly TicketStatus[] = ["working", "attention", "blocked", "idle", "faulted", "failed"];

function argsOf(value: unknown): Args {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new RequestError("invalid_input", "args must be an object");
  return value as Args;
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

// One question answered on the Interview card: its id and what the person chose or typed. The route hands them to the
// core as one delivery, so the ids close in the same commit and the Executor sees one message.
function answersField(args: Args): readonly { readonly questionId: string; readonly text: string }[] {
  const value = args.answers;
  if (!Array.isArray(value) || value.length === 0 || value.length > BOUNDS.answers) {
    throw new RequestError("invalid_input", `answers must be 1 to ${BOUNDS.answers} answers`);
  }
  return value.map((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) throw new RequestError("invalid_input", "an answer must be {questionId, text}");
    const answer = item as Args;
    return { questionId: textField(answer, "questionId", BOUNDS.id), text: textField(answer, "text", BOUNDS.text) };
  });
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

// The Report an Inbox write names: `seq` when the core stored one, and the accept time, so a page holding a stale Report
// changes nothing. Absent means the page named none, as the 처리됨 view's undo does.
function reportRefField(args: Args): InboxReportRef | undefined {
  const value = args.report;
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new RequestError("invalid_input", "report must be {seq?, receivedAt}");
  const { seq, receivedAt } = value as { readonly seq?: unknown; readonly receivedAt?: unknown };
  if (seq !== undefined && (typeof seq !== "number" || !Number.isInteger(seq) || seq < 0)) throw new RequestError("invalid_input", "report.seq must be a non-negative integer");
  if (typeof receivedAt !== "number" || !Number.isFinite(receivedAt) || receivedAt <= 0) throw new RequestError("invalid_input", "report.receivedAt must be a positive number");
  return { ...(seq === undefined ? {} : { seq }), receivedAt };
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
    const inbox = /^\/api\/inbox\/([^/]+)\/(seen|handle|unhandle|unread|aside|unaside)$/.exec(path);
    if (method === "POST" && inbox) {
      const ticketId = boundedPathId(inbox[1]!, "Ticket");
      const report = reportRefField(body);
      // The regex above allows only these six verbs.
      const verb = inbox[2]! as "seen" | "handle" | "unhandle" | "unread" | "aside" | "unaside";
      // `?mark=1` asks for the one mark this write leaves; a page that does not ask still gets the whole Inbox.
      const single = query.get("mark") === "1" ? { mark: true as const } : {};
      if (verb === "seen") return { kind: "inbox-write", action: { kind: "seen", ticketId, ...(report === undefined ? {} : { report }) }, ...single };
      if (verb === "handle") {
        const how = body.how ?? "explicit";
        if (how !== "read" && how !== "explicit" && how !== "reply") throw new RequestError("invalid_input", 'how must be "read", "explicit" or "reply"');
        return { kind: "inbox-write", action: { kind: "handle", ticketId, how, ...(report === undefined ? {} : { report }) }, ...single };
      }
      if (verb === "unhandle" || verb === "unread") return { kind: "inbox-write", action: { kind: verb, ticketId }, ...single };
      const questionId = textField(body, "questionId", BOUNDS.id);
      return { kind: "inbox-write", action: { kind: verb, ticketId, questionId }, ...single };
    }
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
    if (method === "GET" && path === "/api/main/file") {
      const filePath = query.get("path");
      if (filePath === null || filePath.length === 0 || filePath.length > BOUNDS.path) throw new RequestError("invalid_input", "a file path is required");
      return { kind: "main-file", path: filePath };
    }
    const file = /^\/api\/tickets\/([^/]+)\/file$/.exec(path);
    if (method === "GET" && file) {
      const filePath = query.get("path");
      if (filePath === null || filePath.length === 0 || filePath.length > BOUNDS.path) {
        throw new RequestError("invalid_input", `path must be a non-empty string of at most ${BOUNDS.path} characters`);
      }
      return { kind: "file", ticketId: pathId(file[1]!, "Ticket"), path: filePath };
    }
    const routed = idRoute(method, path) ?? compactionRoute(method, path, query, body);
    if (routed !== undefined) return routed;
    if (method === "GET") {
      if (path === "/api/access") return { kind: "access" };
      if (path === "/api/update") return { kind: "update" };
      if (path === "/api/entries") return { kind: "entries" };
      if (path === "/api/health") return { kind: "health" };
      if (path === "/api/tasks") return { kind: "tasks" };
      if (path === "/api/jobs") return { kind: "jobs" };
      if (path === "/api/inbox") return { kind: "inbox" };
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
        const blocks = query.get("blocks") === "1";
        return { kind: "follow", conversation: conversationOfString(query.get("conversation")), ...(after === undefined ? {} : { after }), ...(blocks ? { blocks: true } : {}) };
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
      if (path === "/api/clear") return { kind: "clear", requestId: textField(body, "requestId", BOUNDS.id) };
      if (path === "/api/say") {
        const images = imageFields(body);
        const ticketId = optionalTextField(body, "ticketId", BOUNDS.id);
        const report = reportRefField(body);
        if (report !== undefined && ticketId === undefined) throw new RequestError("invalid_input", "report needs the ticketId it belongs to");
        return {
          kind: "say",
          text: sayTextField(body, images !== undefined),
          ...(images === undefined ? {} : { images }),
          clientMessageId: textField(body, "clientMessageId", BOUNDS.id),
          ...(ticketId === undefined ? {} : { ticketId }),
          ...(report === undefined ? {} : { report }),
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
      if (path === "/api/answer") {
        return {
          kind: "answer",
          ticketId: textField(body, "ticketId", BOUNDS.id),
          answers: answersField(body),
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
