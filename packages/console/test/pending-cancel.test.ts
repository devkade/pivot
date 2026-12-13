// The × and the pencil on a waiting message: both ask the core first, because only the core can stop a message from
// running. A withdrawal takes exactly that row away; anything the core refuses keeps the row (the conversation will show
// what became of it) and says why. The pencil puts the message back into the composer, beside the draft that was there.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createActions } from "../src/state/actions/index.ts";
import { createClient } from "../src/state/client.ts";
import { createStore, initialState, viewKey } from "../src/state/store.ts";
import type { View } from "../src/state/types.ts";

const MAIN: View = { kind: "main" };
const ticket = (id: string): View => ({ kind: "ticket", id });

const ANSWER: Readonly<Record<string, unknown>> = {
  "/api/say": { result: "accepted", inputMode: "queue" },
  "/api/deliver": { result: "accepted", delivery: "delivered", inputMode: "queue" },
};

interface Call {
  readonly path: string;
  readonly body?: Record<string, unknown>;
}

/** The actions over a fresh state, with the server answering as `answers` says and recording every POST. */
function harness(answers: (path: string) => { status: number; body: unknown } = (path) => ({ status: 200, body: ANSWER[path] ?? {} })) {
  let ids = 0;
  const stored = new Map<string, string>();
  const calls: Call[] = [];
  const client = createClient({
    fetch: (async (url: URL, init?: { method?: string; body?: string }) => {
      const answer = answers(url.pathname);
      calls.push({ path: url.pathname, ...(init?.body === undefined ? {} : { body: JSON.parse(init.body) as Record<string, unknown> }) });
      return { ok: answer.status < 400, status: answer.status, json: async () => answer.body, headers: { get: () => null } };
    }) as never,
    EventSource: class {} as never,
    origin: "http://console.test",
  });
  const store = createStore(initialState());
  const actions = createActions({
    store,
    client,
    storage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) },
    setTimeout: () => 0,
    randomId: () => `m-${++ids}`,
    reload: () => undefined,
  });
  return { store, actions, calls, stored };
}

const pendingOf = (store: ReturnType<typeof createStore>, view: View) => store.state.conversations.get(viewKey(view))?.pending ?? [];

test("the × withdraws that one message in the core, and only that row goes", async () => {
  const { store, actions, calls } = harness((path) => (path === "/api/withdraw" ? { status: 200, body: { result: "withdrawn" } } : { status: 200, body: ANSWER[path] ?? {} }));
  await actions.send(MAIN, "same words", { mode: "other" });
  await actions.send(MAIN, "same words", { mode: "other" });
  assert.equal(pendingOf(store, MAIN).length, 2, "two identical messages are two rows");

  assert.equal(await actions.cancelPending(MAIN, "m-1"), true);
  assert.deepEqual(calls.at(-1), { path: "/api/withdraw", body: { clientMessageId: "m-1" } }, "the core is asked, by the id the message was sent under");
  assert.deepEqual(pendingOf(store, MAIN).map(({ id }) => id), ["m-2"], "the duplicate text keeps its own row");
});

test("a Ticket's waiting message is withdrawn in that Ticket's Executor", async () => {
  const { actions, calls } = harness((path) => (path === "/api/withdraw" ? { status: 200, body: { result: "withdrawn" } } : { status: 200, body: ANSWER[path] ?? {} }));
  await actions.send(ticket("T1"), "later", { mode: "queue" });
  assert.equal(await actions.cancelPending(ticket("T1"), "m-1"), true);
  assert.deepEqual(calls.at(-1), { path: "/api/withdraw", body: { ticketId: "t1".toUpperCase(), clientMessageId: "m-1" } });
});

test("a message a run already read stays where it is, and the page says why", async () => {
  const { store, actions } = harness((path) => (path === "/api/withdraw" ? { status: 200, body: { result: "placed" } } : { status: 200, body: ANSWER[path] ?? {} }));
  await actions.send(MAIN, "already read");
  assert.equal(await actions.cancelPending(MAIN, "m-1"), false, "the core could not take it back");
  assert.equal(pendingOf(store, MAIN).length, 1, "so the row waits for the conversation to show what it did");
  assert.match(store.state.status, /이미 실행 중인 턴이 읽어서/);
});

