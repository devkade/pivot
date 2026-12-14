// The GET routes, as one table: each row's path pattern and the request it builds, in the order the parser tries them,
// so a narrower path comes before the broader one it could be read as (`/api/tickets/<id>/file` before
// `/api/tickets/<id>`). A GET outside `/api/` is the page's own file and is not a row here: the parser answers it first.
import { requestIdPattern } from "../update/request.ts";
import type { TicketStatus } from "@pivot/core";
import { BOUNDS, boundedPathId, conversationOfString, pathId, RequestError } from "./request-fields.ts";
import type { Request } from "./request-kind.ts";

const HISTORY_LIMIT_DEFAULT = 20;
const TICKETS_LIMIT_DEFAULT = 20;

/** A `?<name>=` read as an integer from 1 to `max`, or `undefined` when the query names none. */
function limit(query: URLSearchParams, name: string, max: number): number | undefined {
  const value = query.get(name);
  if (value === null) return undefined;
  const parsedNumber = Number(value);
  if (!Number.isInteger(parsedNumber) || parsedNumber < 1 || parsedNumber > max) throw new RequestError("invalid_input", `${name} must be an integer from 1 to ${max}`);
  return parsedNumber;
}

/** A `?<name>=` within the id bound, or `undefined` when the query names none. */
function optional(query: URLSearchParams, name: string): string | undefined {
  const value = query.get(name);
  if (value === null) return undefined;
  if (value.length === 0 || value.length > BOUNDS.id) throw new RequestError("invalid_input", `${name} must be at most ${BOUNDS.id} characters`);
  return value;
}

/** The `?status=` filter the Ticket lists read: one status, a list of them, or `undefined` when the query names none. */
function statusesOf(raw: unknown): readonly TicketStatus[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.some((value) => typeof value !== "string")) throw new RequestError("invalid_input", "status must be a Ticket status or a list of them");
  return list as TicketStatus[];
}

/** The `?path=` a file read names, refused with `message` when it is absent, empty or past the path bound. */
function filePathOf(query: URLSearchParams, message: string): string {
  const path = query.get("path");
  if (path === null || path.length === 0 || path.length > BOUNDS.path) throw new RequestError("invalid_input", message);
  return path;
}

// The capture a matched row named. A row's own pattern carries it, so an absent one is a programming error in the table
// rather than anything a person's request can produce.
function captured(match: RegExpExecArray, index: number): string {
  const value = match[index];
  if (value === undefined) throw new RequestError("internal", `the route ${match[0]} has no capture ${index}`);
  return value;
}

interface GetRoute {
  readonly pattern: RegExp;
  readonly build: (match: RegExpExecArray, query: URLSearchParams) => Request;
}

