// The API client and the follow stream: the only module that reaches the server. `fetch` and `EventSource` are passed
// in, so the actions run in a test with fakes and a shell has no way to the network but through them.

import type { StreamingActivity, Entry, StreamingAnswer, StreamingEvent } from "./types.ts";

interface FollowHandlers {
  readonly onOpen: () => void;
  readonly onEntries: (entries: readonly Entry[]) => void;
  readonly onPartial: (partial: StreamingAnswer | undefined) => void;
  readonly onBlock: (event: StreamingEvent) => void;
  readonly onActivity?: (activity: StreamingActivity | undefined) => void;
  readonly onError: () => void;
}

export interface Client {
  request<T = unknown>(path: string, init?: RequestInit): Promise<T>;
  post<T = unknown>(path: string, body: unknown): Promise<T>;
  /** Opens the follow stream of one conversation after entry `after`; returns `{ close() }`. */
  follow(conversation: string, after: string | undefined, handlers: FollowHandlers): { close(): void };
  /**
   * The served bundle's build id: `app.js`'s ETag digest, revalidated each call; undefined when it cannot be read. It is
   * compared with the id the page names for itself (`/app.js?v=<digest>`), so both are the digest without its quotes.
   */
  buildTag(): Promise<string | undefined>;
}

interface ClientDeps {
  readonly fetch: (input: URL, init?: RequestInit) => Promise<Response>;
  readonly EventSource: new (url: string) => EventSource;
  readonly origin: string;
}

/** `{ request(path, init), post(path, body), follow(conversation, after, handlers) }` against `origin`. */
export function createClient({ fetch, EventSource, origin }: ClientDeps): Client {
  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(new URL(path, origin), init);
    const body = await res.json().catch(() => undefined);
    if (!res.ok) throw Object.assign(new Error(body?.message ?? `요청 실패: ${res.status}`), { status: res.status });
    return body;
  }
  // The page's own bundle's ETag, as the digest its quotes wrap; undefined when it cannot be read, never a throw.
  async function appTag(): Promise<string | undefined> {
    try {
      // `no-cache` revalidates the page's own bundle: a 304 costs a request, a rebuild answers with the new ETag and the
      // browser keeps the bytes either way (`assets.ts` sends the same ETag).
      const res = await fetch(new URL("/app.js", origin), { cache: "no-cache" });
      const etag = res.headers.get("etag");
      return res.ok && etag !== null ? etag.replace(/^W\//, "").replace(/^"|"$/g, "") : undefined;
    } catch {
      return undefined;
    }
  }
  return {
    request,
    post: (path, body) => request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    buildTag: () => appTag(),
    follow(conversation, after, { onOpen, onEntries, onPartial, onBlock, onActivity, onError }) {
      // `blocks=1` asks a host that knows block events; an older host ignores it and keeps sending `partial` snapshots.
      const source = new EventSource(new URL(`/api/follow?conversation=${encodeURIComponent(conversation)}${after ? `&after=${encodeURIComponent(after)}` : ""}&blocks=1`, origin).href);
      source.onopen = () => onOpen();
      source.onmessage = (event) => {
        const payload = JSON.parse(event.data);
        if (payload.type === "entries") onEntries(payload.entries);
        else if (payload.type === "partial") onPartial(payload.partial ?? undefined);
        else if (payload.type === "block") onBlock(payload.block);
        else if (payload.type === "activity") onActivity?.(payload.activity ?? undefined);
      };
      source.onerror = () => {
        source.close();
        onError();
      };
      return { close: () => source.close() };
    },
  };
}
