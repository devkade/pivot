// The API client and the follow stream: the only module that reaches the server. `fetch` and `EventSource` are passed
// in, so the actions run in a test with fakes and a shell has no way to the network but through them.

import type { Entry, StreamingAnswer, StreamingEvent } from "./types.ts";

interface FollowHandlers {
  readonly onOpen: () => void;
  readonly onEntries: (entries: readonly Entry[]) => void;
  readonly onPartial: (partial: StreamingAnswer | undefined) => void;
  readonly onBlock: (event: StreamingEvent) => void;
  readonly onError: () => void;
}

export interface Client {
  request<T = unknown>(path: string, init?: RequestInit): Promise<T>;
  post<T = unknown>(path: string, body: unknown): Promise<T>;
  /** Opens the follow stream of one conversation after entry `after`; returns `{ close() }`. */
  follow(conversation: string, after: string | undefined, handlers: FollowHandlers): { close(): void };
  /** The served page's build id (the host's ETag for `app.js`), revalidated each call; undefined when it cannot be read. */
  buildTag(): Promise<string | undefined>;
  /**
   * The build this document is running: the ETag the cache holds for its own `app.js`, read without a request, so a
   * rebuild between the page load and the first check cannot pass for the page's own code. Undefined when the browser
   * will not answer without one.
   */
  loadedBuildTag(): Promise<string | undefined>;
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
  // The page's own bundle's ETag; undefined when it cannot be read, never a throw.
  async function appTag(cache: RequestCache, mode: RequestMode): Promise<string | undefined> {
    try {
      const res = await fetch(new URL("/app.js", origin), { cache, mode });
      return res.ok ? (res.headers.get("etag") ?? undefined) : undefined;
    } catch {
      return undefined;
    }
  }
  return {
    request,
    post: (path, body) => request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    // `no-cache` revalidates the page's own bundle: a 304 costs a request, a rebuild answers with the new ETag and the
    // browser keeps the bytes either way (`assets.ts` sends the same ETag).
    buildTag: () => appTag("no-cache", "cors"),
    // `only-if-cached` answers from the cache with no request at all; the browser refuses it outside same-origin mode.
    loadedBuildTag: () => appTag("only-if-cached", "same-origin"),
    follow(conversation, after, { onOpen, onEntries, onPartial, onBlock, onError }) {
      // `blocks=1` asks a host that knows block events; an older host ignores it and keeps sending `partial` snapshots.
      const source = new EventSource(new URL(`/api/follow?conversation=${encodeURIComponent(conversation)}${after ? `&after=${encodeURIComponent(after)}` : ""}&blocks=1`, origin).href);
      source.onopen = () => onOpen();
      source.onmessage = (event) => {
        const payload = JSON.parse(event.data);
        if (payload.type === "entries") onEntries(payload.entries);
        else if (payload.type === "partial") onPartial(payload.partial ?? undefined);
        else if (payload.type === "block") onBlock(payload.block);
      };
      source.onerror = () => {
        source.close();
        onError();
      };
      return { close: () => source.close() };
    },
  };
}
