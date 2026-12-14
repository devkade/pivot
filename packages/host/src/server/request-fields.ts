import type { ConversationRef, CoreErrorCode } from "@pivot/core";
import { IMAGE_UPLOAD_MAX_BYTES, IMAGES_PER_MESSAGE_MAX } from "@pivot/extension-api";

// The bounds, the error and the field readers of the request boundary, apart from the parser (request.ts) and the two
// route tables (get-route.ts, post-route.ts), so a route module beside them reads its fields the same way without
// importing the parser that imports it.

// Every bound of a person's request lives here and nowhere else; past this module the server trusts its types. A
// webhook's own bounds are the extension API's (WEBHOOK_BODY_BYTES, WEBHOOK_MAX_HEADERS).
export const BOUNDS = { text: 100_000, id: 200, history: 50, tickets: 25, body: 104_096, path: 512, answers: 8 } as const;

type ApiErrorCode = CoreErrorCode | "conflict" | "not_found" | "forbidden" | "too_many" | "internal";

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
  if (code === "conflict" || code === "trigger_owned" || code === "ticket_stopped") return 409;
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

export function imageFields(args: Args): readonly { readonly data: string; readonly mimeType: string }[] | undefined {
  if (args.images === undefined) return undefined;
  if (!Array.isArray(args.images) || args.images.length === 0 || args.images.length > IMAGES_PER_MESSAGE_MAX) {
    throw new RequestError("invalid_input", `images must contain 1 to ${IMAGES_PER_MESSAGE_MAX} images`);
  }
  return args.images.map((value: unknown) => {
    if (typeof value !== "object" || value === null) throw new RequestError("invalid_input", "each image needs base64 data");
    const fields = value as Args;
    return { data: textField(fields, "data", 4 * Math.ceil(IMAGE_UPLOAD_MAX_BYTES / 3)), mimeType: optionalTextField(fields, "mimeType", BOUNDS.id) ?? "application/octet-stream" };
  });
}

export function sayTextField(args: Args, hasImages: boolean): string {
  if (hasImages && (args.text === undefined || args.text === "")) return "";
  return textField(args, "text", BOUNDS.text);
}

export function optionalTextField(args: Args, name: string, max: number): string | undefined {
  return args[name] === undefined ? undefined : textField(args, name, max);
}

// The asset a GET outside /api/ names, or `undefined`. One directory deep at most and never `.` or `..`: the page's
// layers live in state/, parts/ and shells/. The allowlist (assets.ts), not this check, decides whether the file exists.
const ASSET_NAME_RE = /^(?:[\w-][\w.-]*\/)?[\w-][\w.-]*$/;
/** The page's own file a GET outside `/api/` names, or `undefined` when the path is not one asset name. */
export function asset(pathname: string): string | undefined {
  if (pathname === "/" || pathname === "/index.html") return "index.html";
  const name = pathname.slice(1);
  return pathname.startsWith("/api/") || !ASSET_NAME_RE.test(name) ? undefined : name;
}

/** A path id, percent-decoded: an escape that does not decode is the caller's `invalid_input`, not a fault. */
export function pathId(segment: string, what: string): string {
  try {
    return decodeURIComponent(segment);
  } catch (error) {
    if (error instanceof URIError) throw new RequestError("invalid_input", `the ${what} id is not valid percent-encoding`);
    throw error;
  }
}

/** A path id that names something the request acts on: decoded, non-empty, and within the id bound. */
export function boundedPathId(segment: string, what: string): string {
  const id = pathId(segment, what);
  if (id.length === 0 || id.length > BOUNDS.id) throw new RequestError("invalid_input", `the ${what} id must be at most ${BOUNDS.id} characters`);
  return id;
}
