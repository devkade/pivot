// One message's own mode and what it is still waiting for: Option+Enter's body, the row a send leaves behind, and the
// row going away only when the conversation holds the message.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createActions } from "../src/state/actions/index.ts";
import { createClient } from "../src/state/client.ts";
import { matchesShortcut } from "../src/state/shortcuts.ts";
import { createStore, initialState, viewKey, type Store } from "../src/state/store.ts";
import type { View } from "../src/state/types.ts";

const MAIN: View = { kind: "main" };
const TICKET: View = { kind: "ticket", id: "T1" };

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body?: Record<string, unknown>;
}

class FakeStream {
  static open: FakeStream[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeStream.open.push(this);
  }
  close(): void {
    FakeStream.open = FakeStream.open.filter((each) => each !== this);
  }
  push(entries: readonly unknown[]): void {
    this.onmessage?.({ data: JSON.stringify({ type: "entries", entries }) });
  }
}

type Answer = { status: number; body: unknown };

// The host's answer to the page's reads, then to anything else: a conversation's history is one empty page, so a follow
// can open, and a send is accepted.
function answerOf(call: Call): Answer {
  if (call.path.startsWith("/api/history")) return { status: 200, body: { items: [], next: undefined } };
  return { status: 200, body: { result: "accepted" } };
}

function harness(answer: (call: Call) => Answer | Promise<Answer> = answerOf) {
  let ids = 0;
  FakeStream.open = [];
  const calls: Call[] = [];
  const fetch = async (url: URL, init?: { method?: string; body?: string }) => {
    const call: Call = { method: init?.method ?? "GET", path: `${url.pathname}${url.search}`, ...(init?.body === undefined ? {} : { body: JSON.parse(init.body) as Record<string, unknown> }) };
    calls.push(call);
    const answered = await answer(call);
    return {
      ok: answered.status < 400,
      status: answered.status,
      json: async () => answered.body,
      headers: { get: () => null },
    };
  };
  const storage = new Map<string, string>();
  const store = createStore(initialState());
  const actions = createActions({
    store,
    client: createClient({ fetch: fetch as never, EventSource: FakeStream as never, origin: "http://console.test" }),
    storage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    },
    setTimeout: () => 0,
    randomId: () => `m-${++ids}`,
    reload: () => undefined,
  });
  return { store, actions, calls };
}

test("hints follow the running mode and a save wins over a stale read", async () => {
  const input = { mode: "queue", path: "config.json", inEffect: false, runningMode: "steer" } as const;
  const { actions, store, calls } = harness(() => ({ status: 200, body: { input } }));
  assert.deepEqual(await actions.readInputMode(), input);
  assert.equal(calls[0]?.path, "/api/input");
  assert.equal(store.state.inputMode, "steer");
  const stale = actions.readInputMode();
  actions.applyInputMode({ mode: "queue", path: input.path, inEffect: true });
  await stale;
  assert.equal(store.state.inputMode, "queue");
});

test("a refused input read preserves the host's reason", async () => {
  const { actions } = harness(() => { throw new Error("run check-config"); });
  await assert.rejects(actions.readInputMode(), /check-config/);
});

const pendingOf = (state: Store["state"], view: View) => state.conversations.get(viewKey(view))?.pending ?? [];

test("Option+Enter is its own shortcut: Alt+Enter, and never plain Enter", () => {
  const option = { key: "Enter", altKey: true };
  assert.equal(matchesShortcut("send-other", option, true), true, "Option+Enter on a Mac");
  assert.equal(matchesShortcut("send-other", { key: "Enter" }, true), false, "plain Enter takes the setting's mode");
  assert.equal(matchesShortcut("send-other", { key: "Enter", shiftKey: true, altKey: true }, true), false, "Shift+Option+Enter is not ours");
  assert.equal(matchesShortcut("send-other", { key: "Enter", isComposing: true, altKey: true }, true), false, "an IME composition Enter is not a send");
  assert.equal(matchesShortcut("send", option, true), false, "and the two keys never mean the same thing");
});

