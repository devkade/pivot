// The one place a raw request becomes a value the rest of the server trusts (boundary discipline). The union it builds
// and the two Records over its kinds live in request-kind.ts, the GET and POST tables in get-route.ts and post-route.ts,
// and the field readers in request-fields.ts, so this file is the order those are asked in and nothing else.
import type { TicketStatus } from "@pivot/core";
import type { EntryId, WebhookRoute } from "@pivot/extension-api";
import { compactionRoute } from "./compaction-route.ts";
import { getRoute } from "./get-route.ts";
import { postRoute } from "./post-route.ts";
import { asset, type ApiError, type Args, RequestError } from "./request-fields.ts";
import type { Request } from "./request-kind.ts";

export { BOUNDS, RequestError, statusOf, type ApiError } from "./request-fields.ts";
export { AUTH, WRITES, type Request, type RequestKind, type ThinkingLevel } from "./request-kind.ts";

// The Tickets `tasks` reports: everything that can still be worked on, a failed or faulted one included (it can be retried).
export const OPEN_STATUSES: readonly TicketStatus[] = ["working", "attention", "blocked", "idle", "faulted", "failed"];

function argsOf(value: unknown): Args {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new RequestError("invalid_input", "args must be an object");
  return value as Args;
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

/** The only parser of a person's HTTP request. Unknown route or method: `not_found`. */
export function parseRequest(raw: RawRequest): Parsed {
  const { method, path, query } = raw;
  const body = argsOf(raw.body ?? {});
  return parsed((): Request => {
    // A GET outside /api/ is one of the page's own files; the allowlist (assets.ts) decides whether it exists.
    if (method === "GET" && !path.startsWith("/api/")) {
      const name = asset(path);
      if (name === undefined) throw new RequestError("not_found", "no such route");
      return { kind: "asset", name };
    }
    const table = method === "GET" ? getRoute(path, query) : method === "POST" ? postRoute(path, query, body) : undefined;
    // The compaction routes answer their own three paths, which no table row names.
    const route = table ?? compactionRoute(method, path, query, body);
    if (route === undefined) throw new RequestError("not_found", "no such route");
    return route;
  });
}
