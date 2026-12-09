import type { ConversationRef, CoreErrorCode } from "@pivot/core";

// The bounds, the error and the field readers of the request boundary, apart from the parser (request.ts) so a route
// module beside it (compaction-route.ts) reads its fields the same way without importing the parser that imports it.

// Every bound of a person's request lives here and nowhere else; past this module the server trusts its types. A
// webhook's own bounds are the extension API's (WEBHOOK_BODY_BYTES, WEBHOOK_MAX_HEADERS).
export const BOUNDS = { text: 100_000, id: 200, history: 50, tickets: 25, body: 104_096, path: 512, answers: 8 } as const;

type ApiErrorCode = CoreErrorCode | "not_found" | "forbidden" | "too_many" | "internal";

export interface ApiError {
  readonly code: ApiErrorCode;
  readonly message: string;
}

// Thrown by the field readers of request.ts and compaction-route.ts and caught by the two parsers; nothing past them sees it thrown.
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

// The query string's shape: "main" or a Ticket id.
export function conversationOfString(raw: string | null | undefined): ConversationRef {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > BOUNDS.id) {
    throw new RequestError("invalid_input", "conversation must be main or a Ticket id");
  }
  return raw === "main" ? "main" : { ticketId: raw };
}

export type Args = Readonly<Record<string, unknown>>;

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
