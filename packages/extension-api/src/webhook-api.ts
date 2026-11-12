import { createHmac, timingSafeEqual } from "node:crypto";
import type { ThreadKey } from "./thread.ts";
import type { Trigger } from "./trigger.ts";

// The push slot (structure 06): an outside system POSTs to the host, which mounts every route of an entry at
// `/webhooks/<entryId><path>`. The host only admits the request and bounds it; the extension authenticates its own
// sender, because only the extension knows what the sender signs with.

// The raw body a webhook may carry. A size, not a duration; 1 MiB, the operator socket's old frame cap (AGENTS.md).
export const WEBHOOK_BODY_BYTES = 1_048_576;
// Headers a webhook may carry. A count.
export const WEBHOOK_MAX_HEADERS = 64;

declare const verifiedBrand: unique symbol;
// Proof a sender was authenticated. Only the helpers below mint one, so a 2xx from a `public` route cannot be written
// without a check: `PublicReply` demands this value for every 2xx status.
export type VerifiedSender = { readonly [verifiedBrand]: true; readonly scheme: "hmac-sha256" | "shared-secret" };

const verified = (scheme: VerifiedSender["scheme"]): VerifiedSender => ({ scheme }) as VerifiedSender;

// `sha256=<hex>` (GitHub's shape) or a bare hex digest.
function digestOf(header: string): Buffer | undefined {
  const hex = header.startsWith("sha256=") ? header.slice(7) : header;
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) return undefined;
  return Buffer.from(hex, "hex");
}

/** Checks an HMAC-SHA256 signature over the bytes the sender signed. Never re-serialize the body before this. */
export function verifyHmac(raw: Uint8Array, header: string | undefined, secret: string): VerifiedSender | undefined {
  if (header === undefined || secret.length === 0) return undefined;
  const given = digestOf(header);
  if (given === undefined) return undefined;
  const expected = createHmac("sha256", secret).update(raw).digest();
  if (given.length !== expected.length) return undefined;
  return timingSafeEqual(given, expected) ? verified("hmac-sha256") : undefined;
}

/** Checks a shared secret a sender sends verbatim (a token header, a query value). Constant time over equal lengths. */
export function verifySecret(given: string | undefined, secret: string): VerifiedSender | undefined {
  if (given === undefined || secret.length === 0) return undefined;
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(secret, "utf8");
  if (a.length !== b.length) return undefined;
  return timingSafeEqual(a, b) ? verified("shared-secret") : undefined;
}

// What a route may turn a request into: a Trigger with no `source`. The host fills the source with the entry the route
// is mounted under, so one entry cannot push a Trigger that claims to come from another.
export type WebhookTrigger = Omit<Trigger, "source"> & { readonly threadKeys: readonly [ThreadKey, ...ThreadKey[]] };

export interface WebhookRequest {
  readonly method: "POST" | "GET";
  // The path after the namespace, e.g. "/issue". The host mounts it at `/webhooks/<entryId><path>`.
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  // Lowercased names; a repeated header keeps its first value.
  readonly headers: Readonly<Record<string, string | undefined>>;
  // The bytes the sender signed. Parse after verification, never before.
  readonly raw: Uint8Array;
  // Delivers a Trigger through the path a listener uses. Absent when the entry bound no `trigger`, so a route-only
  // entry is refused at settings time instead of at 3am.
  readonly emit?: (trigger: WebhookTrigger) => Promise<void>;
}

interface RouteBase {
  readonly path: `/${string}`;
  readonly methods: readonly ("POST" | "GET")[];
}

/** Reachable only from the door: loopback, or the tailnet allowlist. Never over Funnel. */
export interface DoorRoute extends RouteBase {
  readonly trust: "door";
  handle(request: WebhookRequest): Promise<{ readonly status: number; readonly body?: unknown }>;
}

/** Reachable wherever the door admits, Tailscale Funnel included: the extension verifies its sender itself. */
export interface PublicRoute extends RouteBase {
  readonly trust: "public";
  handle(request: WebhookRequest): Promise<PublicReply>;
}

export type PublicReply =
  | { readonly status: 200 | 201 | 202 | 204; readonly verified: VerifiedSender; readonly body?: unknown }
  | { readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500 | 503; readonly body?: unknown };

export type WebhookRoute = DoorRoute | PublicRoute;

export interface WebhookAPI {
  readonly kind: "webhook";
  readonly routes: readonly WebhookRoute[];
}
