// The push slot's contract (issue 08): what the host may assume of any entry that provides `webhook`. The host admits
// and bounds a request; the extension authenticates its own sender, so these cases drive each route the way a sender
// would and check the answers a route of this trust level may give.
import assert from "node:assert/strict";
import { isEntryId } from "../entry.ts";
import {
  WEBHOOK_BODY_BYTES,
  WEBHOOK_MAX_HEADERS,
  type WebhookAPI,
  type WebhookRequest,
  type WebhookRoute,
  type WebhookTrigger,
} from "../webhook-api.ts";
import { registerContract, type ContractCase } from "./contract.ts";

// The sender's side of an adapter: it builds the requests the extension's own senders send. For the fake it signs with
// the fake's secret; for a real extension it builds what that service posts (no network).
export interface WebhookDriver {
  // The entry id the host mounts these routes under; the sender posts to `/webhooks/<entryId><route.path>`.
  readonly entryId: string;
  // A request carrying whatever proves the sender (a signature header, a secret), for this route.
  signed(route: WebhookRoute): WebhookRequest | Promise<WebhookRequest>;
  // The same request with nothing that proves the sender.
  unsigned(route: WebhookRoute): WebhookRequest | Promise<WebhookRequest>;
}

export interface WebhookContractAdapter {
  readonly extension: WebhookAPI;
  readonly driver: WebhookDriver;
  dispose?(): Promise<void> | void;
}

export type MakeWebhookAdapter = () => WebhookContractAdapter | Promise<WebhookContractAdapter>;

const isPublic = (route: WebhookRoute): boolean => route.trust === "public";

async function inAdapter(
  makeAdapter: MakeWebhookAdapter,
  body: (adapter: WebhookContractAdapter) => Promise<void | { readonly skip: string }>,
): Promise<void | { readonly skip: string }> {
  const adapter = await makeAdapter();
  try {
    return await body(adapter);
  } finally {
    await adapter.dispose?.();
  }
}

// `handle` is typed per trust level; a case that treats both the same reads the status off the union.
const handle = (route: WebhookRoute, request: WebhookRequest): Promise<{ readonly status: number }> => route.handle(request as never);

// What a route answered, with the Triggers it raised through the request's `emit`.
async function call(route: WebhookRoute, request: WebhookRequest): Promise<{ status: number; verified: unknown; emitted: WebhookTrigger[] }> {
  const emitted: WebhookTrigger[] = [];
  const reply = await handle(route, {
    ...request,
    emit: async (trigger) => void emitted.push(trigger),
  });
  return { status: reply.status, verified: (reply as { verified?: unknown }).verified, emitted };
}

const tamper = (request: WebhookRequest): WebhookRequest => ({ ...request, raw: new Uint8Array([...request.raw, 0x21]) });

