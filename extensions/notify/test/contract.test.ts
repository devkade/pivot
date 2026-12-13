import { createECDH, randomBytes } from "node:crypto";
import type { WebhookRequest } from "@pivot/extension-api";
import { createFakeHostServices, createFakeSourceContext, runSourceContract, runWebhookContract } from "@pivot/extension-api/testing";
import { pivotExtension } from "../src/index.ts";

const services = createFakeHostServices({ entryId: "notifications" });
const create = () => pivotExtension.create({}, services);

runSourceContract({ observer: () => create().trigger! }, "device observer");

runWebhookContract(async () => {
  const api = create();
  const handle = await api.trigger!.start(async () => {}, { ...createFakeSourceContext(), observe: () => () => {} });
  const request: WebhookRequest = {
    method: "POST", path: "/devices", query: {}, headers: {},
    raw: Buffer.from(JSON.stringify({
      endpoint: "https://fcm.googleapis.com/fcm/send/contract",
      keys: { p256dh: createECDH("prime256v1").generateKeys().toString("base64url"), auth: randomBytes(16).toString("base64url") },
    })),
  };
  return {
    extension: api.webhook!,
    driver: {
      entryId: services.entryId,
      signed: () => ({ ...request, headers: { "x-pivot-device": "1", "sec-fetch-site": "same-origin" } }),
      unsigned: () => request,
    },
    dispose: () => handle?.stop(),
  };
});
