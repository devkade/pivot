// The API client and the follow stream: the only module that reaches the server. `fetch` and `EventSource` are passed
// in, so the actions run in a test with fakes and a shell has no way to the network but through them.

/** `{ request(path, init), post(path, body), follow(conversation, after, handlers) }` against `origin`. */
export function createClient({ fetch, EventSource, origin }) {
  async function request(path, init) {
    const res = await fetch(new URL(path, origin), init);
    const body = await res.json().catch(() => undefined);
    if (!res.ok) throw Object.assign(new Error(body?.message ?? `request failed: ${res.status}`), { status: res.status });
    return body;
  }
  return {
    request,
    post: (path, body) => request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    /** Opens the follow stream of one conversation after entry `after`; returns `{ close() }`. */
    follow(conversation, after, { onOpen, onEntries, onError }) {
      const source = new EventSource(new URL(`/api/follow?conversation=${encodeURIComponent(conversation)}${after ? `&after=${encodeURIComponent(after)}` : ""}`, origin).href);
      source.onopen = () => onOpen();
      source.onmessage = (event) => {
        const payload = JSON.parse(event.data);
        if (payload.type === "entries") onEntries(payload.entries);
      };
      source.onerror = () => {
        source.close();
        onError();
      };
      return { close: () => source.close() };
    },
  };
}