export function webhookContractCases(makeAdapter: MakeWebhookAdapter): readonly ContractCase[] {
  return [
    {
      name: "is a webhook api with at least one route",
      run: () =>
        inAdapter(makeAdapter, async ({ extension, driver }) => {
          assert.equal(extension.kind, "webhook");
          assert.ok(extension.routes.length > 0, "a webhook entry that mounts nothing is a settings mistake");
          assert.ok(isEntryId(driver.entryId), "the routes mount under an entry id");
        }),
    },
    {
      name: "every route mounts under its entry at a path claimed once",
      run: () =>
        inAdapter(makeAdapter, async ({ extension, driver }) => {
          const mounted = new Set<string>();
          for (const route of extension.routes) {
            assert.ok(route.path.startsWith("/"), `route path ${route.path} starts with "/"`);
            assert.ok(!route.path.includes("?") && !route.path.includes("#"), `route path ${route.path} holds no query or fragment`);
            assert.ok(route.methods.length > 0, `route ${route.path} serves at least one method`);
            for (const method of route.methods) assert.ok(method === "POST" || method === "GET", `route ${route.path} serves ${method}`);
            assert.ok(["door", "public"].includes(route.trust), `route ${route.path} declares its trust`);
            const full = `/webhooks/${driver.entryId}${route.path}`;
            assert.ok(!mounted.has(full), `two routes claim ${full}`);
            mounted.add(full);
          }
        }),
    },
    {
      name: "a public route answers 2xx only with a verified sender",
      run: () =>
        inAdapter(makeAdapter, async ({ extension, driver }) => {
          const routes = extension.routes.filter(isPublic);
          if (routes.length === 0) return { skip: "no public route" };
          for (const route of routes) {
            const reply = await call(route, await driver.signed(route));
            if (reply.status >= 300) continue;
            assert.ok(reply.verified !== undefined, `${route.path} answered ${reply.status} without a VerifiedSender`);
            const scheme = (reply.verified as { scheme?: unknown }).scheme;
            assert.ok(scheme === "hmac-sha256" || scheme === "shared-secret", `${route.path} verified with an unknown scheme`);
          }
        }),
    },
    {
      name: "a public route refuses a request that proves no sender",
      run: () =>
        inAdapter(makeAdapter, async ({ extension, driver }) => {
          const routes = extension.routes.filter(isPublic);
          if (routes.length === 0) return { skip: "no public route" };
          for (const route of routes) {
            const reply = await call(route, await driver.unsigned(route));
            assert.ok(reply.status >= 400, `${route.path} answered ${reply.status} to an unauthenticated sender`);
            assert.deepEqual(reply.emitted, [], `${route.path} raised a Trigger from an unauthenticated sender`);
          }
        }),
    },
    {
      name: "a public route refuses a body its sender did not sign",
      run: () =>
        inAdapter(makeAdapter, async ({ extension, driver }) => {
          const routes = extension.routes.filter(isPublic);
          if (routes.length === 0) return { skip: "no public route" };
          for (const route of routes) {
            const reply = await call(route, tamper(await driver.signed(route)));
            assert.ok(reply.status >= 400, `${route.path} answered ${reply.status} to a body changed after signing`);
          }
        }),
    },
    {
      name: "a route answers a status instead of throwing on bytes it cannot parse",
      run: () =>
        inAdapter(makeAdapter, async ({ extension, driver }) => {
          for (const route of extension.routes) {
            const request = await driver.signed(route);
            const reply = await call(route, { ...request, raw: new TextEncoder().encode("}{ not json") });
            assert.equal(typeof reply.status, "number", `${route.path} answered no status`);
            assert.ok(reply.status >= 400, `${route.path} answered ${reply.status} to bytes it cannot parse`);
          }
        }),
    },
    {
      name: "its senders stay inside the body and header bounds the host admits",
      run: () =>
        inAdapter(makeAdapter, async ({ extension, driver }) => {
          for (const route of extension.routes) {
            const request = await driver.signed(route);
            assert.ok(request.raw.byteLength <= WEBHOOK_BODY_BYTES, `${route.path} wants a body over ${WEBHOOK_BODY_BYTES} bytes`);
            const names = Object.keys(request.headers);
            assert.ok(names.length <= WEBHOOK_MAX_HEADERS, `${route.path} wants over ${WEBHOOK_MAX_HEADERS} headers`);
            for (const name of names) assert.equal(name, name.toLowerCase(), `the host lowercases header names (${name})`);
            assert.ok(route.methods.includes(request.method), `${route.path} is not served for ${request.method}`);
            assert.equal(request.path, route.path, `the host hands a route its own path`);
          }
        }),
    },
    {
      name: "a Trigger a route raises carries a primary Thread and no source of its own",
      run: () =>
        inAdapter(makeAdapter, async ({ extension, driver }) => {
          const raised: WebhookTrigger[] = [];
          for (const route of extension.routes) raised.push(...(await call(route, await driver.signed(route))).emitted);
          if (raised.length === 0) return { skip: "no route raises a Trigger" };
          for (const trigger of raised) {
            assert.ok(trigger.threadKeys.length >= 1, "a Trigger names the Thread it belongs to");
            assert.ok(trigger.triggerId.length > 0);
            assert.equal(typeof trigger.text, "string");
            assert.ok(Number.isFinite(trigger.receivedAt));
            assert.equal((trigger as { source?: unknown }).source, undefined, "the host fills the source with the mounting entry");
          }
        }),
    },
  ];
}

export function runWebhookContract(makeAdapter: MakeWebhookAdapter, name = "webhook contract"): void {
  registerContract(name, webhookContractCases(makeAdapter));
}