test("a message sent with its own mode carries it, and the host's answer says what the message is waiting for", async () => {
  const { store, actions, calls } = harness((call) => ({
    status: 200,
    body: call.path === "/api/say" ? { result: "accepted", inputMode: "steer" } : { result: "accepted", delivery: "delivered", inputMode: "queue" },
  }));
  assert.equal(await actions.send(MAIN, "hurry", { mode: "other" }), true);
  assert.deepEqual(calls.at(-1)?.body, { text: "hurry", clientMessageId: "m-1", mode: "other" });
  assert.deepEqual(pendingOf(store.state, MAIN).map(({ id, text, mode }) => ({ id, text, mode })), [{ id: "m-1", text: "hurry", mode: "steer" }]);
  assert.equal(typeof pendingOf(store.state, MAIN)[0]?.at, "number", "each row carries when it was sent");

  assert.equal(await actions.send(TICKET, "and this", { mode: "other" }), true);
  assert.equal(calls.at(-1)?.path, "/api/deliver");
  assert.equal(calls.at(-1)?.body?.mode, "other", "the same press means the same thing on a Ticket");
  assert.equal(pendingOf(store.state, TICKET)[0]?.mode, "queue", "the Executor's row says what the host said");
});

test("a plain Enter names no mode, so the settings file decides", async () => {
  const { store, actions, calls } = harness();
  await actions.send(MAIN, "later");
  assert.deepEqual(calls.at(-1)?.body, { text: "later", clientMessageId: "m-1" });
  assert.deepEqual(pendingOf(store.state, MAIN).map(({ mode }) => mode), [undefined], "the row says only that the message is waiting");
});

test("a waiting row goes when the conversation takes the message, one row at a time", async () => {
  let id = 0;
  const { store, actions, calls } = harness();
  // Two identical messages, each its own row: they are two sends, told apart by their ids.
  const release = actions.watch(MAIN);
  await setImmediate();
  const stream = FakeStream.open[0]!;
  await actions.send(MAIN, "same words", { mode: "other" });
  await actions.send(MAIN, "same words", { mode: "other" });
  assert.equal(pendingOf(store.state, MAIN).length, 2);
  stream.push([{ id: `${++id}`, at: 2, kind: "user", triggerRef: "user:m-2", text: "same words" }]);
  assert.deepEqual(pendingOf(store.state, MAIN).map((row) => row.id), ["m-1"], "Steering overtook identical Queue text");
  stream.push([{ id: `${++id}`, at: 3, kind: "user", text: "[trigger y] new message in thread t\n\nsame words" }]);
  assert.deepEqual(pendingOf(store.state, MAIN), [], "the last one goes with the second entry");
  release();
  assert.ok(calls.length >= 2);
});

test("a message whose text is not what arrived keeps waiting", async () => {
  const { store, actions } = harness();
  const release = actions.watch(MAIN);
  await setImmediate();
  await actions.send(MAIN, "mine");
  FakeStream.open[0]!.push([{ id: "1", at: 2, kind: "user", text: "someone else's words" }]);
  assert.equal(pendingOf(store.state, MAIN).length, 1, "another person's message does not clear mine");
  release();
});

test("a message the conversation took before the acknowledgement leaves no row", async () => {
  // The core's entry streams from the same host, so it can arrive while the send is still out: a row added after it
  // would wait for an entry that already came.
  let during: (() => void) | undefined;
  const { store, actions } = harness(async (call) => {
    if (call.path !== "/api/say") return answerOf(call);
    during?.();
    await new Promise((done) => setTimeout(done, 5));
    return { status: 200, body: { result: "accepted", inputMode: "queue" } };
  });
  const release = actions.watch(MAIN);
  await setImmediate();
  const stream = FakeStream.open[0]!;
  during = () => stream.push([{ id: "9", at: 2, kind: "user", text: "[trigger x] new message in thread t\n\nbefore the ack" }]);
  assert.equal(await actions.send(MAIN, "before the ack"), true);
  assert.deepEqual(pendingOf(store.state, MAIN), [], "the conversation already holds it, so nothing is left waiting");
  // A message sent after it still gets its own row: the entries held when the request left decide.
  assert.equal(await actions.send(MAIN, "and this one waits"), true);
  assert.deepEqual(pendingOf(store.state, MAIN).map(({ text }) => text), ["and this one waits"]);
  release();
});

test("a duplicate acknowledgement and a refused send leave no waiting row", async () => {
  const duplicate = harness((call) => ({ status: 200, body: call.path === "/api/say" ? { result: "duplicate" } : { result: "duplicate" } }));
  await duplicate.actions.send(MAIN, "again");
  assert.deepEqual(pendingOf(duplicate.store.state, MAIN), [], "a repeat already reached the conversation");

  const refused = harness(() => ({ status: 503, body: { message: "offline" } }));
  assert.equal(await refused.actions.send(MAIN, "lost"), false);
  assert.deepEqual(pendingOf(refused.store.state, MAIN), [], "a message that never arrived is not waiting");
});