const GET_ROUTES: readonly GetRoute[] = [
  { pattern: /^\/api\/extensions\/([a-z0-9-]+)\/panels\/([\w-]+)\/requests\/([^/]+)$/, build: m => ({
    kind: "intent-status", entry: boundedPathId(captured(m, 1), "entry"), key: boundedPathId(captured(m, 2), "panel"), requestId: boundedPathId(captured(m, 3), "requestId"),
  }) },
  { pattern: /^\/api\/extensions\/([a-z0-9-]+)\/settings$/, build: m => ({ kind: "settings", entry: boundedPathId(captured(m, 1), "entry") }) },
  { pattern: /^\/api\/extensions\/([a-z0-9-]+)\/panels\/([\w-]+)$/, build: m => ({ kind: "panel", entry: boundedPathId(captured(m, 1), "entry"), key: boundedPathId(captured(m, 2), "panel") }) },
  // One file the Main Session wrote, then one inside a Ticket's folder: each names its path in the query.
  { pattern: /^\/api\/main\/file$/, build: (_match, query) => ({ kind: "main-file", path: filePathOf(query, "a file path is required") }) },
  {
    pattern: /^\/api\/tickets\/([^/]+)\/file$/,
    build: (match, query) => {
      const path = filePathOf(query, `path must be a non-empty string of at most ${BOUNDS.path} characters`);
      return { kind: "file", ticketId: pathId(captured(match, 1), "Ticket"), path };
    },
  },
  {
    pattern: /^\/api\/tickets\/([^/]+)\/reports\/([^/]+)$/,
    build: (match) => {
      const ticketId = boundedPathId(captured(match, 1), "Ticket");
      const raw = captured(match, 2);
      if (!ticketId.trim() || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new RequestError("invalid_input", "expected a Ticket and a positive Report sequence");
      return { kind: "report", ticketId, seq: Number(raw) };
    },
  },
  { pattern: /^\/api\/tickets\/([^/]+)$/, build: (match) => ({ kind: "ticket", ticketId: pathId(captured(match, 1), "Ticket") }) },
  { pattern: /^\/api\/access$/, build: () => ({ kind: "access" }) },
  { pattern: /^\/api\/update$/, build: (_, query) => {
    const requestId = query.get("requestId");
    if (requestId === null) return { kind: "update" };
    if (!requestIdPattern.test(requestId)) throw new RequestError("invalid_input", "invalid requestId");
    return { kind: "update", requestId };
  } },
  { pattern: /^\/api\/usage\/host$/, build: () => ({ kind: "host-usage" }) },
  {
    pattern: /^\/api\/usage\/models$/,
    build: (_match, query) => {
      const days = limit(query, "days", 30) ?? 7;
      if (days !== 1 && days !== 7 && days !== 30) throw new RequestError("invalid_input", "days must be 1, 7 or 30");
      return { kind: "model-usage", days };
    },
  },
  { pattern: /^\/api\/entries$/, build: () => ({ kind: "entries" }) },
  { pattern: /^\/api\/health$/, build: () => ({ kind: "health" }) },
  { pattern: /^\/api\/tasks$/, build: () => ({ kind: "tasks" }) },
  { pattern: /^\/api\/jobs$/, build: () => ({ kind: "jobs" }) },
  { pattern: /^\/api\/inbox$/, build: () => ({ kind: "inbox" }) },
  {
    pattern: /^\/api\/tickets$/,
    build: (_match, query) => {
      const statuses = statusesOf(query.getAll("status").length === 0 ? undefined : query.getAll("status"));
      const cursor = optional(query, "cursor");
      const size = limit(query, "limit", BOUNDS.tickets);
      return {
        kind: "tickets",
        ...(statuses === undefined ? {} : { status: statuses }),
        ...(cursor === undefined ? {} : { cursor }),
        limit: size ?? TICKETS_LIMIT_DEFAULT,
      };
    },
  },
  {
    pattern: /^\/api\/history$/,
    build: (_match, query) => {
      const before = optional(query, "before");
      return {
        kind: "history",
        conversation: conversationOfString(query.get("conversation")),
        ...(before === undefined ? {} : { before }),
        limit: limit(query, "limit", BOUNDS.history) ?? HISTORY_LIMIT_DEFAULT,
      };
    },
  },
  {
    pattern: /^\/api\/follow$/,
    build: (_match, query) => {
      const after = optional(query, "after");
      const blocks = query.get("blocks") === "1";
      return { kind: "follow", conversation: conversationOfString(query.get("conversation")), ...(after === undefined ? {} : { after }), ...(blocks ? { blocks: true } : {}) };
    },
  },
  { pattern: /^\/api\/agents$/, build: (_match, query) => ({ kind: "agents", conversation: conversationOfString(query.get("conversation")) }) },
  { pattern: /^\/api\/agent$/, build: (_match, query) => ({ kind: "agent", conversation: conversationOfString(query.get("conversation")) }) },
  { pattern: /^\/api\/models$/, build: () => ({ kind: "models" }) },
  { pattern: /^\/api\/input$/, build: () => ({ kind: "input" }) },
];

/** The request a GET path names, or `undefined` when no row matches. */
export function getRoute(path: string, query: URLSearchParams): Request | undefined {
  for (const route of GET_ROUTES) {
    const match = route.pattern.exec(path);
    if (match !== null) return route.build(match, query);
  }
  return undefined;
}