test("a refused or failed withdrawal never claims the message was cancelled", async () => {
  const { store, actions } = harness((path) => (path === "/api/withdraw" ? { status: 503, body: { message: "offline" } } : { status: 200, body: ANSWER[path] ?? {} }));
  await actions.send(MAIN, "kept");
  assert.equal(await actions.cancelPending(MAIN, "m-1"), false);
  assert.equal(pendingOf(store, MAIN).length, 1);
  assert.match(store.state.status, /취소하지 못했습니다/);
});

test("the pencil withdraws the message and puts it back in the composer, beside the draft that was there", async () => {
  const { store, actions, stored, calls } = harness((path) => (path === "/api/withdraw" ? { status: 200, body: { result: "withdrawn" } } : { status: 200, body: ANSWER[path] ?? {} }));
  await actions.send(MAIN, "waiting words");
  actions.setDraft(MAIN, "초안");
  assert.equal(await actions.editPending(MAIN, "m-1"), true);
  assert.deepEqual(calls.at(-1), { path: "/api/withdraw", body: { clientMessageId: "m-1" } });
  assert.equal(actions.draftOf(MAIN), "초안\nwaiting words", "the draft stays, and the recalled message follows it");
  assert.equal(pendingOf(store, MAIN).length, 0, "the row left with the withdrawal");
  assert.equal(store.version("compose"), 1, "and the composer is told to take the draft and the focus");
  assert.ok([...stored.values()].includes("초안\nwaiting words"));
});

test("overlapping recalls reserve draft capacity before withdrawing either row", async () => {
  const { store, actions, calls } = harness((path) => ({ status: 200, body: ANSWER[path] ?? { result: "withdrawn" } }));
  const image = { name: "photo", mimeType: "image/png", data: "YQ==" } as const;
  for (const text of ["first", "second"]) {
    actions.addAttachments(MAIN, [image, image]);
    await actions.send(MAIN, text);
  }
  actions.addAttachments(MAIN, [image]);
  const edits = pendingOf(store, MAIN).map((row) => actions.editPending(MAIN, row.id));
  assert.equal(actions.addAttachments(MAIN, [image, image]).length, 1);
  assert.deepEqual(await Promise.all(edits), [true, false]);
  assert.equal(calls.filter((call) => call.path === "/api/withdraw").length, 1);
  assert.equal(pendingOf(store, MAIN).length, 1);
  assert.equal(store.state.attachments.get(viewKey(MAIN))?.length, 4);
});

test("recall preserves images on both drafts and a double click restores the message once", async () => {
  const { store, actions, calls } = harness((path) => ({ status: 200, body: ANSWER[path] ?? { result: "withdrawn" } }));
  actions.addAttachments(MAIN, [{ name: "sent", mimeType: "image/png", data: "YQ==" }]);
  await actions.send(MAIN, "original [Image #1]");
  actions.addAttachments(MAIN, [{ name: "draft", mimeType: "image/png", data: "Yg==" }]);
  actions.setDraft(MAIN, "draft [Image #1]");
  const first = actions.editPending(MAIN, "m-2");
  const second = actions.editPending(MAIN, "m-2");
  actions.setDraft(MAIN, "updated [Image #1]");
  assert.deepEqual(await Promise.all([first, second]), [true, false]);
  assert.equal(calls.filter((item) => item.path === "/api/withdraw").length, 1);
  assert.equal(actions.draftOf(MAIN), "updated [Image #1]\noriginal [Image #2]");
  assert.deepEqual(store.state.attachments.get("main")?.map(({ name, label }) => [name, label]), [["draft", 1], ["sent", 2]]);
});

test("a message the core would not give back is not typed twice", async () => {
  const { store, actions } = harness((path) => (path === "/api/withdraw" ? { status: 200, body: { result: "settled" } } : { status: 200, body: ANSWER[path] ?? {} }));
  await actions.send(MAIN, "done already");
  actions.setDraft(MAIN, "");
  assert.equal(await actions.editPending(MAIN, "m-1"), false);
  assert.equal(actions.draftOf(MAIN), "", "the composer is untouched");
  assert.equal(pendingOf(store, MAIN).length, 1, "and the row waits for the conversation's own entry");
  await setImmediate();
});
