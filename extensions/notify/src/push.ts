// Web Push enrollment, encryption and disposal of expired subscriptions.
import { ECDH } from "node:crypto";
import webpush, { type PushSubscription } from "web-push";
import { STORE_MAX_BYTES, storeBytes, type ExtensionStore, type WebhookAPI } from "@pivot/extension-api";

type Devices = {
  version: 1;
  vapid: { publicKey: string; privateKey: string };
  subscriptions: PushSubscription[];
};

function devices(value: Record<string, unknown> | undefined): Devices {
  if (!value) return { version: 1, vapid: webpush.generateVAPIDKeys(), subscriptions: [] };
  if (value.version !== 1) throw new Error("Unsupported subscription format");
  return value as Devices;
}

// Never turn a submitted URL into an arbitrary outbound request. Only accept browser push services.
function subscription(raw: Uint8Array, check: boolean): PushSubscription | undefined {
  try {
    // A wrapped lookup must also be rejected as a registration by older hosts.
    const input = JSON.parse(Buffer.from(raw).toString());
    const { endpoint, keys } = check ? input.subscription : input;
    if (typeof endpoint !== "string" || endpoint.length > 4096) return;
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash) return;
    if (!/^(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)*push\.apple\.com|(?:[a-z0-9-]+\.)+notify\.windows\.com)$/.test(url.hostname)) return;
    const { auth, p256dh } = keys;
    if (typeof auth !== "string" || typeof p256dh !== "string" || !/^[\w-]{22}$/.test(auth) || !/^[\w-]{87}$/.test(p256dh)) return;
    ECDH.convertKey(Buffer.from(p256dh, "base64url"), "prime256v1");
    return { endpoint: url.href, keys: { auth, p256dh } };
  } catch {
    return;
  }
}

/** Expose only the public key and confirmation of the submitted subscription. */
export function registration(current: () => ExtensionStore | undefined): WebhookAPI {
  return { kind: "webhook", routes: [{
    trust: "door", path: "/devices", methods: ["GET", "POST"],
    async handle(request) {
      const store = current();
      if (!store) return { status: 503 };
      if (request.headers["x-pivot-device"] !== "1" || request.headers["sec-fetch-site"] !== "same-origin") return { status: 403 };
      try {
        if (request.method === "GET") {
          const state = await store.commit("devices", devices);
          return { status: 200, body: { publicKey: devices(state).vapid.publicKey } };
        }
        const check = request.query.check === "1";
        const item = subscription(request.raw, check);
        if (!item) return { status: 400 };
        if (check) {
          const value = await store.read("devices");
          const registered = value !== undefined && devices(value).subscriptions.some(other =>
            other.endpoint === item.endpoint && other.keys.auth === item.keys.auth && other.keys.p256dh === item.keys.p256dh);
          return { status: 200, body: { registered } };
        }
        await store.commit("devices", (value) => {
          const state = devices(value);
          state.subscriptions = state.subscriptions.filter((other) => other.endpoint !== item.endpoint);
          if (request.query.remove !== "1") {
            state.subscriptions.push(item);
            if (storeBytes({ devices: state }) > STORE_MAX_BYTES / 2) throw new Error("Device storage full");
          }
          return state;
        });
        return { status: 200 };
      } catch {
        return { status: 503 };
      }
    },
  }] };
}

/** No browser delivery claim is needed before the first registration. */
export async function hasDevices(store: ExtensionStore): Promise<boolean> {
  const value = await store.read("devices");
  return value !== undefined && devices(value).subscriptions.length > 0;
}

/** Attempt each device independently and surface failures without including endpoints. */
export async function broadcast(store: ExtensionStore, message: string): Promise<void> {
  const value = await store.read("devices");
  if (!value) return;
  const { subscriptions, vapid } = devices(value);
  const sent = await Promise.allSettled(subscriptions.map(async (device) => {
    try {
      await webpush.sendNotification(device, message, {
        TTL: 300, timeout: 10000, vapidDetails: { ...vapid, subject: "https://github.com/devkade/pivot" },
      });
    } catch (error) {
      if (!(error instanceof webpush.WebPushError) || ![404, 410].includes(error.statusCode)) throw error;
      await store.commit("devices", (old) => {
        const state = devices(old);
        state.subscriptions = state.subscriptions.filter((other) => other.endpoint !== device.endpoint || other.keys.auth !== device.keys.auth);
        return state;
      });
    }
  }));
  if (sent.some((result) => result.status === "rejected")) throw new Error("Delivery failed");
}
