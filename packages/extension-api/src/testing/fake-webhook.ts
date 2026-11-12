// A webhook entry with nothing behind it: one public route an outside system signs with HMAC-SHA256 and one door route
// only the host's own door reaches. It is what `runWebhookContract` is checked against, and what an extension author
// reads to see what a route must answer.
import { createHmac } from "node:crypto";
import { threadKey } from "../thread.ts";
import { verifyHmac, type PublicReply, type WebhookAPI, type WebhookRequest, type WebhookRoute } from "../webhook-api.ts";
import type { WebhookContractAdapter, WebhookDriver } from "./webhook-contract.ts";

export const FAKE_WEBHOOK_SECRET = "fake-webhook-secret";
const SIGNATURE_HEADER = "x-fake-signature";

export interface FakeWebhookOptions {
  readonly secret?: string;
  readonly entryId?: string;
  // Reuse a webhook api a caller already built, so the driver signs for the same routes under test.
  readonly fake?: FakeWebhook;
}

export interface FakeWebhook {
  readonly api: WebhookAPI;
  readonly secret: string;
  readonly entryId: string;
  // What the public route accepted, in order.
  readonly accepted: readonly string[];
  // The headers a sender signing `body` sends.
  sign(body: Uint8Array): Readonly<Record<string, string>>;
}

const encode = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

export function createFakeWebhook(options: FakeWebhookOptions = {}): FakeWebhook {
  const secret = options.secret ?? FAKE_WEBHOOK_SECRET;
  const accepted: string[] = [];
  let raised = 0;

  const push: WebhookRoute = {
    path: "/push",
    methods: ["POST"],
    trust: "public",
    async handle(request: WebhookRequest): Promise<PublicReply> {
      const verified = verifyHmac(request.raw, request.headers[SIGNATURE_HEADER], secret);
      if (verified === undefined) return { status: 401, body: { error: "unverified sender" } };
      let payload: { text?: unknown };
      try {
        payload = JSON.parse(new TextDecoder().decode(request.raw)) as { text?: unknown };
      } catch {
        return { status: 400, body: { error: "body is not JSON" } };
      }
      const text = typeof payload.text === "string" ? payload.text : undefined;
      if (text === undefined) return { status: 400, body: { error: "text is required" } };
      accepted.push(text);
      await request.emit?.({
        triggerId: `fake-webhook-${++raised}`,
        threadKeys: [threadKey("fake-webhook:pushes")],
        author: { id: "fake-sender" },
        text,
        addressed: true,
        receivedAt: Date.now(),
        raw: { ...payload },
      });
      return { status: 202, verified, body: { taken: text } };
    },
  };

  const status: WebhookRoute = {
    path: "/status",
    methods: ["GET"],
    trust: "door",
    async handle(request: WebhookRequest) {
      // A door route still refuses what it cannot read: the host admits the request, it does not parse it.
      if (request.raw.byteLength > 0) {
        try {
          JSON.parse(new TextDecoder().decode(request.raw));
        } catch {
          return { status: 400, body: { error: "body is not JSON" } };
        }
      }
      return { status: 200, body: { accepted: accepted.length } };
    },
  };

  return {
    api: { kind: "webhook", routes: [push, status] },
    secret,
    entryId: options.entryId ?? "fake-webhook",
    accepted,
    sign(body) {
      return { [SIGNATURE_HEADER]: `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` };
    },
  };
}

export function createFakeWebhookAdapter(options: FakeWebhookOptions = {}): WebhookContractAdapter {
  const fake = options.fake ?? createFakeWebhook(options);
  const bodyFor = (route: WebhookRoute): Uint8Array => (route.path === "/push" ? encode({ text: "a push arrived" }) : new Uint8Array());
  const request = (route: WebhookRoute, headers: Readonly<Record<string, string>>): WebhookRequest => {
    const raw = bodyFor(route);
    return { method: route.methods[0]!, path: route.path, query: {}, headers: { "content-type": "application/json", ...headers }, raw };
  };
  const driver: WebhookDriver = {
    entryId: fake.entryId,
    signed: (route) => request(route, fake.sign(bodyFor(route))),
    unsigned: (route) => request(route, {}),
  };
  return { extension: fake.api, driver };
}
