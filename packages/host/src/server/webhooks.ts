import { entryId, isEntryId, type EntryId, type WebhookAPI, type WebhookRoute } from "@pivot/extension-api";

// Where an entry's push routes live. The prefix is spelled here and nowhere else, so moving it is one edit.
const PREFIX = "/webhooks/";

export class WebhookMountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookMountError";
  }
}

// `undefined`: not a webhook path at all, so the person routes answer it. `unmounted`: under the prefix with nothing
// mounted, which is a 404 no person route may claim.
type WebhookLookup =
  | { readonly kind: "route"; readonly matched: { readonly entry: EntryId; readonly route: WebhookRoute; readonly path: string } }
  | { readonly kind: "unmounted" };

export interface MountedWebhooks {
  match(pathname: string): WebhookLookup | undefined;
  /** Every mounted path, for `pnpm --filter @pivot/host run status` and the tests. */
  readonly paths: readonly string[];
}

const pathOf = (entry: string, route: WebhookRoute): string => `${PREFIX}${entry}${route.path}`;

/**
 * Builds the table from the composed `webhooks` map before the port opens, so a webhook path exists from the first
 * accepted connection and a duplicate path fails the boot instead of shadowing a route at 3am.
 */
export function mountWebhooks(webhooks: ReadonlyMap<string, WebhookAPI>): MountedWebhooks {
  const byPath = new Map<string, { entry: EntryId; route: WebhookRoute }>();
  for (const [entry, api] of webhooks) {
    if (!isEntryId(entry)) throw new WebhookMountError(`webhook entry "${entry}" is not an entry id`);
    if (!Array.isArray(api.routes)) throw new WebhookMountError(`extensions.${entry}: invalid webhook routes`);
    for (const route of api.routes) {
      if (typeof route?.path !== "string" || !route.path.startsWith("/") || route.path.includes("?") || route.path.includes("#")) {
        throw new WebhookMountError(`extensions.${entry}: a webhook route path starts with "/" and holds no query or fragment`);
      }
      if (!Array.isArray(route.methods) || route.methods.length === 0) throw new WebhookMountError(`extensions.${entry}: a webhook route serves at least one method`);
      const full = pathOf(entry, route);
      if (new URL(full, "https://localhost").pathname !== full || typeof route.handle !== "function" ||
          (route.trust !== "door" && route.trust !== "public") || route.methods.some((method: unknown) => method !== "GET" && method !== "POST")) {
        throw new WebhookMountError(`extensions.${entry}: invalid webhook route`);
      }
      if (byPath.has(full)) throw new WebhookMountError(`extensions.${entry}: two webhook routes claim ${route.path}`);
      byPath.set(full, { entry: entryId(entry), route });
    }
  }
  return {
    paths: [...byPath.keys()],
    match(pathname) {
      if (!pathname.startsWith(PREFIX)) return undefined;
      const found = byPath.get(pathname);
      if (found === undefined) return { kind: "unmounted" };
      return { kind: "route", matched: { entry: found.entry, route: found.route, path: found.route.path } };
    },
  };
}

/** The public URL a sender posts to, for an extension that registers its own webhook. */
export const webhookUrlOf = (base: string, entry: string, path = ""): string => `${base.replace(/\/$/, "")}${PREFIX}${entry}${path}`;
