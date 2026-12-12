// The console's shared state layer (src/state/): the store, the URL's view, the API client and the actions, driven
// with no DOM. Both shells (desktop and phone) read this one state, so what is tested here holds in either.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import fc from "fast-check";
import { createActions, entriesOfView, partialsOfView, reportRefOf, savedChoices, ticketOf } from "../src/state/actions/index.ts";
import { answerChoiceKey, answeringQuestion } from "../src/state/actions/answer.ts";
import { buildOfModuleUrl } from "../src/state/actions/running-build.ts";
import { createClient } from "../src/state/client.ts";
import { firstScreen } from "../src/state/frame.ts";
import { formatRoute, hashFollower, pageTitle, parseRoute } from "../src/state/route.ts";
import { ALL, createStore, initialState, type Store, viewKey, viewOfKey } from "../src/state/store.ts";
import type { CompactionRequest, CompactionStatus, Entry, StreamingAnswer, StreamingEvent, View } from "../src/state/types.ts";

const MAIN: View = { kind: "main" };
const ticket = (id: string) => ({ kind: "ticket", id }) as const;

// ---- the server the client talks to: answers by route, records every request, streams on demand ----------------------

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
}

class Streams {
  readonly open: FakeEventSource[] = [];
  opened = 0;
}

class FakeEventSource {
  static streams = new Streams();
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  readonly url: URL;
  constructor(url: string) {
    this.url = new URL(url);
    FakeEventSource.streams.open.push(this);
    FakeEventSource.streams.opened += 1;
  }
  close(): void {
    this.closed = true;
    const at = FakeEventSource.streams.open.indexOf(this);
    if (at !== -1) FakeEventSource.streams.open.splice(at, 1);
  }
  push(entries: unknown[]): void {
    this.onmessage?.({ data: JSON.stringify({ type: "entries", entries }) });
  }
  pushPartial(partial: StreamingAnswer | null): void {
    this.onmessage?.({ data: JSON.stringify({ type: "partial", partial }) });
  }
  pushBlock(event: StreamingEvent): void {
    this.onmessage?.({ data: JSON.stringify({ type: "block", block: event }) });
  }
}

type Answer = { status: number; body: unknown; etag?: string } | undefined;
// A route may answer later (a promise), as a slow server would.
type Route = (call: Call) => Answer | Promise<Answer>;

// The host's answer to the page's list reads, `status=` filter applied: one page, no cursor. A Ticket given without a
// status is in flight.
function listed(tickets: readonly { ticketId: string; displayId?: string; status?: string }[], call: Call): Answer {
  const url = new URL(call.path, "http://console.test");
  if (url.pathname !== "/api/tickets") return undefined;
  const statuses = url.searchParams.getAll("status");
  return { status: 200, body: { items: tickets.filter((ticket) => statuses.includes(ticket.status ?? "working")), counts: {} } };
}

function harness(route: Route = () => undefined, randomId = () => "m-1", stored = new Map<string, string>(), runningBuild?: () => string | undefined) {
  const reloads = { count: 0 };
  FakeEventSource.streams = new Streams();
  const calls: Call[] = [];
  const timers: (() => void)[] = [];
  const storage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  };
  const fetch = async (url: URL, init?: { method?: string; body?: string }) => {
    const call: Call = { method: init?.method ?? "GET", path: `${url.pathname}${url.search}`, ...(init?.body === undefined ? {} : { body: JSON.parse(init.body) }) };
    calls.push(call);
    const answer = (await route(call)) ?? listed([], call) ?? { status: 200, body: call.path.startsWith("/api/history") ? { items: [], next: undefined } : { result: "accepted" } };
    return {
      ok: answer.status < 400,
      status: answer.status,
      json: async () => answer.body,
      headers: { get: (name: string) => (name.toLowerCase() === "etag" ? (answer.etag ?? null) : null) },
    };
  };
  const client = createClient({ fetch: fetch as never, EventSource: FakeEventSource as never, origin: "http://console.test" });
  const store = createStore(initialState());
  const topics: string[] = [];
  for (const topic of ["view", "tickets", "conversation", "connection", "composer", "agent", "settings", "theme"] as const) store.on(topic, (detail?: string) => topics.push(detail === undefined ? topic : `${topic}:${detail}`));
  const actions = createActions({
    store,
    client,
    storage,
    setTimeout: (fn: () => void) => void timers.push(fn),
    randomId,
    reload: () => void (reloads.count += 1),
    ...(runningBuild === undefined ? {} : { runningBuild }),
  });
  return { store, actions, calls, timers, stored, topics, client, reloads, streams: FakeEventSource.streams };
}

function workingOf(state: Store["state"], view: View): { kind: string; name?: string } | undefined {
  return state.conversations.get(viewKey(view))?.working;
}

test("working starts before send resolves, follows model/tools, ends only with the run, and reports failed sends", async () => {
  let finish!: (answer: Answer) => void;
  const { store, actions } = harness((call) => call.path === "/api/say" ? new Promise<Answer>((resolve) => { finish = resolve; }) : undefined);
  const release = actions.watch(MAIN);
  await setImmediate();
  const sent = actions.send(MAIN, "hello");
  assert.equal(workingOf(store.state, MAIN)?.kind, "sending");
  finish({ status: 200, body: {} });
  await sent;
  assert.equal(workingOf(store.state, MAIN)?.kind, "waiting");
  const stream = FakeEventSource.streams.open[0]!;
  const activity = (value: unknown) => stream.onmessage?.({ data: JSON.stringify({ type: "activity", activity: value }) });
  activity(null);
  assert.equal(workingOf(store.state, MAIN)?.kind, "waiting", "an initial idle snapshot cannot cancel the queued send");
  activity({ kind: "model", id: "run-1" });
  assert.equal(workingOf(store.state, MAIN)?.kind, "model");
  stream.push([{ id: "1", at: 1, kind: "tool_call", tool: "bash" }]);
  activity({ kind: "tool", id: "tool-1", name: "bash" });
  assert.equal(workingOf(store.state, MAIN)?.name, "bash");
  stream.pushBlock({ type: "generation.end", conversation: "main", gen: "g", entryIds: [] });
  assert.equal(workingOf(store.state, MAIN)?.kind, "tool", "generation end is not run end");
  activity(null);
  assert.equal(workingOf(store.state, MAIN), undefined);
  activity({ kind: "model", id: "run-2" });
  stream.onerror?.();
  assert.equal(workingOf(store.state, MAIN)?.kind, "disconnected", "a broken stream must not claim live model work");
  release();
  const failed = harness((call) => call.path === "/api/say" ? { status: 503, body: { message: "offline" } } : undefined);
  await failed.actions.send(MAIN, "hello");
  assert.equal(workingOf(failed.store.state, MAIN)?.kind, "error");
  assert.equal(workingOf(failed.store.state, MAIN)?.name, "offline");
});

test("a coalesced fast run or committed answer clears queued feedback, and a released follow clears stale activity", async () => {
  const { store, actions } = harness();
  const release = actions.watch(MAIN);
  await setImmediate();
  const stream = FakeEventSource.streams.open[0]!;
  const idle = () => stream.onmessage?.({ data: JSON.stringify({ type: "activity", activity: null }) });
  idle();
  await actions.send(MAIN, "fast failure");
  idle();
  assert.equal(workingOf(store.state, MAIN), undefined, "only the opening idle snapshot is ignored");
  await actions.send(MAIN, "fast answer");
  stream.push([{ id: "2", at: 2, kind: "assistant", text: "done" }]);
  assert.equal(workingOf(store.state, MAIN), undefined, "an answer clears optimism even if busy was coalesced away");
  stream.onmessage?.({ data: JSON.stringify({ type: "activity", activity: { kind: "tool", id: "tool-1", name: "bash" } }) });
  release();
  await setImmediate();
  assert.equal(workingOf(store.state, MAIN), undefined, "a closed follow must not leave a live badge");
});

// #470: opening idle cannot settle a delivery whose POST is still unresolved.
for (const status of [200, 503]) {
  test(`opening idle preserves an unresolved send and its later ${status === 200 ? "acknowledgement" : "delivery error"}`, async () => {
    let acknowledge!: (answer: Answer) => void;
    const { store, actions, timers } = harness((call) => call.path === "/api/say" ? new Promise<Answer>((resolve) => { acknowledge = resolve; }) : undefined);
    const release = actions.watch(MAIN);
    await setImmediate();
    FakeEventSource.streams.open[0]!.onerror?.();
    const view = ticket("T1");
    store.state.tickets = [{ ticketId: "T1", status: "working", updatedAt: 1 }];
    actions.toggleTarget(view);
    const sent = actions.send(view, "follow up");
    const sending = store.state.conversations.get("main")?.working;
    try {
      timers.shift()!();
      await setImmediate();
      const idle = () => FakeEventSource.streams.open[0]!.onmessage?.({ data: JSON.stringify({ type: "activity", activity: null }) });
      idle();
      assert.equal(workingOf(store.state, MAIN)?.kind, "sending", "opening idle must not erase an unresolved delivery");
      assert.equal(store.state.conversations.get("main")?.working, sending);
      assert.deepEqual(store.state.conversations.get(viewKey(view))?.sentTo, MAIN);
      acknowledge({ status, body: { message: "offline" } });
      assert.equal(await sent, status === 200);
      assert.equal(workingOf(store.state, MAIN)?.kind, status === 200 ? "waiting" : "error");
      if (status === 503) assert.equal(workingOf(store.state, MAIN)?.name, "offline");
      idle();
      assert.equal(workingOf(store.state, MAIN)?.kind, status === 200 ? undefined : "error");
      assert.deepEqual(store.state.conversations.get(viewKey(view))?.sentTo, status === 200 ? undefined : MAIN);
    } finally {
      acknowledge({ status: 200, body: {} });
      await sent;
      release();
    }
  });
}

test("non-opening idle still clears a fast terminal run while delivery is unresolved", async () => {
  let acknowledge!: (answer: Answer) => void;
  const { store, actions } = harness((call) => call.path === "/api/say" ? new Promise<Answer>((resolve) => { acknowledge = resolve; }) : undefined);
  const release = actions.watch(MAIN);
  await setImmediate();
  const idle = () => FakeEventSource.streams.open[0]!.onmessage?.({ data: JSON.stringify({ type: "activity", activity: null }) });
  idle();
  const sent = actions.send(MAIN, "fast failure");
  try {
    idle();
    assert.equal(workingOf(store.state, MAIN), undefined, "non-opening idle retains the fast-terminal-run policy");
    acknowledge({ status: 200, body: {} });
    await sent;
    assert.equal(workingOf(store.state, MAIN), undefined, "late acceptance must not revive terminal feedback");
  } finally {
    acknowledge({ status: 200, body: {} });
    await sent;
    release();
  }
});

test("reconnect idle clears a send acknowledged while history was reopening, and expires its origin feedback", async () => {
  let holdHistory = false;
  let history!: (answer: Answer) => void;
  let acknowledge!: (answer: Answer) => void;
  const { store, actions, timers } = harness((call) => {
    if (call.path === "/api/say") return new Promise<Answer>((resolve) => { acknowledge = resolve; });
    if (holdHistory && call.path.startsWith("/api/history")) return new Promise<Answer>((resolve) => { history = resolve; });
    return undefined;
  });
  const release = actions.watch(MAIN);
  await setImmediate();
  FakeEventSource.streams.open[0]!.onerror?.();
  const view = ticket("T1");
  store.state.tickets = [{ ticketId: "T1", status: "working", updatedAt: 1 }];
  actions.toggleTarget(view);
  const sent = actions.send(view, "follow up");
  holdHistory = true;
  timers.shift()!();
  acknowledge({ status: 200, body: {} });
  await sent;
  history({ status: 200, body: { items: [] } });
  await setImmediate();
  FakeEventSource.streams.open[0]!.onmessage?.({ data: JSON.stringify({ type: "activity", activity: null }) });
  assert.equal(workingOf(store.state, MAIN), undefined);
  assert.equal(store.state.conversations.get(viewKey(view))?.sentTo, undefined);
  release();
});

test("sending during a live tool preserves its status and stop eligibility until the run ends", async () => {
  const { store, actions } = harness();
  const release = actions.watch(MAIN);
  await setImmediate();
  FakeEventSource.streams.open[0]!.onmessage?.({ data: JSON.stringify({ type: "activity", activity: { kind: "tool", id: "tool-1", name: "bash" } }) });
  const sent = actions.send(MAIN, "follow-up");
  assert.equal(workingOf(store.state, MAIN)?.kind, "tool");
  await sent;
  assert.equal(store.state.conversations.get("main")?.working?.id, "tool-1");
  release();
});

test("a late failed POST cannot overwrite a newer run or a concurrent send", async () => {
  let fail!: (answer: Answer) => void;
  const { store, actions } = harness((call) => call.path === "/api/say" ? new Promise<Answer>((resolve) => { fail = resolve; }) : undefined);
  const release = actions.watch(MAIN);
  await setImmediate();
  const sent = actions.send(MAIN, "first");
  FakeEventSource.streams.open[0]!.onmessage?.({ data: JSON.stringify({ type: "activity", activity: { kind: "model", id: "run-1" } }) });
  fail({ status: 503, body: { message: "lost reply" } });
  assert.equal(await sent, false);
  assert.equal(workingOf(store.state, MAIN)?.kind, "model");
  assert.equal(store.state.errors.get("main"), "lost reply");
  release();
});

test("Ticket to Main sends retain their destination for feedback in the originating view", async () => {
  const { store, actions } = harness();
  const view = ticket("T1");
  store.state.tickets = [{ ticketId: "T1", status: "working", updatedAt: 1 }];
  actions.toggleTarget(view);
  await actions.send(view, "ask Main");
  assert.equal(workingOf(store.state, MAIN)?.kind, "waiting");
  assert.deepEqual(store.state.conversations.get(viewKey(view))?.sentTo, MAIN);
  actions.toggleTarget(view);
  assert.deepEqual(store.state.conversations.get(viewKey(view))?.sentTo, MAIN, "flipping the chip does not move existing feedback");
});

test("composer answers one selected question, preserves retry identity, and cancel permits a normal message", async () => {
  let fail = true;
  let nextId = 0;
  const item = { ticketId: "T1", status: "blocked", updatedAt: 1, questions: [{ id: "q1", text: "Pick?", askedAt: 1 }, { id: "q2", text: "Why?", askedAt: 1 }] };
  const { store, actions, calls } = harness((call) => {
    if (call.path === "/api/answer") return { status: fail ? 503 : 200, body: fail ? { error: "offline" } : {} };
    return listed([item], call);
  }, () => `a-${++nextId}`);
  store.state.tickets = [item];
  const view = ticket("T1");
  assert.equal(answeringQuestion(store.state, view)?.id, "q2", "the latest open question is the default");
  assert.equal(answeringQuestion(store.state, { kind: "report", ticketId: "T1", seq: 99 }), undefined, "an ordinary Report is not redirected to an unrelated question");
  actions.chooseAnswer("T1", "q1", { key: "", label: "선택 안함" });
  actions.setDraft(view, "other");
  assert.equal(await actions.sendAnswer(view, "other"), false);
  fail = false;
  assert.equal(await actions.sendAnswer(view, "other"), true);
  const requests = calls.filter((call) => call.path === "/api/answer");
  assert.deepEqual(requests[0]?.body, { ticketId: "T1", answers: [{ questionId: "q1", text: "선택: 선택 안함 / 추가 의견: other" }], clientMessageId: "a-1" });
  assert.deepEqual(requests[0]?.body, requests[1]?.body);
  assert.equal(actions.draftOf(view), "");
  actions.selectAnswer("T1", "q2");
  await actions.sendAnswer(view, "plain answer");
  const plain = calls.filter((call) => call.path === "/api/answer").at(-1)?.body as { answers: unknown } | undefined;
  assert.deepEqual(plain?.answers, [{ questionId: "q2", text: "plain answer" }]);
  actions.selectAnswer("T1", null);
  assert.equal(answeringQuestion(store.state, view), undefined);
  await actions.send(view, "normal message");
  assert.equal(calls.at(-1)?.path, "/api/deliver");
});

test("a choice staged on an Interview that was republished is confirmed again before it is sent", async () => {
  // The same question id, rebound to a newer Report that offers another label for key `a` (#509).
  const item = { ticketId: "T1", status: "blocked", updatedAt: 1, questions: [{ id: "q1", text: "어느 주기로 할까요?", reportSeq: 9, askedAt: 1 }] };
  const { store, actions, calls } = harness((call) => listed([item], call));
  store.state.tickets = [item];
  const view = ticket("T1");
  actions.chooseAnswer("T1", "q1", { key: "a", label: "Keep the weekly schedule." }, 7);
  actions.setDraft(view, "");
  assert.equal(await actions.sendAnswer(view, ""), false, "the older label is not sent");
  assert.equal(calls.filter((call) => call.path === "/api/answer").length, 0, "nothing was answered");
  assert.equal(store.state.answerChoices.has(answerChoiceKey("T1", "q1")), false, "the stale choice is dropped, not kept for a later send");

  actions.chooseAnswer("T1", "q1", { key: "a", label: "Switch to a monthly schedule." }, 9);
  assert.equal(await actions.sendAnswer(view, ""), true);
  const answered = calls.filter((call) => call.path === "/api/answer");
  assert.deepEqual(answered.at(-1)?.body, { ticketId: "T1", answers: [{ questionId: "q1", text: "선택: Switch to a monthly schedule." }], clientMessageId: "m-1" });

  // A person who types an answer instead of picking is not held back by the stage the newer Interview replaced.
  actions.chooseAnswer("T1", "q1", { key: "a", label: "Keep the weekly schedule." }, 7);
  assert.equal(await actions.sendAnswer(view, "weekly please"), true);
  assert.deepEqual(calls.filter((call) => call.path === "/api/answer").at(-1)?.body, { ticketId: "T1", answers: [{ questionId: "q1", text: "weekly please" }], clientMessageId: "m-1" });
});

// ---- E: the Report is handled at once, the write follows ------------------------------------------------

const readyTicket = { ticketId: "T1", status: "working", updatedAt: 1, latestReport: { state: "ready" as const, text: "done", receivedAt: 100, seq: 2 } };
const handledMark = { seq: 2, receivedAt: 100, state: "ready", text: "done", at: 5, how: "read" as const };

/** A console holding `readyTicket`'s result Report open, with the Inbox write held until the test lets it go. */
function reportOpen(write: (call: Call) => Answer | Promise<Answer>) {
  const { store, actions, calls } = harness((call) => (call.path.startsWith("/api/inbox/") ? write(call) : listed([readyTicket], call)));
  store.state.tickets = [readyTicket];
  store.state.inbox = { marks: {}, asOf: 0 };
  const view = { kind: "report", ticketId: "T1", seq: 2 } as const;
  actions.open(view);
  return { store, actions, calls, view };
}

test("E closes the Report and marks it handled before the write answers", async () => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => void (release = resolve));
  const { store, actions, view } = reportOpen(async () => {
    await held;
    return { status: 200, body: { mark: { seen: { seq: 2, receivedAt: 100 }, handled: handledMark, aside: [] }, asOf: 5 } };
  });
  actions.confirmReport(view);
  assert.notEqual(store.state.view.kind, "report", "the document closes on the key press, not on the answer");
  assert.equal(store.state.tabs.some((tab) => tab.kind === "report"), false, "its tab is gone");
  assert.equal(store.state.inbox.marks.T1?.handled?.seq, 2, "the mark is applied at once");
  assert.equal(store.state.status, "확인함 · Main에 보내지 않았습니다", "the status line says what happened");
  release();
  await settle();
  assert.equal(store.state.inbox.marks.T1?.handled?.seq, 2, "the answer keeps the same mark");
});

test("a write that fails puts the mark back and says why", async () => {
  const { store, actions, view } = reportOpen(async () => ({ status: 503, body: { message: "offline" } }));
  actions.confirmReport(view);
  assert.equal(store.state.inbox.marks.T1?.handled?.seq, 2, "applied while the write is out");
  await settle();
  assert.equal(store.state.inbox.marks.T1?.handled ?? null, null, "the failed write leaves the Report in the Inbox");
  assert.equal(store.state.errors.get("ticket:T1"), "offline", "and the status line says why");
});

test("the write's answer replaces one mark, and an older host's whole answer still applies", async () => {
  const other = { seen: null, handled: { ...handledMark, seq: 1, text: "older" }, aside: [] };
  const held = reportOpen(async () => ({ status: 200, body: { mark: { seen: { seq: 2, receivedAt: 100 }, handled: handledMark, aside: [] }, asOf: 9 } }));
  const before = { ...other };
  held.store.state.inbox = { marks: { T2: before }, asOf: 0 };
  held.actions.confirmReport(held.view);
  await settle();
  assert.equal(held.store.state.inbox.marks.T1?.handled?.seq, 2, "the written Ticket's mark came back");
  assert.equal(held.store.state.inbox.marks.T2, before, "every other Ticket's mark is the same object, untouched");
  assert.equal(held.store.state.inbox.stamp?.T1, 9, "the answer's clock is kept against the Ticket it answered");
  assert.equal(held.calls.filter((call) => call.path.startsWith("/api/inbox/")).at(0)?.path, "/api/inbox/T1/handle?mark=1", "the page asks for the one mark");

  const old = reportOpen(async () => ({ status: 200, body: { marks: { T1: { seen: null, handled: handledMark, aside: [] } }, asOf: 7 } }));
  old.actions.confirmReport(old.view);
  await settle();
  assert.equal(old.store.state.inbox.marks.T1?.handled?.seq, 2, "an older host's whole answer is read as before");
  assert.equal(old.store.state.inbox.asOf, 7);
});

test("two Tickets' answers that arrive in reverse order both land", async () => {
  const pending = new Map<string, (answer: Answer) => void>();
  const { store, actions } = harness(async (call) => {
    if (!call.path.startsWith("/api/inbox/")) return undefined;
    return await new Promise<Answer>((resolve) => void pending.set(decodeURIComponent(call.path.split("/")[3] ?? ""), resolve));
  });
  const asideMark = { seen: null, handled: null, aside: ["q1"] };
  actions.setAside("T1", "q1", true);
  actions.setAside("T2", "q1", true);
  await settle();
  assert.deepEqual([...pending.keys()].sort(), ["T1", "T2"], "both writes are out");

  // The later write answers first, the way two writes on one core can: both are separate Tickets' marks (#493).
  pending.get("T2")?.({ status: 200, body: { mark: asideMark, asOf: 10 } });
  await settle();
  assert.deepEqual(store.state.inbox.marks.T2?.aside, ["q1"], "the later answer lands");
  pending.get("T1")?.({ status: 200, body: { mark: asideMark, asOf: 9 } });
  await settle();
  assert.deepEqual(store.state.inbox.marks.T1?.aside, ["q1"], "the earlier answer still lands after the later one");
});

test("a failed 확인함 leaves a newer answer about the same Ticket standing", async () => {
  let release: (answer: Answer) => void = () => undefined;
  const held = new Promise<Answer>((resolve) => void (release = resolve));
  const { store, actions, view } = reportOpen(async (call) => (call.path.includes("/unread")
    ? { status: 200, body: { mark: { seen: null, handled: null, aside: [] }, asOf: 20 } }
    : await held));
  // The Ticket already held a question set aside; the person's 확인함 is the newest mark until another answer says so.
  store.state.inbox = { marks: { T1: { seen: { seq: 2, receivedAt: 100 }, handled: null, aside: ["q7"] } }, asOf: 0 };
  actions.confirmReport(view);
  assert.equal(store.state.inbox.marks.T1?.handled?.seq, 2, "applied while the write is out");

  actions.unreadReport("T1");
  await settle();
  assert.deepEqual(store.state.inbox.marks.T1?.aside, [], "a newer answer about this Ticket replaced the mark");
  release({ status: 503, body: { message: "offline" } });
  await settle();
  assert.equal(store.state.inbox.marks.T1?.handled ?? null, null, "the newer answer is still what the page shows");
  assert.deepEqual(store.state.inbox.marks.T1?.aside, [], "the failed write does not put the older mark back over it");
});

test("a cold Report send is refused without clearing its draft or claiming success", async () => {
  const { actions, store, calls } = harness();
  const view = { kind: "report", ticketId: "T1", seq: 1 } as const;
  actions.setDraft(view, "Keep this follow-up");
  assert.equal(await actions.send(view, "Keep this follow-up"), false);
  assert.equal(calls.length, 0, "neither say nor handle is posted without a Report reference");
  assert.equal(actions.draftOf(view), "Keep this follow-up");
  assert.equal(store.state.followUps, 0);
  assert.equal(store.state.sending.size, 0);
  assert.equal(store.state.errors.get(viewKey(view)), "Report를 불러온 뒤 보내 주세요");
});

test("sidebar layout persists mode, order and bounded ratio across reopening", () => {
  const { actions, stored } = harness();
  const reopen = () => initialState(savedChoices({ getItem: (key) => stored.get(key) ?? null })).leftLayout;
  actions.setLeftLayout({ mode: "split", top: "tickets", ratio: 0.65 });
  assert.deepEqual(reopen(), { mode: "split", top: "tickets", ratio: 0.65 });
  actions.setLeftLayout({ ...reopen(), mode: "tabs", ratio: 9 });
  assert.deepEqual(reopen(), { mode: "tabs", top: "tickets", ratio: 0.8 });
  stored.set("pivot.left.layout", '{"mode":"other","top":"other","ratio":"bad"}');
  assert.deepEqual(reopen(), { mode: "tabs", top: "inbox", ratio: 0.5 });
  stored.set("pivot.left.layout", "{broken");
  assert.deepEqual(reopen(), { mode: "tabs", top: "inbox", ratio: 0.5 });
  actions.setLeftLayout({ mode: "split", top: "inbox", ratio: Number.NaN });
  assert.equal(reopen().ratio, 0.5);
  actions.setLeftLayout({ mode: "split", top: "inbox", ratio: -1 });
  assert.equal(reopen().ratio, 0.2);
});

// Lets the fake fetch's promises and the actions' awaits behind them run out before the next assertion.
const settle = () => setImmediate();

// ---- the URL ------------------------------------------------------------------------------------------------------

test("a view written into the URL reads back as the same view, for every kind", () => {
  for (const view of [MAIN, { kind: "all" } as View, { kind: "jobs" } as View, ticket("T-42"), ticket("a/b?c#d %e")]) {
    assert.deepEqual(parseRoute(formatRoute(view)), view, formatRoute(view));
  }
  assert.equal(formatRoute(ticket("a/b?c#d %e")), "#/ticket/a%2Fb%3Fc%23d%20%25e", "an id that needs encoding stays one segment");
});

test("an empty or malformed fragment names no view, so the page opens its default", () => {
  for (const hash of ["", "#", "#/", "#/nope", "#/ticket/", "#/ticket/a/b", "#/ticket/%E0%A4%A", "#main"]) assert.equal(parseRoute(hash), undefined, hash);
});

// A follower over a URL the test moves by hand; each lookup's answer is held until the test gives it.
function followerOf(url: { hash: string }) {
  let shown: View | undefined = MAIN;
  const written: string[] = [];
  const answers: ((view: View) => void)[] = [];
  const follow = hashFollower({
    hash: () => url.hash,
    resolve: () => new Promise<View>((resolve) => { answers.push(resolve); }),
    shown: () => shown,
    open: (view) => { shown = view; },
    write: () => { written.push(url.hash); },
  });
  return { follow, answers, written, shown: () => shown, show: (view: View) => { shown = view; } };
}

test("a Ticket lookup that ends after the person moved on does not overwrite the newer path", async () => {
  const url = { hash: "#/ticket/T9" };
  const page = followerOf(url);
  const pending = page.follow();
  url.hash = "#/all"; // the person opens All while the host is still asked about T9
  page.show({ kind: "all" });
  page.answers[0]?.(MAIN); // the host says T9 is unknown
  await pending;
  assert.deepEqual(page.shown(), { kind: "all" });
  assert.deepEqual(page.written, [], "the late answer writes no route either");
});

test("going to All and back to the same Ticket: only the newest lookup answers, whichever ends first", async () => {
  const url = { hash: "#/ticket/T9" };
  const page = followerOf(url);
  const first = page.follow();
  url.hash = "#/all";
  page.show({ kind: "all" });
  url.hash = "#/ticket/T9"; // Back: the same fragment as the first lookup asked about
  const second = page.follow();
  page.answers[0]?.(MAIN); // the first lookup's late 404
  await first;
  assert.deepEqual(page.shown(), { kind: "all" }, "the first lookup changed nothing");
  page.answers[1]?.(ticket("T9"));
  await second;
  assert.deepEqual(page.shown(), ticket("T9"));
  assert.deepEqual(page.written, ["#/ticket/T9"]);
});

test("a Ticket lookup that ends while its fragment is still the URL opens that view", async () => {
  const url = { hash: "#/ticket/T9" };
  const page = followerOf(url);
  const pending = page.follow();
  page.answers[0]?.(ticket("T9"));
  await pending;
  assert.deepEqual(page.shown(), ticket("T9"));
  assert.deepEqual(page.written, ["#/ticket/T9"]);
});

test("the document title names the open view first, then the instance, and cuts a long title at whole characters", () => {
  assert.equal(pageTitle("Main", "dev"), "Main \u00b7 dev");
  assert.equal(pageTitle("Fix the build", undefined), "Fix the build \u00b7 Pivot", "before the instance is known");
  const long = pageTitle(`${"가".repeat(59)}😀😀`, "dev");
  assert.equal(long, `${"가".repeat(59)}\u2026 \u00b7 dev`, "60 characters at most, the last one the ellipsis");
  assert.equal(pageTitle("가".repeat(60), "dev"), `${"가".repeat(60)} \u00b7 dev`, "60 characters fit whole");
});

// ---- the store ----------------------------------------------------------------------------------------------------

test("a listener hears its topic until it unsubscribes", () => {
  const store = createStore(initialState());
  const heard: unknown[] = [];
  const off = store.on("view", (detail?: string) => heard.push(detail));
  store.emit("view", "1");
  store.emit("tickets", "2");
  off();
  store.emit("view", "3");
  assert.deepEqual(heard, ["1"]);
});

// ---- the actions --------------------------------------------------------------------------------------------------

test("opening a view changes the one state both shells read, and opening it again changes nothing", () => {
  const { store, actions, topics } = harness();
  actions.open(ticket("T1"));
  actions.open(ticket("T1"));
  assert.deepEqual(store.state.view, ticket("T1"));
  assert.deepEqual(topics, ["view"]);
});

test("a Ticket's composer sends to its Executor by default, to Main once switched, and Main's to Main", async () => {
  const { actions, calls, store } = harness();
  assert.equal(await actions.send(ticket("T1"), "  fix it  "), true);
  actions.toggleTarget(ticket("T1"));
  assert.equal(await actions.send(ticket("T1"), "what is T1 doing?"), true);
  assert.equal(await actions.send(MAIN, "hello"), true);
  assert.deepEqual(
    calls.map((call) => [call.path, call.body]),
    [
      ["/api/deliver", { ticketId: "T1", text: "fix it", clientMessageId: "m-1" }],
      ["/api/say", { text: "what is T1 doing?", clientMessageId: "m-1", ticketId: "T1" }],
      ["/api/say", { text: "hello", clientMessageId: "m-1" }],
    ],
  );
  assert.equal(store.state.sending.size, 0);
});

test("a Stopped Ticket's composer sends to Main about it, whatever was picked, and its pick cannot be switched", async () => {
  const { actions, calls, store } = harness();
  const listed = store.state as unknown as { tickets: unknown[] };
  listed.tickets = [{ ticketId: "T1", status: "stopped" }];
  actions.toggleTarget(ticket("T1"));
  assert.equal(store.state.targets.size, 0, "no switch to make");
  assert.equal(await actions.send(ticket("T1"), "why did it stop?"), true);
  assert.deepEqual(calls.map((call) => [call.path, call.body]), [["/api/say", { text: "why did it stop?", clientMessageId: "m-1", ticketId: "T1" }]]);
  assert.equal(store.state.status, "Main에게 보냈습니다");
});

test("a sent message clears its draft; a refused one keeps the draft and says why; blank text is not sent", async () => {
  const { actions, calls, store } = harness((call) => (call.path === "/api/say" ? { status: 503, body: { message: "Pivot is not open" } } : undefined));
  actions.setDraft(ticket("T1"), "for the Executor");
  actions.setDraft(MAIN, "for Main");
  assert.equal(await actions.send(ticket("T1"), "for the Executor"), true);
  assert.equal(actions.draftOf(ticket("T1")), "");
  assert.equal(await actions.send(MAIN, "for Main"), false);
  assert.equal(actions.draftOf(MAIN), "for Main");
  assert.equal(store.state.errors.get("main"), "Pivot is not open");
  assert.equal(await actions.send(MAIN, "   "), false);
  assert.equal(calls.length, 2, "the blank one never left");
});

test("retrying a failed Ticket send keeps its id until it succeeds", async () => {
  let id = 0;
  let failing = true;
  const randomId = () => `m-${++id}`;
  const route = () => failing ? { status: 503, body: { message: "Connection lost" } } : undefined;
  const first = harness(route, randomId);
  const view = ticket("T1");
  first.actions.setDraft(view, "keep going");
  assert.equal(await first.actions.send(view, "keep going"), false);
  const { actions, calls } = harness(route, randomId, first.stored);
  assert.equal(await actions.send(view, "keep going"), false);
  assert.equal(actions.draftOf(view), "keep going");
  failing = false;
  assert.equal(await actions.send(view, "keep going"), true);
  assert.equal(actions.draftOf(view), "");
  assert.equal(await actions.send(view, "keep going"), true);
  assert.deepEqual([...first.calls, ...calls].map((call) => [call.path, call.body]), ["m-1", "m-1", "m-1", "m-2"].map((clientMessageId) =>
    ["/api/deliver", { ticketId: "T1", text: "keep going", clientMessageId }],
  ));
});

test("a sent message leaves the draft and tells every composer of its view; text typed while it was sending stays", async () => {
  let gate = Promise.resolve();
  const { actions, store } = harness(async (call) => {
    if (call.path === "/api/deliver") await gate;
    return undefined;
  });
  const sent: string[] = [];
  store.on("sent", (key = "") => sent.push(`${key}:${actions.draftOf(ticket("T1"))}`));
  let release = () => {};
  gate = new Promise((resolve) => (release = resolve));
  actions.setDraft(ticket("T1"), "run the tests");
  const first = actions.send(ticket("T1"), "run the tests");
  await settle();
  release();
  assert.equal(await first, true);
  assert.deepEqual(sent, ["ticket:T1:"], "the draft is already empty when the composers hear of it");

  gate = new Promise((resolve) => (release = resolve));
  actions.setDraft(ticket("T1"), "and then");
  const second = actions.send(ticket("T1"), "and then");
  await settle();
  actions.setDraft(ticket("T1"), "and then the lint");
  release();
  assert.equal(await second, true);
  assert.equal(actions.draftOf(ticket("T1")), "and then the lint", "what was typed while it was sending is kept");
  assert.deepEqual(sent, ["ticket:T1:", "ticket:T1:and then the lint"]);
});

test("a followed conversation merges its history, then streams after its newest entry; Main's entries refresh the Tickets", async () => {
  const { actions, calls, store, streams } = harness((call) =>
    call.path.startsWith("/api/history") ? { status: 200, body: { items: [{ id: "1", at: 1, kind: "user", text: "hi" }], next: undefined } } : listed([{ ticketId: "T1" }], call),
  );
  const release = actions.watch(MAIN);
  await settle();
  assert.equal(streams.open.length, 1);
  assert.equal(streams.open[0]!.url.searchParams.get("after"), "1", "the stream starts after what the history page gave");
  assert.equal(streams.open[0]!.url.searchParams.get("blocks"), "1", "the page asks for block events");
  streams.open[0]!.push([{ id: "2", at: 2, kind: "assistant", text: "hello" }]);
  await settle();
  assert.deepEqual([...store.state.conversations.get("main")!.entries.keys()], ["1", "2"]);
  assert.deepEqual(store.state.tickets, [{ ticketId: "T1" }]);
  assert.ok(calls.some((call) => call.path.startsWith("/api/tickets?")));
  release();
});

test("a followed conversation shows the answer being written, then drops it when the entry arrives", async () => {
  const { actions, store, streams } = harness();
  const release = actions.watch(MAIN);
  await settle();
  const partial: StreamingAnswer = { gen: "task-1:0:1", since: 1_000, blocks: [{ index: 0, kind: "text", text: "half", closed: false }] };
  streams.open[0]!.pushPartial(partial);
  await settle();
  assert.deepEqual(store.state.conversations.get("main")?.partial, partial);
  streams.open[0]!.push([{ id: "2", at: 2, kind: "assistant", text: "half an answer" }]);
  await settle();
  assert.equal(store.state.conversations.get("main")?.partial, undefined, "the committed entry replaces the row even if the clear frame is lost");
  streams.open[0]!.pushPartial(partial);
  await settle();
  assert.deepEqual(store.state.conversations.get("main")?.partial, partial, "a new generation after a tool round shows its own row");
  streams.open[0]!.pushPartial(null);
  await settle();
  assert.equal(store.state.conversations.get("main")?.partial, undefined, "a frame with no partial clears it");
  streams.open[0]!.pushPartial(partial);
  await settle();
  streams.open[0]!.onerror?.();
  await settle();
  assert.equal(store.state.conversations.get("main")?.partial, undefined, "a lost stream drops the row instead of freezing it");
  release();
});

test("a block stream builds the provisional row block by block, and its end drops it", async () => {
  const { actions, store, streams } = harness();
  const release = actions.watch(MAIN);
  await settle();
  const source = streams.open[0]!;
  const gen = "task-1:0:1";
  const open = (id: string, index: number, kind: "text" | "thinking") => source.pushBlock({ type: "block.open", conversation: "main", gen, id, index, kind, at: 1_000 });
  open(`${gen}#0.0`, 0, "text");
  source.pushBlock({ type: "block.delta", conversation: "main", gen, id: `${gen}#0.0`, text: "half" });
  await settle();
  assert.deepEqual(store.state.conversations.get("main")?.partial, {
    gen,
    since: 1_000,
    blocks: [{ id: `${gen}#0.0`, index: 0, kind: "text", text: "half", closed: false }],
  });
  source.pushBlock({ type: "block.delta", conversation: "main", gen, id: `${gen}#0.0`, text: " an answer" });
  source.pushBlock({ type: "block.close", conversation: "main", gen, id: `${gen}#0.0` });
  open(`${gen}#0.1`, 0, "text");
  source.pushBlock({ type: "block.delta", conversation: "main", gen, id: `${gen}#0.1`, text: "rest" });
  await settle();
  assert.deepEqual(store.state.conversations.get("main")?.partial?.blocks, [
    { id: `${gen}#0.0`, index: 0, kind: "text", text: "half an answer", closed: true },
    { id: `${gen}#0.1`, index: 0, kind: "text", text: "rest", closed: false },
  ]);
  source.pushBlock({ type: "generation.end", conversation: "main", gen, entryIds: ["2.0"] });
  await settle();
  assert.equal(store.state.conversations.get("main")?.partial, undefined, "the generation's end drops the row");
  release();
});

test("loading older assistant history keeps the answer that is still being written", async () => {
  const { actions, store, streams } = harness((call) => {
    if (!call.path.startsWith("/api/history")) return undefined;
    return call.path.includes("before=")
      ? { status: 200, body: { items: [{ id: "1", at: 1_000, kind: "assistant", text: "an older answer" }], next: undefined } }
      : { status: 200, body: { items: [{ id: "2", at: 2_000, kind: "assistant", text: "the previous answer" }], next: "1" } };
  });
  const release = actions.watch(MAIN);
  await settle();
  const partial: StreamingAnswer = { gen: "task-1:0:1", since: 3_000, blocks: [{ index: 0, kind: "text", text: "half", closed: false }] };
  streams.open[0]!.pushPartial(partial);
  await settle();
  await actions.loadOlder(MAIN);
  await settle();
  assert.deepEqual(store.state.conversations.get("main")?.partial, partial, "a person reading earlier messages does not lose the answer being written");
  assert.equal(store.state.conversations.get("main")?.entries.has("1"), true, "the older page did merge");
  release();
});

test("a partial answer draws only prose, and All tags each Ticket's answer with its Ticket", async () => {
  const { actions, store } = harness((call) => listed([{ ticketId: "T1", displayId: "T-11", status: "working" }], call));
  await actions.refreshTickets();
  const partial: StreamingAnswer = {
    gen: "task-1:0:1",
    since: 1_000,
    blocks: [
      { index: 0, kind: "text", text: "half", closed: true },
      { index: 1, kind: "thinking", text: "not drawn", closed: true },
      { index: 2, kind: "text", text: "rest", closed: false },
    ],
  };
  store.state.conversations.set("ticket:T1", { entries: new Map(), oldest: undefined, exhausted: false, loaded: true, error: undefined, partial });
  assert.deepEqual(partialsOfView(store.state, ALL), [{ partial, tag: "T-11" }]);
  assert.deepEqual(partialsOfView(store.state, MAIN), [], "Main's answer is not part of All");
});

test("a watch released while its history is being announced opens no stream behind it", async () => {
  const { actions, store, streams } = harness((call) =>
    call.path.startsWith("/api/history") ? { status: 200, body: { items: [{ id: "1", at: 1, kind: "user", text: "hi" }], next: undefined } } : undefined,
  );
  let release: (() => void) | undefined;
  // The part that was watching goes away as the first history page is announced to it.
  store.on("conversation", () => release?.());
  release = actions.watch(MAIN);
  await settle();
  await settle();
  assert.equal(streams.opened, 0, "no EventSource was created for a follow nobody holds");
  assert.equal(streams.open.length, 0);
});

test("with no Ticket open, All follows nothing of its own, and the follow of Main still hears a new Ticket", async () => {
  let tickets: unknown[] = [];
  const { actions, store, streams } = harness((call) => listed(tickets as { ticketId: string; status?: string }[], call));
  actions.open(ALL);
  const releaseAll = actions.watch(ALL);
  await settle();
  assert.equal(streams.open.length, 0, "All shows only open Tickets, and there are none");
  const release = actions.followTicketChanges();
  await settle();
  assert.deepEqual(
    streams.open.map((stream) => stream.url.searchParams.get("conversation")),
    ["main"],
  );
  tickets = [{ ticketId: "T9", status: "working" }];
  streams.open[0]!.push([{ id: "m1", at: 1, kind: "assistant", text: "started T9" }]);
  await settle();
  assert.deepEqual(store.state.tickets, tickets);
  release();
  releaseAll();
});

test("a view's key names that view again, and nothing else names one", () => {
  for (const view of [MAIN, ALL, ticket("T1"), ticket("a:b")]) assert.deepEqual(viewOfKey(viewKey(view)), view);
  for (const key of [undefined, "", "ticket:", "ticket", "Main", "tickets:T1"]) assert.equal(viewOfKey(key), undefined, String(key));
});

test("a follow that cannot read its history says so, and tries again after the retry delay", async () => {
  let fail = true;
  const { actions, store, timers, streams } = harness((call) => (call.path.startsWith("/api/history") && fail ? { status: 503, body: { message: "Pivot is not open" } } : undefined));
  const release = actions.watch(ticket("T1"));
  await settle();
  assert.equal(store.state.connected, false);
  assert.equal(store.state.conversations.get("ticket:T1")?.error, "Pivot is not open");
  assert.equal(streams.opened, 0);
  fail = false;
  assert.equal(timers.length, 1);
  timers.shift()!();
  await settle();
  assert.equal(streams.open.length, 1);
  assert.equal(store.state.conversations.get("ticket:T1")?.error, undefined);
  release();
});

test("failed attempts count up until a follow opens, and Retry reopens every follow at once, without its delay", async () => {
  let fail = true;
  const { actions, store, timers, streams } = harness((call) => (call.path.startsWith("/api/history") && fail ? { status: 503, body: { message: "Pivot is not open" } } : undefined));
  const release = actions.watch(ticket("T1"));
  await settle();
  assert.deepEqual([store.state.connected, store.state.connFailures, store.state.connDetail], [false, 1, "Pivot is not open"]);
  actions.reconnect();
  await settle();
  assert.equal(store.state.connFailures, 2, "Retry tried at once and failed again");
  fail = false;
  actions.reconnect();
  await settle();
  assert.equal(streams.open.length, 1);
  streams.open[0]!.onopen?.();
  assert.deepEqual([store.state.connected, store.state.connFailures, store.state.connDetail], [true, 0, undefined]);
  assert.equal(typeof store.state.lastEventAt, "number", "an open is an event heard from Pivot");
  // The retries the failed attempts had scheduled find their follows closed and open nothing more.
  for (const fire of timers.splice(0)) fire();
  await settle();
  assert.equal(streams.opened, 1);
  release();
});

test("the status line says each change of the connection's state once, and each answer the stream brings, never a history page", async () => {
  let fail = true;
  const { actions, store, streams } = harness((call) =>
    call.path.startsWith("/api/history") ? (fail ? { status: 503, body: { message: "Pivot is not open" } } : { status: 200, body: { items: [{ id: "a0", at: 1, kind: "assistant", text: "an old answer" }], next: undefined } }) : undefined,
  );
  const said: string[] = [];
  store.on("status", () => said.push(store.state.status));
  const release = actions.watch(MAIN);
  await settle();
  actions.reconnect();
  await settle();
  actions.reconnect();
  await settle();
  actions.reconnect();
  await settle();
  assert.equal(store.state.connFailures, 4);
  assert.deepEqual(said.map((text) => text.split(" \u00b7 ")[0]), ["다시 연결하는 중", "Pivot에 연결할 수 없습니다"], "one word per state, not per attempt");
  fail = false;
  actions.reconnect();
  await settle();
  streams.open[0]!.onopen?.();
  assert.equal(said.at(-1), "연결됨");
  streams.open[0]!.push([
    { id: "u1", at: 2, kind: "user", text: "how is it going?" },
    { id: "a1", at: 3, kind: "assistant", text: "" },
    { id: "a2", at: 4, kind: "assistant", text: "It is going well.\nMore below." },
  ]);
  assert.deepEqual(said.slice(3), [], "an answer is not a popup: the person's own line and an empty step are never said, and the history's answer never was");
  assert.equal(store.state.mainNews?.text, "Main 답변: It is going well.", "Main's answer is said in the live region alone");
  assert.equal(store.state.mainUnread, 0, "Main is in sight, so nothing waits to be read");
  // Two answers in one event are said in one line, so the second does not overwrite the first before it is read.
  streams.open[0]!.push([
    { id: "a3", at: 5, kind: "assistant", text: "First answer." },
    { id: "a4", at: 6, kind: "assistant", text: "Second answer." },
  ]);
  assert.equal(store.state.mainNews?.text, "Main 답변 2개: First answer. \u00b7 Second answer.");
  assert.deepEqual(said.slice(3), [], "still no status line for an answer");
  release();
});

test("an answer from Main while Main is out of sight counts on Main's entries, and opening or looking at Main clears it", async () => {
  const { actions, store, streams } = harness((call) =>
    call.path.startsWith("/api/history") ? { status: 200, body: { items: [{ id: "a0", at: 1, kind: "assistant", text: "an old answer" }], next: undefined } } : undefined,
  );
  // The shell reports a folded Main column (the desktop) or a shut drawer (the phone).
  actions.setMainShown(false);
  const release = actions.watch(MAIN);
  await settle();
  streams.open[0]!.push([{ id: "a1", at: 2, kind: "assistant", text: "An answer nobody has seen." }]);
  assert.deepEqual([store.state.mainUnread, store.state.status], [1, ""], "counted, and no toast over the page");
  assert.equal(store.state.mainNews?.text, "Main 답변: An answer nobody has seen.", "a screen reader still hears it");
  streams.open[0]!.push([{ id: "a2", at: 3, kind: "assistant", text: "And another." }]);
  assert.equal(store.state.mainUnread, 2, "each answer counts once");
  // A shell that reports Main in sight is a person looking at it: the count is read.
  actions.setMainShown(true);
  assert.equal(store.state.mainUnread, 0);
  // Opening Main clears it too, even when the column stays folded behind Main's tab.
  actions.setMainShown(false);
  streams.open[0]!.push([{ id: "a3", at: 4, kind: "assistant", text: "One more." }]);
  assert.equal(store.state.mainUnread, 1);
  actions.openMainTab();
  assert.deepEqual([store.state.mainUnread, store.state.mainHidden], [0, true], "Main's tab takes the column's place, and its answers are read");
  release();
});

test("a failed Ticket list read keeps the list and marks it stale, and leaves the connection alone; the next read clears it", async () => {
  let fail = false;
  const { actions, store } = harness((call) =>
    call.path.startsWith("/api/tickets?") && fail ? { status: 503, body: { message: "Pivot is not open" } } : listed([{ ticketId: "T1" }], call),
  );
  await actions.refreshTickets();
  const readAt = store.state.ticketsRead.readAt;
  assert.equal(typeof readAt, "number");
  fail = true;
  await actions.refreshTickets();
  assert.deepEqual(store.state.ticketsRead, { failed: true, readAt });
  assert.deepEqual(store.state.tickets, [{ ticketId: "T1" }], "the list shown stays");
  assert.deepEqual([store.state.connected, store.state.connFailures], [true, 0], "a list read is not the connection");
  fail = false;
  await actions.refreshTickets();
  assert.equal(store.state.ticketsRead.failed, false);
});

test("a failed Health board read keeps the entries of the last read that worked", async () => {
  let fail = false;
  const entries = [{ key: "core/a", status: "ok", detail: "", updatedAt: 1 }];
  const { actions, store } = harness((call) => (call.path === "/api/health" ? (fail ? { status: 503, body: {} } : { status: 200, body: { entries } }) : undefined));
  await actions.refreshHealth();
  const readAt = store.state.health.readAt;
  fail = true;
  await actions.refreshHealth();
  assert.deepEqual(store.state.health, { entries, failed: true, readAt });
});

test("the build a module belongs to comes from the page's own script URL", () => {
  assert.equal(buildOfModuleUrl("http://host:4781/app.js?v=abc123"), "abc123");
  assert.equal(buildOfModuleUrl("http://host:4781/app.js"), undefined, "a page no host named has no id");
  assert.equal(buildOfModuleUrl("file:///repo/packages/console/src/state/actions/build.ts"), undefined, "a source module belongs to no bundle");
});

test("a page reloads itself when the host serves a new build, and not for the build it is running", async () => {
  const { actions, reloads } = harness((call) => (call.path === "/app.js" ? { status: 200, body: null, etag: '"bundle-b"' } : undefined), undefined, undefined, () => "bundle-a");
  await actions.baselineBuild();
  await actions.refreshBuild();
  assert.equal(reloads.count, 0, "a changed id waits for a second read: a build being written is not a finished one");
  await actions.refreshBuild();
  assert.equal(reloads.count, 1, "a rebuilt bundle that held reloads the page");
});

test("the baseline is the bundle the page is running, so a rebuild before the first check is still a change", async () => {
  const { actions, reloads } = harness((call) => (call.path === "/app.js" ? { status: 200, body: null, etag: '"bundle-b"' } : undefined), undefined, undefined, () => "bundle-a");
  await actions.baselineBuild();
  await actions.refreshBuild();
  assert.equal(reloads.count, 0, "the served bundle is the page's candidate, not its own code");
  await actions.refreshBuild();
  assert.equal(reloads.count, 1, "a rebuild that landed before the first check is still a change");
});

test("a page its host did not name falls back to the first served read", async () => {
  const { actions, reloads } = harness((call) => (call.path === "/app.js" ? { status: 200, body: null, etag: '"served"' } : undefined));
  await actions.baselineBuild();
  await actions.refreshBuild();
  assert.equal(reloads.count, 0);
  await actions.refreshBuild();
  assert.equal(reloads.count, 0, "no bundle id means no reload on the first served read");
});

test("a build check that cannot read the page keeps the page, and a send holds the reload to the next check", async () => {
  let tag: string | undefined = "bundle-a";
  const { actions, store, reloads } = harness((call) => (call.path === "/app.js" ? (tag === undefined ? { status: 503, body: null } : { status: 200, body: null, etag: `"${tag}"` }) : undefined), undefined, undefined, () => "bundle-a");
  await actions.baselineBuild();
  tag = undefined;
  await actions.refreshBuild();
  assert.equal(reloads.count, 0, "a host that serves no page is not a new build");
  tag = "bundle-b";
  await actions.refreshBuild();
  store.state.sending.add("main");
  await actions.refreshBuild();
  assert.equal(reloads.count, 0, "a message being written is not reloaded away");
  store.state.sending.delete("main");
  await actions.refreshBuild();
  assert.equal(reloads.count, 1, "the next check reloads once the send is over");
});

test("a send that starts while the check is in flight keeps the page, and the confirmed build waits for it", async () => {
  let tag = "bundle-a";
  const { actions, store, reloads } = harness((call) => (call.path === "/app.js" ? { status: 200, body: null, etag: `"${tag}"` } : undefined), undefined, undefined, () => "bundle-a");
  await actions.baselineBuild();
  tag = "bundle-b";
  await actions.refreshBuild();
  const reading = actions.refreshBuild();
  store.state.sending.add("main");
  await reading;
  assert.equal(reloads.count, 0, "the page a send just left is not replaced under it");
  store.state.sending.delete("main");
  await actions.refreshBuild();
  assert.equal(reloads.count, 1, "the confirmed build reloads at the next check");
});

test("a conversation released and taken again in one turn keeps its stream, as a shell swap does; released for good, it closes", async () => {
  const { actions, streams } = harness();
  const first = actions.watch(ticket("T1"));
  await settle();
  assert.equal(streams.opened, 1);
  first();
  const second = actions.watch(ticket("T1"));
  await settle();
  assert.equal(streams.opened, 1, "the swap did not reopen it");
  assert.equal(streams.open.length, 1);
  second();
  await settle();
  assert.equal(streams.open.length, 0);
});

test("two parts watching the same conversation share one stream until both let go", async () => {
  const { actions, streams } = harness();
  const one = actions.watch(MAIN);
  const two = actions.watch(MAIN);
  await settle();
  assert.equal(streams.opened, 1);
  one();
  one();
  await settle();
  assert.equal(streams.open.length, 1, "a second release of the same watch does nothing");
  two();
  await settle();
  assert.equal(streams.open.length, 0);
});

test("a Ticket link opens its Ticket when the host knows it, and Main when the host says there is none", async () => {
  const { actions, store } = harness((call) => (call.path === "/api/tickets/gone" ? { status: 404, body: { message: "no such Ticket" } } : call.path === "/api/tickets/down" ? { status: 503, body: {} } : undefined));
  const listed = store.state as unknown as { tickets: unknown[] };
  listed.tickets = [{ ticketId: "listed" }];
  assert.deepEqual(await actions.resolve(ticket("listed")), ticket("listed"));
  assert.deepEqual(await actions.resolve(ticket("old")), ticket("old"), "a Ticket past the list's first page");
  assert.deepEqual(await actions.resolve(ticket("gone")), MAIN);
  assert.deepEqual(await actions.resolve(ticket("down")), ticket("down"), "a host that is down is no answer about the Ticket");
  assert.deepEqual(await actions.resolve(MAIN), MAIN);
});

test("a row opened by hand stays open across views, and putting it back drops the override", () => {
  const { actions, store } = harness();
  actions.toggleRow(ticket("T1"), "r1", "executor", "steps");
  assert.equal(store.state.rowOverrides.get("ticket:T1:r1"), "lines");
  actions.toggleRow(ticket("T1"), "r1", "executor", "steps");
  assert.equal(store.state.rowOverrides.has("ticket:T1:r1"), false);
});

test("a Report's group is opened, never toggled shut, when two transcripts of Main ask for it", () => {
  // Main's tab and Main's sidebar can both be on screen, and both run the pass that opens the group a Report is in.
  const { actions, store } = harness();
  actions.openRow(MAIN, "r1");
  assert.equal(store.state.rowOverrides.get("main:r1"), "lines");
  actions.openRow(MAIN, "r1");
  assert.equal(store.state.rowOverrides.get("main:r1"), "lines", "the second ask leaves the group open");
  // A click still shuts it, and a card left at its own default keeps no override.
  actions.toggleRow(MAIN, "r1", "main", "report-group");
  assert.equal(store.state.rowOverrides.has("main:r1"), false, "a group's default is shut, so shutting it is the default");
  actions.openRow(MAIN, "r2");
  actions.toggleRow(MAIN, "r2", "main", "report-group");
  assert.equal(store.state.rowOverrides.has("main:r2"), false, "a click on an opened card shuts it, back to its default");
});

test("the settings page leaves the view it covers exactly as it was, and the theme is kept for the next visit", () => {
  const { actions, store, stored, topics } = harness();
  actions.open(ticket("T1"));
  actions.setSettingsOpen(true);
  assert.equal(store.state.settingsOpen, true);
  assert.deepEqual(store.state.view, ticket("T1"), "the view under settings does not change");
  actions.setSettingsOpen(false);
  assert.deepEqual(store.state.view, ticket("T1"), "closing returns to exactly that view");
  actions.cycleTheme();
  actions.cycleTheme();
  assert.equal(store.state.theme, "dark");
  assert.equal(stored.get("pivot.theme"), "dark");
  assert.equal(initialState({ theme: "dark" }).theme, "dark");
  assert.deepEqual(topics, ["view", "settings", "settings", "theme", "theme"]);
  actions.setFinishedOpen(true);
  assert.equal(stored.get("pivot.sidebar.finishedOpen"), "1");
  actions.setHandledOpen(true);
  assert.equal(stored.get("pivot.inbox.handledOpen"), "1");
  assert.equal(initialState({ handledOpen: true }).handledOpen, true, "the Inbox's 처리됨 band is kept unfolded for the next visit");
  assert.equal(initialState().handledOpen, false, "and folded by default");
});

test("Inbox group folding has a persisted default and independent per-Ticket session choices", () => {
  const { actions, store, stored } = harness();
  assert.equal(store.state.inboxGroupsCollapsed, false, "the off/default preference leaves groups expanded");
  assert.equal(store.state.inboxGroupOpen.size, 0);
  actions.setInboxGroupOpen("canonical-a", false);
  actions.setInboxGroupOpen("canonical-b", true);
  assert.equal(store.state.inboxGroupOpen.get("canonical-a"), false);
  assert.equal(store.state.inboxGroupOpen.get("canonical-b"), true);
  actions.setInboxGroupsCollapsed(true);
  assert.equal(stored.get("pivot.inbox.groupsCollapsed"), "1");
  assert.equal(store.state.inboxGroupOpen.size, 0, "a new default clears the session overrides");
  const read = () => initialState(savedChoices({ getItem: (key) => stored.get(key) ?? null }));
  assert.equal(read().inboxGroupsCollapsed, true, "the next visit opens folded");
  actions.setInboxGroupsCollapsed(false);
  assert.equal(read().inboxGroupsCollapsed, false, "changing the saved preference takes effect on reopen");
  assert.equal(read().handledOpen, false, "the handled section's own fold is independent");
});

test("the right sidebar switches between Main and the job list, keeps the choice, and its foot button brings it into sight", () => {
  const { actions, store, stored } = harness();
  assert.equal(store.state.rightView, "main", "Main's conversation is what a first visit shows");
  actions.setMainHidden(true);
  actions.openJobs();
  assert.deepEqual([store.state.rightView, store.state.mainHidden], ["jobs", false], "the job list's tab, and the sidebar in sight");
  assert.equal(stored.get("pivot.right.view"), "jobs");
  assert.deepEqual(store.state.tabs, [], "no body tab is added for the job list");
  actions.setRightView("main");
  assert.equal(store.state.rightView, "main", "Main's own tab is one click back");
  assert.equal(initialState(savedChoices({ getItem: (key: string) => (key === "pivot.right.view" ? "jobs" : null) })).rightView, "jobs", "the choice is read back on the next visit");
});

test("the job list opens as a body tab, and closing it returns to the tab it covered", () => {
  const { actions, store, stored } = harness();
  actions.open(ticket("T1"));
  actions.open({ kind: "jobs" });
  assert.deepEqual(store.state.tabs, [ticket("T1"), { kind: "jobs" }]);
  assert.deepEqual(store.state.view, { kind: "jobs" });
  actions.closeTab({ kind: "jobs" });
  assert.deepEqual(store.state.view, ticket("T1"));
  assert.deepEqual(store.state.tabs, [ticket("T1")]);
  assert.equal(stored.get("pivot.tabs"), JSON.stringify(["#/ticket/T1"]));
});

test("closing the job tab returns to the tab it covered, not the neighbour a close would pick", () => {
  const { actions, store } = harness();
  actions.open(ticket("A"));
  actions.open(ticket("B"));
  actions.open(ticket("A"));
  actions.open({ kind: "jobs" });
  actions.closeTab({ kind: "jobs" });
  assert.deepEqual(store.state.view, ticket("A"), "A covered the job tab, even though B is its neighbour");
  assert.deepEqual(store.state.tabs, [ticket("A"), ticket("B")]);
});

test("reopening a job tab that is already open remembers the tab it now covers", () => {
  const { actions, store } = harness();
  actions.open(ticket("A"));
  actions.open(ticket("B"));
  actions.open({ kind: "jobs" });
  actions.open(ticket("A"));
  actions.open({ kind: "jobs" });
  actions.closeTab({ kind: "jobs" });
  assert.deepEqual(store.state.view, ticket("A"), "the tab focused when the job tab was reopened");
  assert.deepEqual(store.state.tabs, [ticket("A"), ticket("B")]);
});

// ---- the desktop frame: body tabs, Main's sidebar, the primary sidebar --------------------------------------------

test("opening a Ticket or All gives it a tab; opening Main gives none and shows Main's sidebar again", () => {
  const { actions, store, stored } = harness();
  actions.setMainHidden(true);
  actions.open(ticket("T1"));
  actions.open({ kind: "all" });
  actions.open(ticket("T1"));
  assert.deepEqual(store.state.tabs, [ticket("T1"), { kind: "all" }], "opening T1 again adds no second tab");
  assert.equal(store.state.mainHidden, true, "a Ticket opens beside a hidden Main without showing it");
  actions.open(MAIN);
  assert.deepEqual(store.state.view, MAIN);
  assert.deepEqual(store.state.tabs, [ticket("T1"), { kind: "all" }]);
  assert.equal(store.state.mainHidden, false);
  assert.equal(stored.get("pivot.tabs"), JSON.stringify(["#/ticket/T1", "#/all"]));
});

test("closing the open tab opens its neighbour before the tab strip hears of it; closing the last opens Main", () => {
  const { actions, store } = harness();
  actions.open(ticket("A"));
  actions.open(ticket("B"));
  const heard: string[] = [];
  store.on("view", () => heard.push(`view:${JSON.stringify(store.state.view)}`));
  store.on("tabs", () => heard.push(`tabs:${store.state.tabs.length}`));
  actions.closeTab(ticket("B"));
  assert.deepEqual(store.state.view, ticket("A"));
  assert.deepEqual(heard, [`view:${JSON.stringify(ticket("A"))}`, "tabs:1"], "nothing draws a tab that is already gone");
  actions.closeTab(ticket("A"));
  assert.deepEqual(store.state.view, MAIN);
  assert.deepEqual(store.state.tabs, []);
});

test("the tabs and the frame's choices are read back on the next visit; junk in storage is dropped", () => {
  const { actions, stored } = harness();
  actions.open(ticket("T1"));
  actions.open({ kind: "all" });
  actions.setMainHidden(true);
  actions.setSidebarHidden(true);
  actions.setLeftView("tickets");
  const storage = { getItem: (key: string) => stored.get(key) ?? null };
  const saved = savedChoices(storage);
  assert.deepEqual(saved.tabs, [ticket("T1"), { kind: "all" }]);
  const state = initialState(saved);
  assert.deepEqual([state.mainHidden, state.sidebarHidden, state.leftView], [true, true, "tickets"]);
  stored.set("pivot.tabs", JSON.stringify(["#/main", "#/ticket/T1", "#/ticket/T1", "#/nope", 7]));
  assert.deepEqual(savedChoices(storage).tabs, [MAIN, ticket("T1")], "explicit Main tabs survive; repeats and invalid routes are dropped");
  stored.set("pivot.tabs", "{not json");
  assert.deepEqual(savedChoices(storage).tabs, []);
});

test("the columns' widths are kept for the next visit between their bounds; junk falls back to the default", () => {
  const { actions, store, stored } = harness();
  const heard: string[] = [];
  store.on("frame", () => heard.push("frame"));
  assert.equal(store.state.mainWidth, undefined, "Main opens on the body's width, not on a number the shell picked");
  actions.setPaneWidth("sidebar", 300);
  actions.setPaneWidth("sidebar", 300);
  actions.setPaneWidth("main", 20);
  actions.setPaneWidth("main", 900);
  assert.deepEqual(Object.fromEntries(stored), {
    "pivot.sidebar.width": "300",
    "pivot.main.width": "620",
  });
  assert.deepEqual(heard, ["frame", "frame", "frame"], "one emit per change; the repeat says nothing");
  const saved = savedChoices({ getItem: (key) => stored.get(key) ?? null });
  const state = initialState(saved);
  assert.deepEqual([state.sidebarWidth, state.mainWidth], [300, 620]);
  stored.set("pivot.sidebar.width", "wide");
  stored.set("pivot.main.width", "999");
  const junk = initialState(savedChoices({ getItem: (key) => stored.get(key) ?? null }));
  assert.deepEqual([junk.sidebarWidth, junk.mainWidth], [248, 620], "unreadable is the default, out of range is clamped");
});

test("a reset puts each column back to a first visit: the sidebar's default, and Main on the body's width again", () => {
  const { actions, store, stored } = harness();
  const heard: string[] = [];
  store.on("frame", () => heard.push("frame"));
  actions.setPaneWidth("sidebar", 320);
  actions.setPaneWidth("main", 500);
  actions.resetPaneWidth("sidebar");
  actions.resetPaneWidth("main");
  assert.deepEqual([store.state.sidebarWidth, store.state.mainWidth], [248, undefined]);
  assert.equal(stored.has("pivot.main.width"), false, "Main's chosen width is forgotten, not saved as a number");
  assert.equal(stored.get("pivot.sidebar.width"), "248");
  assert.deepEqual(heard, ["frame", "frame", "frame", "frame"], "one emit per change");
  actions.resetPaneWidth("main");
  assert.equal(heard.length, 4, "a reset that changes nothing says nothing");
});

test("All shows the open Tickets' entries and never Main's: Main is read in its own sidebar", async () => {
  const { actions, store } = harness((call) => {
    if (call.path.startsWith("/api/tickets?")) return listed([{ ticketId: "T1", status: "working" }], call);
    if (!call.path.startsWith("/api/history")) return undefined;
    const main = call.path.includes("conversation=main");
    return { status: 200, body: { items: [{ id: main ? "m1" : "t1", at: main ? 1 : 2, kind: "user", text: main ? "to Main" : "to T1" }], next: undefined } };
  });
  await actions.refreshTickets();
  const releases = [actions.watch(MAIN), actions.watch(ticket("T1"))];
  await settle();
  assert.deepEqual(entriesOfView(store.state, MAIN).map((entry) => entry.text), ["to Main"]);
  assert.deepEqual(entriesOfView(store.state, { kind: "all" }).map((entry) => entry.text), ["to T1"]);
  for (const release of releases) release();
});

test("the search entry and the frame's toggles tell their listeners once per change", () => {
  const { actions, store } = harness();
  const heard: string[] = [];
  for (const topic of ["frame", "query"] as const) store.on(topic, () => heard.push(topic));
  actions.setQuery("build");
  actions.setQuery("build");
  actions.setSidebarHidden(false);
  actions.setSidebarHidden(true);
  actions.setLeftView("tickets");
  actions.setLeftView("tickets");
  assert.equal(store.state.query, "build");
  assert.deepEqual(heard, ["query", "frame", "frame"], "the sidebar's fold and its view tell their listeners once per change");
});

// ---- v29p's frame: Main's linked tab and 넓게 ---------------------------------------------------------------------

test("a fresh open with no view in the URL opens Main; a URL that names a view gives that view", () => {
  assert.deepEqual(firstScreen(undefined), MAIN);
  assert.deepEqual(firstScreen(ticket("T1")), ticket("T1"));
});

test("넓게 widens Main and shows a hidden one; the tabs and the open tab stay, and opening a view keeps the width", () => {
  const { actions, store } = harness();
  actions.open(ticket("T1"));
  actions.open(ticket("T2"));
  actions.setMainHidden(true);
  const before = { tabs: store.state.tabs, view: store.state.view };
  actions.setMainWide(true);
  assert.deepEqual([store.state.mainWide, store.state.mainHidden], [true, false], "a widened Main is a shown one");
  actions.open(ticket("T1"));
  assert.equal(store.state.mainWide, true, "opening a view in the centre leaves Main's width alone");
  actions.setMainWide(false);
  assert.equal(store.state.mainWide, false);
  assert.deepEqual(store.state.tabs, before.tabs);
});

test("Main's linked tab: ⤢ opens Main in the centre once, folds the column it takes the place of, and closing it gives the column back", () => {
  const { actions, store } = harness();
  actions.open(ticket("T1"));
  actions.openMainTab();
  actions.openMainTab();
  assert.deepEqual(store.state.view, MAIN);
  assert.deepEqual(store.state.tabs, [ticket("T1"), MAIN], "one Main tab, after the open ones");
  assert.equal(store.state.mainHidden, true, "one conversation on screen: the tab's, not the column's too");
  // A person who opens the column again keeps it: opening Main's tab again settles nothing.
  actions.setMainHidden(false);
  actions.openMainTab();
  assert.equal(store.state.mainHidden, false, "their own choice of column outlives a click on the tab");
  actions.closeTab(MAIN);
  assert.deepEqual(store.state.tabs, [ticket("T1")]);
  assert.deepEqual(store.state.view, ticket("T1"), "the neighbour shows");
  assert.equal(store.state.mainHidden, false, "and Main is back in its column, where it lives without a tab");
});

test("the Inbox, from any entry point, puts the left sidebar on its bands and tells the shell every time", () => {
  const { actions, store } = harness();
  actions.setLeftView("tickets");
  actions.open(ticket("T1"));
  const heard: string[] = [];
  store.on("inbox", () => heard.push("inbox"));
  actions.openInbox();
  assert.equal(store.state.leftView, "inbox");
  assert.deepEqual(store.state.view, ticket("T1"), "the open document stays where it is");
  actions.openInbox();
  assert.deepEqual(heard, ["inbox", "inbox"], "even a repeat that changes nothing shows the sidebar");
});

test("read ordinary progress tabs replace each other across Tickets, but results, questions and unread documents stay", async () => {
  const { actions, store, stored } = harness();
  const reports: Entry[] = [
    { id: "a", at: 1, kind: "report", text: "heartbeat", report: { ticketId: "A", seq: 1, state: "progress", text: "heartbeat" } },
    { id: "b", at: 2, kind: "report", text: "news note", report: { ticketId: "B", seq: 1, state: "progress", text: "news note" } },
    { id: "c", at: 3, kind: "report", text: "next heartbeat", report: { ticketId: "B", seq: 2, state: "progress", text: "next heartbeat" } },
    ...["ready", "failed", "blocked", "idle"].map((state, index): Entry => ({ id: state, at: index + 4, kind: "report", text: state, report: { ticketId: state, seq: 1, state, text: state } })),
    { id: "question", at: 7, kind: "report", text: "question", report: { ticketId: "question", seq: 1, state: "progress", text: "question", interview: { messages: [] } } },
    { id: "legacy-question", at: 8, kind: "report", text: "progress\nquestion q1 (blocking): which?", report: { ticketId: "legacy-question", seq: 1, state: "progress", text: "progress" } },
  ];
  store.state.conversations.set("main", { entries: new Map(reports.map((entry) => [entry.id, entry])), oldest: undefined, exhausted: true, loaded: true, error: undefined });
  const view = (ticketId: string, seq = 1) => ({ kind: "report" as const, ticketId, seq });
  const protectedIds = ["ready", "failed", "question", "legacy-question", "unknown"];
  for (const id of protectedIds) {
    actions.open(view(id));
    actions.reportRead(view(id));
  }
  for (const id of ["blocked", "idle"]) {
    actions.open(view(id));
    actions.reportRead(view(id));
  }
  actions.open(view("A"));
  actions.reportRead(view("A"));
  actions.open(view("B"));
  for (const id of ["blocked", "idle"]) assert.equal(store.state.tabs.some((tab) => viewKey(tab) === `report:${id}:1`), false, `${id} without an open question retires too`);
  assert.equal(store.state.tabs.some((tab) => viewKey(tab) === "report:A:1"), false, "a read progress tab closes when another Ticket's progress opens");
  actions.open(view("B", 2));
  assert.equal(store.state.tabs.some((tab) => viewKey(tab) === "report:B:1"), true, "an unread progress document is not silently discarded");
  actions.reportRead(view("B", 2));
  actions.open(view("B"));
  assert.equal(store.state.tabs.some((tab) => viewKey(tab) === "report:B:2"), false, "the same replacement also works within one Ticket");
  for (const id of protectedIds) assert.ok(store.state.tabs.some((tab) => viewKey(tab) === `report:${id}:1`), `${id} stays open`);
  assert.deepEqual(JSON.parse(stored.get("pivot.tabs") ?? "[]"), store.state.tabs.map(formatRoute), "the retired tab does not return on reload");
  await settle();
});

test("moving to Main retires read progress tabs through direct, centre-tab and confirmation navigation", async () => {
  for (const navigation of ["direct", "centre", "already-main", "persisted-read", "confirm"] as const) {
    const confirmed = { seq: 1, receivedAt: 700 };
    const { actions, store, stored } = harness((call) => call.path === "/api/inbox/confirmed/handle?mark=1" ? { status: 200, body: { marks: { confirmed: { seen: confirmed, handled: { ...confirmed, state: "ready", text: "done", at: 701, how: "read" }, aside: [] } }, asOf: 701 } } : undefined);
    const reports: Entry[] = [
      ...["read", "unread", "ready", "failed", "blocked", "confirmed"].map((id): Entry => ({ id, at: 1, kind: "report", text: id, report: { ticketId: id, seq: 1, state: id === "read" || id === "unread" ? "progress" : id === "confirmed" ? "ready" : id, text: id, ...(id === "confirmed" ? { receivedAt: 700 } : {}) } })),
      { id: "question", at: 2, kind: "report", text: "question", report: { ticketId: "question", seq: 1, state: "progress", text: "question", interview: { messages: [] } } },
      { id: "legacy", at: 3, kind: "report", text: "progress\nquestion q1 (blocking): which?", report: { ticketId: "legacy", seq: 1, state: "progress", text: "question" } },
    ];
    store.state.conversations.set("main", { entries: new Map(reports.map((entry) => [entry.id, entry])), oldest: undefined, exhausted: true, loaded: true, error: undefined });
    const view = (ticketId: string) => ({ kind: "report" as const, ticketId, seq: 1 });
    const preserved = ["unread", "ready", "failed", "question", "legacy", "not-loaded"];
    actions.open(ticket("work"));
    for (const id of preserved) {
      actions.open(view(id));
      if (id !== "unread" && id !== "not-loaded") actions.reportRead(view(id));
    }
    if (navigation === "already-main") actions.openMainTab();
    actions.open(view("read"));
    if (navigation === "persisted-read") store.state.inbox = { ...store.state.inbox, marks: { ...store.state.inbox.marks, read: { seen: { seq: 1, receivedAt: 600 }, handled: null, aside: [] } } };
    else actions.reportRead(view("read"));
    assert.ok(store.state.tabs.some((tab) => viewKey(tab) === "report:read:1"), "the read progress tab starts open");
    actions.setDraft(MAIN, "keep Main's draft");
    const caret = { start: 2, end: 7, focused: false };
    store.state.caret.set("main", caret);
    const selections = store.version("view", "main");
    if (navigation === "direct" || navigation === "persisted-read") actions.open(MAIN);
    else if (navigation === "already-main") {
      store.state.view = MAIN; // A restored Main selection can coexist with an old read progress tab.
      actions.openMainTab();
    } else if (navigation === "centre") actions.openMainTab();
    else {
      actions.open(view("confirmed"));
      actions.confirmReport(view("confirmed"));
    }
    await settle();
    assert.deepEqual(store.state.view, MAIN, navigation);
    assert.ok(store.version("view", "main") > selections, `${navigation}: Main selection requests composer focus`);
    assert.equal(actions.draftOf(MAIN), "keep Main's draft");
    assert.deepEqual(store.state.caret.get("main"), caret, "navigation does not reset the caret");
    assert.equal(store.state.tabs.some((tab) => viewKey(tab) === "report:read:1"), false, `${navigation}: read progress closes`);
    for (const id of preserved) assert.ok(store.state.tabs.some((tab) => viewKey(tab) === `report:${id}:1`), `${navigation}: ${id} stays`);
    assert.ok(store.state.tabs.some((tab) => viewKey(tab) === "ticket:work"), `${navigation}: Ticket sessions stay`);
    assert.deepEqual(JSON.parse(stored.get("pivot.tabs") ?? "[]"), store.state.tabs.map(formatRoute), `${navigation}: the saved tabs cannot resurrect retired progress`);
  }
});

test("pinned tabs survive progress replacement, Main navigation, confirmation and reload until explicitly unpinned", async () => {
  const { actions, store, stored } = harness((call) => call.path === "/api/inbox/A/handle?mark=1" ? { status: 200, body: { marks: {}, asOf: 10 } } : undefined);
  const a = { kind: "report", ticketId: "A", seq: 1 } as const;
  const b = { kind: "report", ticketId: "B", seq: 1 } as const;
  const entries: Entry[] = [a, b].map((view) => ({ id: view.ticketId, at: 1, kind: "report", text: "progress", report: { ...view, state: "progress", text: "progress", receivedAt: 1 } }));
  store.state.conversations.set("main", { entries: new Map(entries.map((entry) => [entry.id, entry])), oldest: undefined, exhausted: true, loaded: true, error: undefined });
  actions.open(ticket("work"));
  actions.open(a);
  actions.toggleTabPin(a);
  actions.reportRead(a);
  actions.open(b);
  actions.openMainTab();
  actions.toggleTabPin(MAIN);
  actions.closeTab(a);
  actions.closeTab(MAIN);
  actions.open(a);
  actions.confirmReport(a);
  await settle();
  assert.equal(store.state.view.kind, "main");
  assert.deepEqual(store.state.tabs.slice(0, 2), [{ ...a, pinned: true }, { ...MAIN, pinned: true }]);
  const restored = savedChoices({ getItem: (key) => stored.get(key) ?? null });
  assert.deepEqual(restored.tabs, store.state.tabs);
  actions.toggleTabPin(a);
  actions.closeTab(a);
  assert.equal(store.state.tabs.some((tab) => viewKey(tab) === viewKey(a)), false);
  assert.equal(store.state.tabs[0]?.kind, "main", "remaining pins stay first");
  actions.closeTabFromButton(MAIN);
  assert.equal(store.state.tabs.some((tab) => tab.kind === "main"), false, "explicit close button closes and removes the pin");
  assert.equal(savedChoices({ getItem: (key) => stored.get(key) ?? null }).tabs?.some((tab) => tab.kind === "main"), false);
});

test("an interim Report reference remains available for Main navigation, independently of Inbox visibility", () => {
  const state = { ...initialState(), tickets: [{ ticketId: "T1", title: "work", status: "working", updatedAt: 600,
    latestReport: { state: "progress", text: "substantive note", receivedAt: 600, seq: 8 },
  }] };
  assert.deepEqual(reportRefOf(state, { kind: "report", ticketId: "T1", seq: 8 }), { seq: 8, receivedAt: 600 });
});

test("an Inbox report row opens the Report as its own document; Main shows its card on request and the read mark follows the draw", async () => {
  const inbox = { marks: { T1: { seen: { seq: 7, receivedAt: 500 }, handled: null, aside: [] } }, asOf: 1 };
  const route: Route = (call) => (call.method === "POST" && call.path === "/api/inbox/T1/seen?mark=1" ? { status: 200, body: inbox } : undefined);
  const { actions, store, calls } = harness(route);
  actions.open(ticket("T2"));
  actions.openReport("T1", { receivedAt: 500, seq: 7 });
  const report: View = { kind: "report", ticketId: "T1", seq: 7 };
  assert.deepEqual(store.state.view, report, "the Report opens as its own document");
  assert.deepEqual(store.state.tabs.map(viewKey), ["ticket:T2", "report:T1:7"], "in a body tab of its own, beside the Ticket");
  assert.equal(store.state.reportFocus, undefined, "Main is not asked for its card yet");

  actions.showReportInMain("T1", { receivedAt: 500, seq: 7 });
  assert.deepEqual(store.state.view, report, "the document stays open while Main shows the card");
  assert.deepEqual(store.state.reportFocus, { ticketId: "T1", receivedAt: 500, seq: 7 }, "Main is asked to show that exact card");
  assert.deepEqual(store.state.replyTarget, { ticketId: "T1", report: { seq: 7, receivedAt: 500 } }, "the shown Report is the one a Main message answers");
  assert.equal(calls.some((call) => call.method === "POST" && call.path.startsWith("/api/inbox/")), false, "nothing is sent before the card is drawn");

  actions.reportShown("T2");
  await settle();
  assert.equal(calls.some((call) => call.path.startsWith("/api/inbox/")), false, "another Ticket's card does not read this one");
  assert.deepEqual(store.state.reportFocus, { ticketId: "T1", receivedAt: 500, seq: 7 }, "and the focus stays");

  actions.reportShown("T1");
  await settle();
  const seen = calls.find((call) => call.method === "POST" && call.path === "/api/inbox/T1/seen?mark=1");
  assert.deepEqual(seen?.body, { report: { seq: 7, receivedAt: 500 } }, "the core hears which Report was drawn");
  assert.equal(store.state.reportFocus, undefined, "the focus is spent");
  assert.equal(store.state.inbox.marks.T1?.seen?.seq, 7, "and the marks it answers with are the ones the page reads");
});

test("a message to Main after showing a Report there is the reply that handles it; another view ends the offer", async () => {
  let handled: unknown;
  const route: Route = (call) => {
    if (call.method === "POST" && call.path === "/api/inbox/T1/handle?mark=1") {
      handled = call.body;
      return { status: 200, body: { marks: { T1: { seen: null, handled: { seq: 7, receivedAt: 500, state: "ready", text: "done", at: 900, how: "reply" }, aside: [] } }, asOf: 900 } };
    }
    return undefined;
  };
  const { actions, store } = harness(route);
  actions.showReportInMain("T1", { receivedAt: 500, seq: 7 });
  await actions.send(MAIN, "보고 잘 봤습니다");
  await settle();
  assert.deepEqual(handled, { how: "reply", report: { seq: 7, receivedAt: 500 } }, "Main's reply handled the Report it answered");
  assert.equal(store.state.replyTarget, undefined, "the offer is spent");
  assert.equal(store.state.inbox.marks.T1?.handled?.how, "reply");

  handled = undefined;
  actions.showReportInMain("T1", { receivedAt: 500, seq: 7 });
  actions.open(ticket("T2"));
  assert.equal(store.state.replyTarget, undefined, "opening another view ends the offer");
});

test("a Report row from before the count names no document and shows Main instead", () => {
  const { actions, store } = harness();
  actions.open(ticket("T2"));
  actions.openReport("T1", { receivedAt: 400 });
  assert.deepEqual(store.state.view, MAIN, "Main opens, where the core admitted it");
  assert.equal(store.state.reportFocus, undefined, "no card can be named without its place in the count");
  assert.deepEqual(store.state.replyTarget, { ticketId: "T1", report: { receivedAt: 400 } }, "a message to Main still answers it");
});

test("a follow-up from a Report's document goes to Main about that Report of its Ticket and handles it", async () => {
  const tickets = [{ ticketId: "T1", status: "completed", title: "PR 392", updatedAt: 900, latestReport: { state: "ready", text: "PR #392 열림", receivedAt: 500, seq: 7 } }];
  const route: Route = (call) => {
    if (call.method === "POST" && call.path === "/api/inbox/T1/handle?mark=1") return { status: 200, body: { marks: {}, asOf: 900 } };
    return listed(tickets, call);
  };
  const { actions, store, calls } = harness(route);
  await actions.refreshTickets();
  const report: View = { kind: "report", ticketId: "T1", seq: 7 };
  actions.open(report);
  await actions.send(report, "운영 반영 전에 실패 로그 예시도 추가해 줘");
  await settle();
  const say = calls.find((call) => call.method === "POST" && call.path === "/api/say");
  assert.deepEqual(say?.body, { text: "운영 반영 전에 실패 로그 예시도 추가해 줘", clientMessageId: "m-1", ticketId: "T1", report: { seq: 7, receivedAt: 500 } }, "Main hears which Report it follows up");
  const handle = calls.find((call) => call.method === "POST" && call.path === "/api/inbox/T1/handle?mark=1");
  assert.deepEqual(handle?.body, { how: "reply", report: { seq: 7, receivedAt: 500 } }, "and the Report it answers is handled by that reply");
  assert.equal(store.state.status, "후속 요청 → Main · Report 참조 포함 · 보고 처리됨");
  assert.equal(store.state.followUps, 1, "Main's head counts the follow-up");
});

test("a reply handles the Report it was sent for, even if another is opened while it is in flight", async () => {
  let releaseSay: (() => void) | undefined;
  const handled: unknown[] = [];
  const marks = { marks: {}, asOf: 1 };
  const route: Route = (call) => {
    if (call.method === "POST" && call.path === "/api/say") {
      return new Promise<Answer>((resolve) => {
        releaseSay = () => resolve({ status: 200, body: { result: "accepted" } });
      });
    }
    if (call.method === "POST" && call.path === "/api/inbox/T1/handle?mark=1") {
      handled.push(call.body);
      return { status: 200, body: marks };
    }
    if (call.method === "POST" && call.path === "/api/inbox/T2/handle?mark=1") {
      handled.push(call.body);
      return { status: 200, body: marks };
    }
    return undefined;
  };
  const { actions, store } = harness(route);
  actions.showReportInMain("T1", { receivedAt: 500, seq: 7 });
  const sending = actions.send(MAIN, "보고 잘 봤습니다");
  await settle();
  // While Main is busy, the person shows another Report there: T2 becomes the offer for the next message.
  actions.showReportInMain("T2", { receivedAt: 600, seq: 8 });
  releaseSay?.();
  await sending;
  await settle();
  assert.deepEqual(handled, [{ how: "reply", report: { seq: 7, receivedAt: 500 } }], "the Report the reply was sent for is the one handled");
  assert.deepEqual(store.state.replyTarget, { ticketId: "T2", report: { seq: 8, receivedAt: 600 } }, "the Report shown since keeps its offer");
});

test("a message to a Ticket's Executor is not a reply to Main, and 확인함 handles the Report quietly", async () => {
  const tickets = [{ ticketId: "T1", status: "completed", title: "PR 392", updatedAt: 900, latestReport: { state: "ready", text: "PR #392 열림", receivedAt: 500, seq: 7 } }];
  const route: Route = (call) => (call.method === "POST" && call.path === "/api/inbox/T1/handle?mark=1" ? { status: 200, body: { marks: {}, asOf: 1 } } : listed(tickets, call));
  const { actions, store, calls } = harness(route);
  await actions.refreshTickets();
  actions.showReportInMain("T1", { receivedAt: 500, seq: 7 });
  await actions.send(ticket("T1"), "이 Ticket에 보냅니다");
  await settle();
  assert.equal(calls.some((call) => call.path === "/api/inbox/T1/handle?mark=1"), false, "the Executor's answer is not Main's reply");

  actions.confirmReport({ kind: "report", ticketId: "T1", seq: 7 });
  await settle();
  const quiet = calls.find((call) => call.method === "POST" && call.path === "/api/inbox/T1/handle?mark=1");
  assert.deepEqual(quiet?.body, { how: "read", report: { seq: 7, receivedAt: 500 } }, "확인함 names the Report and tells no one");
  assert.equal(calls.some((call) => call.path === "/api/say"), false, "nothing goes to Main");
  assert.equal(store.state.replyTarget, undefined);
  assert.equal(store.state.status, "확인함 · Main에 보내지 않았습니다");
});

test("확인함 closes the document it was pressed on and brings Main forward", async () => {
  const tickets = [{ ticketId: "T1", status: "completed", title: "PR 392", updatedAt: 900, latestReport: { state: "ready", text: "PR #392 열림", receivedAt: 500, seq: 7 } }];
  const route: Route = (call) => (call.method === "POST" && call.path === "/api/inbox/T1/handle?mark=1" ? { status: 200, body: { marks: {}, asOf: 1 } } : listed(tickets, call));
  const { actions, store } = harness(route);
  await actions.refreshTickets();
  actions.open(ticket("T1"));
  actions.open({ kind: "report", ticketId: "T1", seq: 7 });
  assert.equal(viewKey(store.state.view), "report:T1:7", "the Report is open as its own document");
  actions.confirmReport({ kind: "report", ticketId: "T1", seq: 7 });
  await settle();
  assert.equal(store.state.tabs.some((tab) => tab.kind === "report"), false, "the document is gone: the Report left the Inbox");
  assert.deepEqual(store.state.view, MAIN, "and the view moves to Main");
  assert.equal(store.state.tabs.some((tab) => tab.kind === "main"), true, "which opens in its tab");
  assert.equal(store.state.mainHidden, true, "leaving the conversation on screen once");
});

test("nothing but the person enlarges Main: entries, Tickets and a reload of the saved choices leave it as it was", async () => {
  const { actions, store, streams } = harness();
  const release = actions.watch(MAIN);
  await settle();
  streams.open[0]!.push([{ id: "b1", at: 1, kind: "assistant", text: "a board" }]);
  await actions.refreshTickets();
  assert.equal(store.state.mainWide, false);
  assert.equal(initialState(savedChoices({ getItem: () => "1" })).mainWide, false, "never stored, so never restored");
  release();
});

// ---- the phone's drawers (v29p) -----------------------------------------------------------------------------------

test("opening anything closes the phone's drawer, the view already open too; the drawer is never stored", () => {
  const { actions, store } = harness();
  const frames: string[] = [];
  store.on("frame", () => frames.push(String(store.state.drawer)));
  actions.open(ticket("T1"));
  actions.setDrawer("left");
  actions.setDrawer("left");
  actions.open(ticket("T2"));
  assert.equal(store.state.drawer, undefined);
  assert.deepEqual(store.state.view, ticket("T2"));
  actions.setDrawer("right");
  actions.open(ticket("T2"));
  assert.equal(store.state.drawer, undefined, "picking the open item again shows it");
  assert.deepEqual(frames, ["left", "undefined", "right", "undefined"], "one change, one notice");
  assert.equal(initialState(savedChoices({ getItem: () => "left" })).drawer, undefined);
});

// ---- the status line ----------------------------------------------------------------------------------------------

test("a send names where it went, even when the target chip was flipped while the request was out", async () => {
  const releases: (() => void)[] = [];
  // The server answers each send only when the test lets it.
  const { actions, calls, store } = harness((call) =>
    call.path === "/api/deliver" || call.path === "/api/say" ? new Promise((resolve) => releases.push(() => resolve(undefined))) : undefined,
  );
  const T1 = ticket("T1");
  actions.open(T1);
  for (const [expected, path] of [
    ["이 Ticket의 Executor에게 보냈습니다", "/api/deliver"],
    ["Main에게 보냈습니다", "/api/say"],
  ] as const) {
    const sent = actions.send(T1, `to ${path}`);
    await settle();
    actions.toggleTarget(T1);
    releases.shift()!();
    assert.equal(await sent, true);
    assert.equal(calls.at(-1)!.path, path);
    assert.equal(store.state.status, expected, `sent to ${path}, announced as such`);
  }
});

test("the status line says what a send, a stop and a level change did, announces a refused send, and clears when another view opens", async () => {
  const { actions, store } = harness((call) => (call.path === "/api/say" && (call.body as { text: string }).text === "refused" ? { status: 409, body: { error: "busy" } } : undefined));
  const said: string[] = [];
  store.on("status", () => said.push(store.state.status));
  actions.open(ticket("T1"));
  await actions.send(ticket("T1"), "run the tests");
  actions.toggleTarget(ticket("T1"));
  await actions.send(ticket("T1"), "what is running?");
  await actions.send(MAIN, "refused");
  await actions.stopMain();
  await actions.applyAgentChange(ticket("T1"), { thinkingLevel: "high" });
  // The object the model picker passes (composer.js), not a string.
  await actions.applyAgentChange(ticket("T1"), { model: { provider: "anthropic", model: "opus" } });
  assert.deepEqual(said, ["이 Ticket의 Executor에게 보냈습니다", "Main에게 보냈습니다", "전송 실패: 요청 실패: 409", "Main의 실행을 멈췄습니다", "사고 수준을 높음(으)로 바꿨습니다", "모델을 anthropic/opus(으)로 바꿨습니다"]);
  actions.open(MAIN);
  assert.equal(store.state.status, "");
  assert.equal(said.length, 7, "cleared once");
});

// ---- Main's model is the settings file's (#220) -------------------------------------------------------------------

/** The settings file the host reads and writes for Main, as /api/models and /api/agents answer from it. */
function mainSettings() {
  const file = { model: { provider: "test", model: "a" }, thinkingLevel: "off" };
  const writes: unknown[] = [];
  const route: Route = (call) => {
    if (call.path === "/api/models" && call.method === "POST") {
      const body = call.body as { model?: typeof file.model; thinkingLevel?: string };
      writes.push(body);
      Object.assign(file, { model: body.model ?? file.model, thinkingLevel: body.thinkingLevel ?? file.thinkingLevel });
      return { status: 200, body: {} };
    }
    if (call.path === "/api/models") return { status: 200, body: { roles: [{ role: "main", ...file }] } };
    if (call.path.startsWith("/api/agents")) return { status: 200, body: { settings: { ...file }, catalogue: { items: [] } } };
    return undefined;
  };
  return { file, writes, route };
}

test("a level change from Main's composer names no model, so the host keeps the one its settings file holds, not the one the composer read earlier", async () => {
  const { file, writes, route } = mainSettings();
  const { actions } = harness(route);
  await actions.loadAgent(MAIN);
  file.model = { provider: "test", model: "b" }; // saved meanwhile by the Models view or another page
  await actions.applyAgentChange(MAIN, { thinkingLevel: "low" });
  assert.deepEqual(writes, [{ role: "main", thinkingLevel: "low" }], "only the level is written");
  assert.deepEqual(file, { model: { provider: "test", model: "b" }, thinkingLevel: "low" }, "the level changes and the saved model stays");
});

test("a model saved in the Models view for Main reaches Main's composer; one saved for the Executor leaves it alone", async () => {
  const { file, route } = mainSettings();
  const { actions, calls, store } = harness(route);
  await actions.loadAgent(MAIN);
  assert.equal(store.state.agents.get("main")?.settings?.model?.model, "a");
  file.model = { provider: "test", model: "b" };
  const before = calls.length;
  await actions.modelSaved("executor");
  assert.equal(calls.length, before, "the Executor's choice does not touch Main's composer");
  await actions.modelSaved("main");
  assert.equal(store.state.agents.get("main")?.settings?.model?.model, "b");
});

// ---- stopping a Ticket from its view (#152) -----------------------------------------------------------------------

test("stopping a Ticket posts its stop once, says what the core answered, and reads the list again so it shows Stopped", async () => {
  let status = "working";
  const answers: Answer[] = [
    { status: 200, body: { result: "stopped", ticketId: "T 1" } },
    { status: 200, body: { result: "already_stopped", ticketId: "T 1" } },
    { status: 200, body: { result: "already_ended", ticketId: "T 1", status: "completed" } },
    { status: 404, body: { error: "unknown_ticket", message: "no such Ticket" } },
  ];
  const { actions, calls, store } = harness((call) => {
    if (call.path.startsWith("/api/tickets?")) return listed([{ ticketId: "T 1", status }], call);
    if (call.path.endsWith("/stop")) {
      status = "stopped";
      return answers.shift();
    }
    return undefined;
  });
  const said: string[] = [];
  store.on("status", () => said.push(store.state.status));
  await actions.stopTicket(ticket("T 1"));
  assert.deepEqual(
    calls.filter((call) => call.method === "POST").map((call) => call.path),
    ["/api/tickets/T%201/stop"],
    "one stop, the id escaped",
  );
  assert.deepEqual(store.state.tickets, [{ ticketId: "T 1", status: "stopped" }], "the list read after the stop");
  await actions.stopTicket(ticket("T 1"));
  await actions.stopTicket(ticket("T 1"));
  assert.deepEqual(said, ["Ticket을 중지했습니다", "이미 중지된 Ticket입니다", "이미 끝난 Ticket이라 중지하지 않았습니다: Completed"]);
  await actions.stopTicket(ticket("T 1"));
  assert.equal(store.state.errors.get(viewKey(ticket("T 1"))), "no such Ticket", "a refused stop is the view's error");
});

test("a Ticket past the list's page is read on its own, and the view's Ticket is the listed one first, then the one read", async () => {
  const { actions, store } = harness((call) => {
    if (call.path === "/api/tickets/T%201") return { status: 200, body: { ticketId: "T 1", status: "working" } };
    if (call.path === "/api/tickets/T2") return { status: 503, body: { error: "unavailable", message: "Pivot is not open" } };
    return undefined;
  });
  const heard: string[] = [];
  store.on("ticket", (id = "") => heard.push(id));
  const { state } = store;
  assert.equal(ticketOf(state, ticket("T 1")), undefined, "not read yet");
  await actions.loadTicket(ticket("T 1"));
  await actions.loadTicket(ticket("T2"));
  assert.deepEqual(state.ticketViews.get("T2"), { error: "Pivot is not open" }, "a failed read is kept as an error");
  assert.deepEqual(heard, ["T 1", "T2"]);
  assert.deepEqual(ticketOf(state, ticket("T 1")), { ticketId: "T 1", status: "working" });
  assert.equal(ticketOf(state, ticket("T2")), undefined, "a failed read names no Ticket");
  assert.equal(ticketOf(state, MAIN), undefined);
  (state as unknown as { tickets: unknown[] }).tickets = [{ ticketId: "T 1", status: "stopped" }];
  assert.deepEqual(ticketOf(state, ticket("T 1")), { ticketId: "T 1", status: "stopped" }, "the list wins over an older read");
});

// ---- an ended Ticket's view (#153) ----------------------------------------------------------------------------------

test("sending to an ended Ticket that the core resumes says so and reads the list again; an open Ticket's send does not", async () => {
  let status = "completed";
  const { actions, calls, store } = harness((call) => {
    if (call.path.startsWith("/api/tickets?")) return listed([{ ticketId: "T1", status }], call);
    if (call.path === "/api/deliver") {
      const delivery = status === "completed" ? "resumed" : "delivered";
      status = "working";
      return { status: 200, body: { result: "accepted", delivery, ticketId: "T1", status } };
    }
    return undefined;
  });
  actions.open(ticket("T1"));
  assert.equal(await actions.send(ticket("T1"), "one more thing"), true);
  await settle();
  assert.equal(store.state.status, "보냈고, 이 Ticket이 다시 열렸습니다");
  assert.deepEqual(store.state.tickets, [{ ticketId: "T1", status: "working" }], "the list read after the resume");
  const reads = calls.filter((call) => call.path.startsWith("/api/tickets?")).length;
  assert.equal(await actions.send(ticket("T1"), "and another"), true);
  await settle();
  assert.equal(store.state.status, "이 Ticket의 Executor에게 보냈습니다");
  assert.equal(calls.filter((call) => call.path.startsWith("/api/tickets?")).length, reads, "a plain delivery reads nothing more");
});

// ---- the list's reads (#149) ----------------------------------------------------------------------------------------

test("the list reads every in-flight page to its end, the finished ones a page at a time, and counts them all", async () => {
  const inFlight = Array.from({ length: 30 }, (_, i) => ({ ticketId: `W${i}`, status: "working" }));
  const finished = Array.from({ length: 45 }, (_, i) => ({ ticketId: `C${i}`, status: "completed" }));
  const { actions, calls, store } = harness((call) => {
    const url = new URL(call.path, "http://console.test");
    if (url.pathname !== "/api/tickets") return undefined;
    const open = url.searchParams.getAll("status").includes("working");
    const all = open ? inFlight : finished;
    const start = Number(url.searchParams.get("cursor") ?? 0);
    const end = start + Number(url.searchParams.get("limit"));
    return { status: 200, body: { items: all.slice(start, end), counts: { working: 30, completed: 45 }, ...(end < all.length ? { next: String(end) } : {}) } };
  });
  await actions.refreshTickets();
  const ids = () => store.state.tickets.map((each: { ticketId: string }) => each.ticketId);
  assert.equal(ids().filter((id: string) => id.startsWith("W")).length, 30, "every Ticket in flight, past the first page");
  assert.equal(ids().filter((id: string) => id.startsWith("C")).length, 20, "one page of the finished ones");
  assert.deepEqual(store.state.finished, { total: 45, more: true });
  const reads = calls.length;
  await actions.showMoreFinished();
  assert.equal(ids().filter((id: string) => id.startsWith("C")).length, 40);
  await actions.showMoreFinished();
  assert.equal(ids().filter((id: string) => id.startsWith("C")).length, 45);
  assert.deepEqual(store.state.finished, { total: 45, more: false });
  assert.ok(
    calls
      .slice(reads)
      .filter((call) => call.path.startsWith("/api/tickets?"))
      .every((call) => /[?&]limit=(20|25)\b/.test(call.path)),
    "every list read names its page size",
  );
});

test("a list read answered after a newer one started is dropped, so a late answer never puts back an older list", async () => {
  const pending: (() => void)[] = [];
  let round = 0;
  const { actions, store } = harness((call) => {
    if (!call.path.startsWith("/api/tickets?")) return undefined;
    const answer = listed([{ ticketId: `R${round}`, status: "working" }], call);
    // The first read's answers wait; the second's come at once.
    if (round !== 0) return answer;
    const { promise, resolve } = Promise.withResolvers<Answer>();
    pending.push(() => resolve(answer));
    return promise;
  });
  const first = actions.refreshTickets();
  await settle();
  round = 1;
  await actions.refreshTickets();
  for (const release of pending.splice(0)) release();
  await first;
  assert.deepEqual(store.state.tickets, [{ ticketId: "R1", status: "working" }]);
});

test("a Ticket that ends or resumes between the in-flight and the finished answer is listed once, as its newest self", async () => {
  let versions: Record<"inFlight" | "finished", object[]> = { inFlight: [], finished: [] };
  const { actions, store } = harness((call) => {
    if (!call.path.startsWith("/api/tickets?")) return undefined;
    const finished = new URL(call.path, "http://console.test").searchParams.getAll("status").includes("completed");
    return { status: 200, body: { items: finished ? versions.finished : versions.inFlight, counts: {} } };
  });
  // The in-flight read saw T1 working; by the finished read, it had completed.
  versions = { inFlight: [{ ticketId: "T1", status: "working", updatedAt: 1 }, { ticketId: "T2", status: "working", updatedAt: 1 }], finished: [{ ticketId: "T1", status: "completed", updatedAt: 2 }] };
  await actions.refreshTickets();
  assert.deepEqual(store.state.tickets, [{ ticketId: "T1", status: "completed", updatedAt: 2 }, { ticketId: "T2", status: "working", updatedAt: 1 }]);
  // The other way: the finished read saw T1 completed; a message resumed it before the in-flight read.
  versions = { inFlight: [{ ticketId: "T1", status: "working", updatedAt: 3 }], finished: [{ ticketId: "T1", status: "completed", updatedAt: 2 }] };
  await actions.refreshTickets();
  assert.deepEqual(store.state.tickets, [{ ticketId: "T1", status: "working", updatedAt: 3 }]);

  // Stopping can drop the live progress timestamp from the summary; the Ticket still cannot resume.
  versions = { inFlight: [{ ticketId: "T1", status: "working", updatedAt: 3 }], finished: [{ ticketId: "T1", status: "stopped", updatedAt: 1 }] };
  await actions.refreshTickets();
  assert.deepEqual(store.state.tickets, [{ ticketId: "T1", status: "stopped", updatedAt: 1 }]);
});

test("when a conversation's first page is told, whether older entries remain is already known, so a summary's cost is not called partial", async () => {
  const { actions, store } = harness((call) => (call.path.startsWith("/api/history") ? { status: 200, body: { items: [{ id: "1", at: 1, kind: "assistant", text: "a" }], next: undefined } } : undefined));
  const seen: (boolean | undefined)[] = [];
  store.on("conversation", (key = "") => seen.push(store.state.conversations.get(key)?.exhausted));
  const release = actions.watch(ticket("T1"));
  await settle();
  assert.deepEqual(seen, [true]);
  release();
});

// ---- slash commands typed in the composer -------------------------------------------------------------------------

const echoes = (store: ReturnType<typeof harness>["store"], key: string) => store.state.echoes.get(key) ?? [];
const posted = (calls: readonly Call[]) => calls.filter((call) => call.method === "POST").map((call) => call.path);

test("/compact is never sent: it asks the core, follows the request on its own line until it ended, and says tokens and time", async () => {
  const request = { requestId: "m-1", state: "running", startedAt: 1_000, tokensBefore: 823_000 };
  let reads = 0;
  const { actions, store, calls, timers, stored } = harness((call) => {
    if (call.path === "/api/compaction?conversation=main") {
      reads += 1;
      const last = reads < 3 ? request : { ...request, state: "compacted", endedAt: 5_200, tokensAfter: 21_000 };
      return { status: 200, body: { tokens: 21_000, running: [], last } };
    }
    if (call.path === "/api/compaction") return { status: 200, body: { result: "started", compaction: request } };
    if (call.path === "/api/health") return { status: 200, body: { entries: [] } };
    return undefined;
  });
  actions.setDraft(MAIN, "/compact   keep the invoice range ");
  assert.equal(await actions.send(MAIN, "/compact   keep the invoice range "), true);
  await settle();
  assert.deepEqual(posted(calls), ["/api/compaction"], "nothing went to Main");
  assert.deepEqual(calls.find((call) => call.path === "/api/compaction")?.body, { conversation: "main", requestId: "m-1", instructions: "keep the invoice range" });
  assert.equal(stored.size, 0, "the draft empties as a sent one does");
  const [running] = echoes(store, "main");
  assert.deepEqual({ kind: running?.kind, typed: running?.typed, after: running?.after }, { kind: "compact", typed: "/compact   keep the invoice range", after: undefined });
  assert.equal(running?.kind === "compact" && running.phase, "running");
  assert.equal(timers.length, 1, "a running request is read again later");
  timers.shift()?.();
  await settle();
  assert.equal(timers.length, 1, "still running: read again");
  timers.shift()?.();
  await settle();
  const [ended] = echoes(store, "main");
  assert.deepEqual(ended?.kind === "compact" && { phase: ended.phase, said: ended.said, tone: ended.tone }, { phase: "done", said: "압축했습니다: 823,000 토큰 → 21,000 토큰, 4.2초", tone: "ok" });
  assert.equal(store.state.status, "압축했습니다: 823,000 토큰 → 21,000 토큰, 4.2초");
  assert.equal(timers.length, 0, "an ended request is not read again");
  assert.ok(calls.some((call) => call.path === "/api/health"), "the Health board is read again");
});

test("/compact whose request ended before a newer one became the latest says only that it ended, and stops polling", async () => {
  const mine = { requestId: "m-1", state: "running", startedAt: 1_000, tokensBefore: 500_000 };
  const newer = { requestId: "m-2", state: "running", startedAt: 3_000, tokensBefore: 400_000 };
  const { actions, store, timers } = harness((call) => {
    if (call.path === "/api/compaction?conversation=main") return { status: 200, body: { tokens: 400_000, running: [{}], last: newer } };
    if (call.path === "/api/compaction") return { status: 200, body: { result: "started", compaction: mine } };
    if (call.path === "/api/health") return { status: 200, body: { entries: [] } };
    return undefined;
  });
  await actions.send(MAIN, "/compact");
  await settle();
  const [ended] = echoes(store, "main");
  assert.deepEqual(ended?.kind === "compact" && [ended.phase, ended.said, ended.last?.requestId], ["done", "압축이 끝났고, 그 뒤 다른 곳에서 새 압축이 시작됐습니다", "m-1"], "the newer request's tokens are not this one's");
  assert.equal(timers.length, 0, "polling ends");
});

test("/compact in a Ticket: busy is followed until the other one ended; Stop aborts; a sealed conversation says it has no model", async () => {
  const answers = [{ result: "busy", running: [{}] }, { result: "busy", running: [{}] }, { result: "no_model" }];
  let running: unknown[] = [{}];
  const { actions, store, calls, timers } = harness((call) => {
    if (call.path === "/api/compaction?conversation=T1") return { status: 200, body: { tokens: 10, running } };
    if (call.path === "/api/compaction") return { status: 200, body: answers.shift() };
    if (call.path === "/api/compaction/abort") return { status: 200, body: { aborted: 1, blocking: 0 } };
    return undefined;
  });
  const view = ticket("T1");
  const line = (index: number) => {
    const echo = echoes(store, "ticket:T1")[index];
    return echo?.kind === "compact" ? [echo.phase, echo.said] : undefined;
  };
  await actions.send(view, "/compact");
  await settle();
  assert.deepEqual(line(0), ["busy", undefined]);
  const asked = calls.find((call) => call.path === "/api/compaction")?.body as { conversation?: string; instructions?: string } | undefined;
  assert.ok(asked?.conversation === "T1" && !("instructions" in asked), "the Ticket's conversation, and no words, no instructions");
  running = [];
  timers.shift()?.();
  await settle();
  assert.deepEqual(line(0), ["done", "진행 중이던 압축이 끝났습니다. 다시 압축하려면 /compact를 입력하세요"], "no Stop is left to abort a later one");
  assert.equal(timers.length, 0);

  running = [{}];
  await actions.send(view, "/compact");
  await settle();
  await actions.stopCompaction(view, echoes(store, "ticket:T1")[1]?.id ?? "");
  assert.deepEqual(calls.find((call) => call.path === "/api/compaction/abort")?.body, { conversation: "T1" });
  assert.deepEqual(line(1), ["done", "압축을 중단했습니다"]);
  assert.equal(store.state.status, "압축을 중단했습니다");

  await actions.send(view, "/compact");
  await settle();
  const sealed = echoes(store, "ticket:T1")[2];
  assert.deepEqual(sealed?.kind === "compact" && [sealed.phase, sealed.tone, sealed.said], ["done", "error", "모델이 없는 대화(끝난 Ticket)는 압축할 수 없습니다"]);
});

test("/compact refused as busy keeps following, with its Stop, while the other request's summary waits to be applied (#303)", async () => {
  const other = { requestId: "other", state: "running", startedAt: 1_000, tokensBefore: 500_000 };
  // The other request's task ended and nothing runs, but its summary is not placed yet: the request is still running.
  let status: object = { tokens: 500_000, running: [], last: other };
  const { actions, store, timers } = harness((call) => {
    if (call.path === "/api/compaction") return { status: 200, body: { result: "busy", running: [] } };
    if (call.path === "/api/compaction?conversation=main") return { status: 200, body: status };
    if (call.path === "/api/health") return { status: 200, body: { entries: [] } };
    return undefined;
  });
  await actions.send(MAIN, "/compact");
  await settle();
  const [pending] = echoes(store, "main");
  assert.equal(pending?.kind === "compact" && pending.phase, "busy", "still busy: the other request has not ended");
  assert.equal(timers.length, 1, "and read again");
  assert.ok(pending?.kind === "compact" && pending.phase === "busy", "its Stop shows while it is busy");
  status = { tokens: 40_000, running: [], last: { ...other, state: "compacted", endedAt: 3_000, tokensAfter: 40_000 } };
  timers.shift()?.();
  await settle();
  const [ended] = echoes(store, "main");
  assert.deepEqual(ended?.kind === "compact" && [ended.phase, ended.said], ["done", "진행 중이던 압축이 끝났습니다. 다시 압축하려면 /compact를 입력하세요"]);
  assert.equal(timers.length, 0);
});

test("Stop on a busy /compact line while the other request's summary waits withdraws it, and the old loop ends (#303)", async () => {
  const other = { requestId: "other", state: "running", startedAt: 1_000, tokensBefore: 500_000 };
  const { actions, store, calls, timers } = harness((call) => {
    if (call.path === "/api/compaction") return { status: 200, body: { result: "busy", running: [] } };
    if (call.path === "/api/compaction?conversation=main") return { status: 200, body: { tokens: 500_000, running: [], last: other } };
    if (call.path === "/api/compaction/abort") return { status: 200, body: { aborted: 1, blocking: 0, last: { ...other, state: "aborted" } } };
    if (call.path === "/api/health") return { status: 200, body: { entries: [] } };
    return undefined;
  });
  await actions.send(MAIN, "/compact");
  await settle();
  await actions.stopCompaction(MAIN, echoes(store, "main")[0]?.id ?? "");
  assert.deepEqual(calls.find((call) => call.path === "/api/compaction/abort")?.body, { conversation: "main" });
  const [line] = echoes(store, "main");
  assert.deepEqual(line?.kind === "compact" && [line.phase, line.said], ["done", "압축을 중단했습니다"]);
  for (const fire of timers.splice(0)) fire();
  await settle();
  assert.equal(timers.length, 0, "the loop from before the Stop reads nothing more");
});

test("/compact that a Stop cannot abort (a model request waits for it) keeps running, says why, and still ends with its result", async () => {
  const request = { requestId: "m-1", state: "running", startedAt: 1_000, tokensBefore: 300_000 };
  let last: object = request;
  const { actions, store, timers } = harness((call) => {
    if (call.path === "/api/compaction?conversation=main") return { status: 200, body: { tokens: 300_000, running: [{}], last } };
    if (call.path === "/api/compaction") return { status: 200, body: { result: "started", compaction: request } };
    if (call.path === "/api/compaction/abort") return { status: 200, body: { aborted: 0, blocking: 1 } };
    if (call.path === "/api/health") return { status: 200, body: { entries: [] } };
    return undefined;
  });
  await actions.send(MAIN, "/compact");
  await settle();
  assert.equal(timers.length, 1, "the first loop waits for its next read");
  await actions.stopCompaction(MAIN, echoes(store, "main")[0]?.id ?? "");
  await settle();
  const [held] = echoes(store, "main");
  assert.deepEqual(held?.kind === "compact" && [held.phase, held.notice], ["running", "응답이 기다리는 압축이라 중단하지 않았습니다. 대화를 중지하면 함께 멈춥니다"]);
  assert.equal(timers.length, 2, "the first loop's timer, and the loop the Stop started");
  timers.shift()?.();
  await settle();
  assert.equal(timers.length, 1, "the first loop, taken over by the Stop, reads nothing and ends: one loop follows the line");
  last = { ...request, state: "compacted", endedAt: 2_000, tokensAfter: 30_000 };
  timers.shift()?.();
  await settle();
  assert.equal(timers.length, 0);
  const [ended] = echoes(store, "main");
  assert.deepEqual(ended?.kind === "compact" && [ended.phase, ended.said], ["done", "압축했습니다: 300,000 토큰 → 30,000 토큰, 1.0초"]);
});

test("a Stop that reaches a later request (this one had ended between reads) says so instead of claiming this one stopped", async () => {
  const request = { requestId: "m-1", state: "running", startedAt: 1_000, tokensBefore: 300_000 };
  const { actions, store } = harness((call) => {
    if (call.path === "/api/compaction?conversation=main") return { status: 200, body: { tokens: 300_000, running: [{}], last: request } };
    if (call.path === "/api/compaction") return { status: 200, body: { result: "started", compaction: request } };
    if (call.path === "/api/compaction/abort") return { status: 200, body: { aborted: 1, blocking: 0, last: { requestId: "other", state: "aborted", startedAt: 2_000, tokensBefore: 1 } } };
    return undefined;
  });
  await actions.send(MAIN, "/compact");
  await settle();
  await actions.stopCompaction(MAIN, echoes(store, "main")[0]?.id ?? "");
  const [line] = echoes(store, "main");
  assert.deepEqual(line?.kind === "compact" && [line.phase, line.said], ["done", "이 압축은 끝났고, 그 뒤 다른 곳에서 시작된 압축을 중단했습니다"]);
});

test("/compact whose request fails says why on its line; a failed read keeps following and clears once a read succeeds; a failed Stop keeps the line", async () => {
  const request = { requestId: "m-1", state: "running", startedAt: 1_000, tokensBefore: 300_000 };
  type Answer = { status: number; body: unknown };
  const down: Answer = { status: 503, body: { message: "Pivot is not open" } };
  let post = down;
  let read = down;
  let abort = down;
  const { actions, store, timers } = harness((call) => {
    if (call.path === "/api/compaction") return post;
    if (call.path === "/api/compaction?conversation=main") return read;
    if (call.path === "/api/compaction/abort") return abort;
    if (call.path === "/api/health") return { status: 200, body: { entries: [] } };
    return undefined;
  });
  const line = (index: number) => {
    const echo = echoes(store, "main")[index];
    return echo?.kind === "compact" ? { phase: echo.phase, said: echo.said, tone: echo.tone, error: echo.error } : undefined;
  };
  await actions.send(MAIN, "/compact");
  await settle();
  assert.deepEqual(line(0), { phase: "done", said: "압축을 요청하지 못했습니다: Pivot is not open", tone: "error", error: undefined });
  assert.equal(timers.length, 0, "a request that never started is not followed");

  post = { status: 200, body: { result: "started", compaction: request } };
  await actions.send(MAIN, "/compact");
  await settle();
  assert.deepEqual(line(1), { phase: "running", said: undefined, tone: undefined, error: "Pivot is not open" }, "a failed read says so and the line keeps running");
  assert.equal(timers.length, 1, "and reads again");

  read = { status: 200, body: { tokens: 300_000, running: [{}], last: request } };
  abort = { status: 503, body: { message: "abort refused" } };
  await actions.stopCompaction(MAIN, echoes(store, "main")[1]?.id ?? "");
  await settle();
  const stopped = echoes(store, "main")[1];
  assert.deepEqual(stopped?.kind === "compact" && [stopped.phase, stopped.error, stopped.notice], ["running", undefined, "중단하지 못했습니다: abort refused"], "a failed Stop leaves it running, and the read after it does not wipe why");

  read = { status: 200, body: { tokens: 30_000, running: [], last: { ...request, state: "compacted", endedAt: 3_000, tokensAfter: 30_000 } } };
  abort = { status: 200, body: { aborted: 0, blocking: 0 } };
  while (timers.length > 0) {
    timers.shift()?.();
    await settle();
  }
  assert.deepEqual(line(1), { phase: "done", said: "압축했습니다: 300,000 토큰 → 30,000 토큰, 2.0초", tone: "ok", error: undefined });
});

const compactRequest = (requestId: string, state: CompactionRequest["state"], tokensBefore: number): CompactionRequest => ({ requestId, state, startedAt: 1000, tokensBefore });
const compactStates = fc.constantFrom<CompactionRequest["state"]>("running", "compacted", "nothing", "aborted", "failed");
const compactLine = (store: Store) => {
  const line = echoes(store, "main")[0];
  assert.ok(line?.kind === "compact");
  return line;
};
const compactRead = (body: unknown): Answer => ({ status: 200, body });
const compactionProperty = { seed: 3109, numRuns: 100 };

test("e21981ef: a busy compaction waits for both tasks and summary placement", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 3 }), fc.option(compactStates, { nil: undefined }), async (count, state) => {
    let status: CompactionStatus = { tokens: 1000, running: Array.from({ length: count }, () => ({ trigger: "manual", blocking: false, attempt: 1 })), ...(state === undefined ? {} : { last: compactRequest("other", state, 1000) }) };
    const { actions, store, timers } = harness((call) => {
      if (call.path === "/api/compaction") return compactRead({ result: "busy", running: status.running });
      if (call.path === "/api/compaction?conversation=main") return compactRead(status);
      return undefined;
    });
    await actions.send(MAIN, "/compact");
    await settle();
    const stillBusy = count > 0 || state === "running";
    assert.equal(compactLine(store).phase, stillBusy ? "busy" : "done");
    if (stillBusy) {
      status = { ...status, running: [], last: compactRequest("other", "compacted", 1000) };
      timers.shift()?.();
      await settle();
    }
    assert.equal(compactLine(store).phase, "done");
    assert.equal(timers.length, 0);
  }), compactionProperty);
});

test("250f91de b67432f3: a running compaction follows its own identity until settlement or supersession", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom("empty", "no-last", "running"), { maxLength: 5 }), fc.boolean(), compactStates, fc.integer({ min: 1, max: 100_000 }), async (prefix, newer, state, tokens) => {
    const mine = compactRequest("mine", "running", 200_000);
    const last = compactRequest(newer ? "newer" : "mine", newer || state !== "running" ? state : "compacted", tokens);
    const status = (request?: CompactionRequest): CompactionStatus => ({ tokens, running: [], ...(request === undefined ? {} : { last: request }) });
    const reads = [...prefix.map((step) => step === "empty" ? null : status(step === "running" ? mine : undefined)), status(last)];
    const { actions, store, timers } = harness((call) => {
      if (call.path === "/api/compaction") return compactRead({ result: "started", compaction: mine });
      if (call.path === "/api/compaction?conversation=main") return compactRead(reads.shift());
      return undefined;
    });
    await actions.send(MAIN, "/compact");
    await settle();
    for (const _ of prefix) {
      assert.equal(compactLine(store).phase, "running");
      assert.equal(compactLine(store).last?.requestId, "mine");
      assert.equal(timers.length, 1);
      timers.shift()?.();
      await settle();
    }
    const line = compactLine(store);
    assert.equal(line.phase, "done");
    assert.equal(line.last?.requestId, "mine");
    if (newer) assert.equal(line.said, "압축이 끝났고, 그 뒤 다른 곳에서 새 압축이 시작됐습니다");
    else assert.deepEqual(line.last, last);
    assert.equal(timers.length, 0);
  }), compactionProperty);
});

test("aaae1388 c8336175 fad32fe8: Stop owns the line across delayed reads and reports its actual outcome", async () => {
  const stopOutcome = fc.constantFrom("failed", "blocked", "nothing", "aborted", "mixed");
  const readOrder = fc.constantFrom("timer pending", "during Stop", "after Stop");
  await fc.assert(fc.asyncProperty(fc.boolean(), stopOutcome, fc.constantFrom("same", "later", "missing"), readOrder, fc.boolean(), fc.integer({ min: 1, max: 4 }), async (busy, outcome, identity, order, staleFailure, readsAfter) => {
    const mine = compactRequest("mine", "running", 1000);
    const status = compactRead({ tokens: 1000, running: [], last: mine });
    const stale = staleFailure ? { status: 503, body: { message: "stale read" } } : compactRead({ tokens: 1, running: [], last: compactRequest("mine", "compacted", 1) });
    const oldRead = Promise.withResolvers<Answer>();
    const stop = Promise.withResolvers<Answer>();
    let reads = 0;
    const { actions, store, timers } = harness((call) => {
      if (call.path === "/api/compaction") return compactRead(busy ? { result: "busy", running: [] } : { result: "started", compaction: mine });
      if (call.path === "/api/compaction?conversation=main") return ++reads === 2 ? oldRead.promise : status;
      if (call.path === "/api/compaction/abort") return stop.promise;
      return undefined;
    });
    await actions.send(MAIN, "/compact");
    await settle();
    if (order !== "timer pending") timers.shift()?.();
    const stopping = actions.stopCompaction(MAIN, compactLine(store).id);
    if (order === "during Stop") {
      oldRead.resolve(stale);
      await settle();
      assert.equal(compactLine(store).error, undefined);
    }
    assert.equal(compactLine(store).phase, "stopping");
    const aborted = outcome === "aborted" || outcome === "mixed";
    const last = identity === "missing" ? undefined : compactRequest(identity === "same" ? "mine" : "later", aborted ? "aborted" : "running", 1000);
    stop.resolve(outcome === "failed" ? { status: 503, body: { message: "abort refused" } } : compactRead({ aborted: aborted ? 1 : 0, blocking: outcome === "blocked" || outcome === "mixed" ? 1 : 0, last }));
    if (order === "timer pending") oldRead.resolve(status);
    await stopping;
    await settle();
    if (order === "after Stop") {
      oldRead.resolve(stale);
      await settle();
    }
    if (aborted) {
      assert.equal(compactLine(store).phase, "done");
      assert.equal(compactLine(store).said, !busy && identity === "later" ? "이 압축은 끝났고, 그 뒤 다른 곳에서 시작된 압축을 중단했습니다" : "압축을 중단했습니다");
      const before = reads;
      for (const fire of timers.splice(0)) fire();
      await settle();
      assert.equal(reads, before, "a finished line does not poll again");
    } else {
      const expected = outcome === "failed" ? "중단하지 못했습니다: abort refused" : outcome === "blocked" ? "응답이 기다리는 압축이라 중단하지 않았습니다. 대화를 중지하면 함께 멈춥니다" : undefined;
      for (let i = 0; i < readsAfter; i++) {
        assert.equal(compactLine(store).phase, busy ? "busy" : "running");
        assert.equal(compactLine(store).notice, expected);
        assert.equal(compactLine(store).error, undefined);
        const before = reads;
        for (const fire of timers.splice(0)) fire();
        await settle();
        assert.equal(reads, before + 1, "only the current follow reads again");
      }
    }
  }), compactionProperty);
});

test("/compact in Main and in a Ticket at once: each line follows its own conversation and stays in its own transcript", async () => {
  const mainRequest = { requestId: "m-1", state: "running", startedAt: 1_000, tokensBefore: 800_000 };
  const ticketRequest = { requestId: "m-1", state: "running", startedAt: 1_000, tokensBefore: 200_000 };
  let ticketDone = false;
  const { actions, store, calls, timers } = harness((call) => {
    if (call.path === "/api/compaction") return { status: 200, body: { result: "started", compaction: (call.body as { conversation: string }).conversation === "main" ? mainRequest : ticketRequest } };
    if (call.path === "/api/compaction?conversation=main") return { status: 200, body: { tokens: 800_000, running: [{}], last: mainRequest } };
    if (call.path === "/api/compaction?conversation=T1") {
      const last = ticketDone ? { ...ticketRequest, state: "compacted", endedAt: 2_000, tokensAfter: 20_000 } : ticketRequest;
      return { status: 200, body: { tokens: 20_000, running: ticketDone ? [] : [{}], last } };
    }
    if (call.path === "/api/health") return { status: 200, body: { entries: [] } };
    return undefined;
  });
  await actions.send(MAIN, "/compact keep the invoice");
  await actions.send(ticket("T1"), "/compact");
  await settle();
  assert.deepEqual(
    calls.filter((call) => call.path === "/api/compaction").map((call) => call.body),
    [{ conversation: "main", requestId: "m-1", instructions: "keep the invoice" }, { conversation: "T1", requestId: "m-1" }],
  );
  assert.deepEqual([echoes(store, "main").length, echoes(store, "ticket:T1").length], [1, 1], "one line in each transcript");
  ticketDone = true;
  for (const fire of timers.splice(0)) fire();
  await settle();
  const [mainLine] = echoes(store, "main");
  const [ticketLine] = echoes(store, "ticket:T1");
  assert.deepEqual(ticketLine?.kind === "compact" && [ticketLine.phase, ticketLine.said], ["done", "압축했습니다: 200,000 토큰 → 20,000 토큰, 1.0초"]);
  assert.deepEqual(mainLine?.kind === "compact" && mainLine.phase, "running", "Main's line is not ended by the Ticket's result");
  assert.equal(timers.length, 1, "only Main is still read");
});

test("a running /compact keeps its line however many commands follow it; ended lines go first", async () => {
  const request = { requestId: "m-1", state: "running", startedAt: 1_000, tokensBefore: 300_000 };
  const { actions, store } = harness((call) => {
    if (call.path === "/api/compaction?conversation=main") return { status: 200, body: { tokens: 300_000, running: [{}], last: request } };
    if (call.path === "/api/compaction") return { status: 200, body: { result: "started", compaction: request } };
    return undefined;
  });
  await actions.send(MAIN, "/compact");
  await settle();
  for (let count = 0; count < 25; count += 1) await actions.send(MAIN, "/help");
  const kept = echoes(store, "main");
  assert.equal(kept.length, 20);
  assert.deepEqual(kept[0]?.kind === "compact" && kept[0].phase, "running");
});

test("/help writes the list after the newest row; an unknown name stays in the draft with an error; a path is a message", async () => {
  const { actions, store, calls, stored } = harness((call) => (call.path.startsWith("/api/history") ? { status: 200, body: { items: [{ id: "1", at: 1, kind: "assistant", text: "a" }], next: undefined } } : undefined));
  const release = actions.watch(MAIN);
  await settle();
  assert.equal(await actions.send(MAIN, "/help"), true);
  assert.deepEqual(echoes(store, "main").map((echo) => [echo.kind, echo.after]), [["help", "1"]]);

  actions.setDraft(MAIN, "/compat");
  assert.equal(await actions.send(MAIN, "/compat"), false);
  assert.match(store.state.errors.get("main") ?? "", /알 수 없는 명령입니다: \/compat/);
  assert.equal(stored.size, 1, "the draft is kept to fix");
  assert.deepEqual(posted(calls), [], "neither reached anyone");

  assert.equal(await actions.send(MAIN, "/tmp/notes.md 읽어줘"), true);
  assert.deepEqual(calls.find((call) => call.path === "/api/say")?.body, { text: "/tmp/notes.md 읽어줘", clientMessageId: "m-1" });
  release();
});

const CATALOGUE = [
  { provider: "anthropic", model: "claude-opus-5-5", contextWindow: 1_000_000, thinkingLevels: ["off", "low", "high"], cost: { input: 5, output: 25 } },
  { provider: "openai", model: "gpt-6", contextWindow: 400_000, thinkingLevels: ["off"], cost: { input: 1, output: 8 } },
];

function agentHarness() {
  return harness((call) => {
    if (call.path.startsWith("/api/agents")) return { status: 200, body: { settings: { model: { provider: "anthropic", model: "claude-opus-5-5" }, thinkingLevel: "low" }, catalogue: { items: CATALOGUE } } };
    if (call.path === "/api/agent") return { status: 200, body: { model: { provider: "openai", model: "gpt-6" }, thinkingLevel: "off" } };
    return undefined;
  });
}

test("/model and /thinking with no words open their pickers; with a name or a level they change it; a wrong one says what there is", async () => {
  const { actions, store, calls } = agentHarness();
  await actions.loadAgent(MAIN);
  await actions.send(MAIN, "/model");
  assert.deepEqual(store.state.openPicker, { key: "main", which: "model" });
  await actions.send(MAIN, "/thinking");
  assert.deepEqual(store.state.openPicker, { key: "main", which: "thinking" });

  await actions.send(MAIN, "/thinking high");
  await settle();
  await actions.send(MAIN, "/model gpt-6");
  await settle();
  assert.deepEqual(calls.filter((call) => call.path === "/api/models").map((call) => call.body), [
    { role: "main", thinkingLevel: "high" },
    { role: "main", model: { provider: "openai", model: "gpt-6" } },
  ]);
  assert.equal(store.state.openPicker, undefined, "a change closes the picker");

  await actions.send(MAIN, "/thinking 매우 높음");
  assert.equal(store.state.errors.get("main"), "이 모델의 사고 수준: off, low, high");
  await actions.send(MAIN, "/model gemini");
  assert.equal(store.state.errors.get("main"), "모델을 찾지 못했습니다: gemini");
  assert.ok(!calls.some((call) => call.path === "/api/say"), "no command was sent to Main");
});

test("/model before the conversation's models were read says so, and opens nothing", async () => {
  const { actions, store } = agentHarness();
  await actions.send(ticket("T1"), "/model");
  assert.equal(store.state.errors.get("ticket:T1"), "이 대화의 모델 목록을 아직 읽지 못했습니다");
  assert.equal(store.state.openPicker, undefined);
});

test("/copy puts the newest answer on the clipboard, never sending it; with no answer, or no clipboard, it says why", async () => {
  const copied: string[] = [];
  let refuse = false;
  const { store, client } = harness((call) => (call.path.startsWith("/api/history") ? { status: 200, body: { items: [{ id: "1", at: 1, kind: "assistant", text: "first" }, { id: "2", at: 2, kind: "user", text: "q" }, { id: "3", at: 3, kind: "assistant", text: "**the answer**" }], next: undefined } } : undefined));
  const actions = createActions({ store, client, storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }, setTimeout: () => undefined, randomId: () => "m-1", copy: async (text) => {
    if (refuse) throw new Error("denied");
    copied.push(text);
  } });
  await actions.send(MAIN, "/copy");
  assert.equal(store.state.errors.get("main"), "복사할 답이 아직 없습니다");
  const release = actions.watch(MAIN);
  await settle();
  await actions.send(MAIN, "/copy");
  await settle();
  assert.deepEqual(copied, ["**the answer**"], "the newest answer, as written");
  assert.equal(store.state.status, "마지막 답을 복사했습니다");
  refuse = true;
  await actions.send(MAIN, "/copy");
  await settle();
  assert.equal(store.state.errors.get("main"), "복사하지 못했습니다: denied");
  release();
});

test("/session writes what the page read of the conversation, then its size as the host counts it", async () => {
  const usage = (input: number, output: number, cost: number) => ({ input, output, cacheRead: 1_000, cacheWrite: 10, totalTokens: 0, cost });
  const { actions, store, calls } = harness((call) => {
    if (call.path.startsWith("/api/history")) {
      const items = [
        { id: "1", at: 1, kind: "trigger", text: "hi" },
        { id: "2", at: 2, kind: "tool_call", tool: "read", callId: "c" },
        { id: "3", at: 3, kind: "assistant", text: "a", usage: usage(100, 20, 0.5) },
        { id: "4", at: 4, kind: "user", text: "more" },
        { id: "5", at: 5, kind: "assistant", text: "b", usage: usage(200, 30, 0.25) },
      ];
      return { status: 200, body: { items, next: "0" } };
    }
    if (call.path.startsWith("/api/agents")) return { status: 200, body: { settings: { model: { provider: "anthropic", model: "claude-opus-5-5" }, thinkingLevel: "high" }, catalogue: { items: CATALOGUE } } };
    if (call.path === "/api/compaction?conversation=main") return { status: 200, body: { tokens: 250_000, running: [] } };
    return undefined;
  });
  await actions.loadAgent(MAIN);
  const release = actions.watch(MAIN);
  await settle();
  await actions.send(MAIN, "/session");
  const [first] = echoes(store, "main");
  assert.equal(first?.kind === "session" && first.tokens, undefined, "the size is read after the line is written");
  await settle();
  const [line] = echoes(store, "main");
  assert.ok(line?.kind === "session");
  assert.deepEqual(
    { who: line.who, model: line.model, thinking: line.thinkingLevel, messages: line.messages, usage: line.usage, partial: line.partial, tokens: line.tokens, window: line.contextWindow },
    { who: "Main", model: "anthropic/claude-opus-5-5", thinking: "high", messages: { user: 2, assistant: 2, tools: 1 }, usage: { input: 300, output: 50, cacheRead: 2_000, cacheWrite: 20, cost: 0.75 }, partial: true, tokens: 250_000, window: 1_000_000 },
  );
  assert.deepEqual(posted(calls), [], "nothing was sent");
  release();
});

test("/session whose size read fails says so instead of reading forever", async () => {
  const { actions, store } = harness((call) => (call.path.startsWith("/api/compaction?") ? { status: 503, body: { message: "Pivot is not open" } } : undefined));
  await actions.send(MAIN, "/session");
  await settle();
  const [line] = echoes(store, "main");
  assert.deepEqual(line?.kind === "session" && [line.tokens, line.sizeError], [undefined, "Pivot is not open"]);
});

test("/clear asks the host to start Main's session over: nothing is sent, and the answer says whether it landed or waits", async () => {
  let answer: { result: "cleared" | "queued" } = { result: "cleared" };
  const { actions, store, calls, stored } = harness((call) => (call.path === "/api/clear" ? { status: 200, body: answer } : undefined));
  actions.setDraft(MAIN, "/clear");
  assert.equal(await actions.send(MAIN, "/clear"), true);
  await settle();
  assert.deepEqual(posted(calls), ["/api/clear"], "the command reaches the host, never Main as a message");
  assert.deepEqual(calls.find((call) => call.path === "/api/clear")?.body, { requestId: "m-1" });
  assert.equal(stored.size, 0, "the draft empties as a sent one does");
  assert.equal(store.state.status, "세션을 초기화했습니다");

  answer = { result: "queued" };
  await actions.send(MAIN, "/clear");
  await settle();
  assert.equal(store.state.status, "Main이 작업 중이라 다음 단계에서 세션을 초기화합니다", "a queued clear says when it lands");
});

test("/clear is Main's only: in a Ticket's composer it says so and asks the host for nothing", async () => {
  const { actions, store, calls } = harness();
  await actions.send(ticket("T1"), "/clear");
  await settle();
  assert.deepEqual(posted(calls), [], "no request, and nothing sent to the Executor");
  assert.match(store.state.errors.get("ticket:T1") ?? "", /\/clear는 Main 보기에서만/);
  assert.equal(store.state.status, "", "no confirmation for something that did not happen");
});

test("an Inbox snapshot the page asked for first cannot put back the marks a newer one installed", async () => {
  // Two reads in flight: the host answered the second one from newer state. Whichever answer lands last, the marks the
  // page draws are the newest the host produced, so a handled Report never reappears as waiting (#405).
  const pending: ((answer: Answer) => void)[] = [];
  const route: Route = (call) => {
    if (call.path !== "/api/inbox") return undefined;
    return new Promise<Answer>((resolve) => pending.push(resolve));
  };
  const { actions, store } = harness(route);
  const older = actions.refreshInbox();
  const newer = actions.refreshInbox();
  assert.equal(pending.length, 2, "both reads are on the wire");
  pending[1]!({ status: 200, body: { marks: { T1: { seen: null, handled: { seq: 7, receivedAt: 500, state: "ready", text: "done", at: 501, how: "read" }, aside: [] } }, asOf: 2_000 } });
  await newer;
  assert.equal(store.state.inbox.marks.T1?.handled?.seq, 7, "the newer answer is installed");
  pending[0]!({ status: 200, body: { marks: {}, asOf: 1_000 } });
  await older;
  assert.equal(store.state.inbox.marks.T1?.handled?.seq, 7, "the older answer arriving late changes nothing");
  assert.equal(store.state.inbox.asOf, 2_000, "and it does not roll the snapshot's own clock back");
});

test("a write's answer and a read's answer keep the newest snapshot, whichever lands last", async () => {
  const pending: ((answer: Answer) => void)[] = [];
  const route: Route = (call) => {
    if (!call.path.startsWith("/api/inbox")) return undefined;
    return new Promise<Answer>((resolve) => pending.push(resolve));
  };
  const { actions, store } = harness(route);
  // The read went out first, so the host produced it before the write it will be answered after.
  const read = actions.refreshInbox();
  actions.unreadReport("T1");
  assert.equal(pending.length, 2, "the read and the write are both on the wire");
  pending[1]!({ status: 200, body: { marks: { T1: { seen: null, handled: null, aside: [] } }, asOf: 3_000 } });
  await settle();
  pending[0]!({ status: 200, body: { marks: {}, asOf: 1_000 } });
  await read;
  assert.deepEqual(Object.keys(store.state.inbox.marks), ["T1"], "the older read does not erase the write's mark");
});

test("an older whole read leaves a one-mark write's answer standing", async () => {
  const pending: ((answer: Answer) => void)[] = [];
  const route: Route = (call) => {
    if (!call.path.startsWith("/api/inbox")) return undefined;
    return new Promise<Answer>((resolve) => pending.push(resolve));
  };
  const { actions, store } = harness(route);
  const read = actions.refreshInbox();
  actions.unreadReport("T1");
  assert.equal(pending.length, 2, "the read and the write are both on the wire");
  // The write answers the one mark it left, which the read that follows never listed.
  pending[1]!({ status: 200, body: { mark: { seen: null, handled: null, aside: ["q1"] }, asOf: 3_000 } });
  await settle();
  pending[0]!({ status: 200, body: { marks: {}, asOf: 1_000 } });
  await read;
  assert.deepEqual(store.state.inbox.marks.T1?.aside, ["q1"], "the older read does not erase the write's mark");
});

test("an answer that is older than the marks still clears a failed Inbox read", async () => {
  const pending: ((answer: Answer) => void)[] = [];
  let fail = true;
  const route: Route = (call) => {
    if (call.path !== "/api/inbox") return undefined;
    return fail ? { status: 500, body: {} } : new Promise<Answer>((resolve) => pending.push(resolve));
  };
  const { actions, store } = harness(route);
  await actions.refreshInbox();
  assert.equal(store.state.inboxRead.failed, true, "a refused read says so");
  // The marks the page holds came from a later moment on the host than the answer now arriving.
  store.state.inbox = { marks: { T1: { seen: null, handled: null, aside: [] } }, asOf: 2_000 };
  fail = false;
  const read = actions.refreshInbox();
  pending[0]!({ status: 200, body: { marks: {}, asOf: 1_000 } });
  await read;
  assert.equal(store.state.inboxRead.failed, false, "the host answered, so the read did not fail");
  assert.deepEqual(Object.keys(store.state.inbox.marks), ["T1"], "and the older answer still does not roll the marks back");
});

// ---- the reconnect fills what it missed, not only the newest page -------------------------------------------

test("a reconnect after more than one history page of new entries fills the gap instead of hiding it", async () => {
  const page = (high: number, low: number, next?: string) => ({
    status: 200,
    body: { items: Array.from({ length: high - low + 1 }, (_, index) => ({ id: String(high - index), at: high - index, kind: "system", text: `entry ${high - index}` })), ...(next === undefined ? {} : { next }) },
  });
  // Before the disconnect the page holds 100..81; Main then acquires 40 entries, so the newest page on the way back is
  // 140..121 and the one below it 120..101, which is the range no cursor of the page pointed at.
  let reconnected = false;
  const { store, actions, timers } = harness((call) => {
    if (!call.path.startsWith("/api/history")) return undefined;
    const before = /[?&]before=(\d+)/.exec(call.path)?.[1];
    if (!reconnected) return page(100, 81, "81");
    if (before === undefined) return page(140, 121, "121");
    if (before === "121") return page(120, 101, "101");
    return page(100, 81, "81");
  });
  const release = actions.watch(MAIN);
  await setImmediate();
  const ids = () => [...(store.state.conversations.get("main")?.entries.keys() ?? [])].map(Number).sort((a, b) => a - b);
  assert.deepEqual(ids(), Array.from({ length: 20 }, (_, index) => 81 + index));

  reconnected = true;
  FakeEventSource.streams.open[0]!.onerror?.();
  timers.shift()!();
  await setImmediate();
  assert.deepEqual(ids(), Array.from({ length: 60 }, (_, index) => 81 + index), "every entry from 101 to 140 is in the page");
  assert.equal(store.state.conversations.get("main")?.oldest, "81", "Load older still walks below what the page already held");
  release();
});

test("a gap wider than the reconnect walk stays reachable through Load older, even from a fully read conversation", async () => {
  const page = (high: number, low: number, next?: string) => ({
    status: 200,
    body: { items: Array.from({ length: high - low + 1 }, (_, index) => ({ id: String(high - index), at: high - index, kind: "system", text: `entry ${high - index}` })), ...(next === undefined ? {} : { next }) },
  });
  // The conversation was read to its beginning before the disconnect, so it is whole; then 600 entries arrived.
  let reconnected = false;
  const { store, actions, timers } = harness((call) => {
    if (!call.path.startsWith("/api/history")) return undefined;
    const before = /[?&]before=(\d+)/.exec(call.path)?.[1];
    if (!reconnected) return page(20, 1);
    const high = before === undefined ? 620 : Number(before) - 1;
    const low = Math.max(1, high - 19);
    return page(high, low, low > 1 ? String(low) : undefined);
  });
  const release = actions.watch(MAIN);
  await setImmediate();
  const conversation = () => store.state.conversations.get("main")!;
  assert.equal(conversation().exhausted, true, "the page held every entry there was");
  assert.equal(conversation().oldest, undefined);

  reconnected = true;
  FakeEventSource.streams.open[0]!.onerror?.();
  timers.shift()!();
  await setImmediate();
  await setImmediate();
  assert.equal(conversation().exhausted, false, "a page with a gap in it is not a whole conversation");
  assert.equal(conversation().oldest, "601", "the cursor sits at the gap, so the next older read is the one it missed");

  await actions.loadOlder(MAIN);
  const ids = [...conversation().entries.keys()].map(Number);
  assert.ok(ids.includes(600) && ids.includes(581), "Load older reads the entries the walk left behind");
  assert.equal(conversation().oldest, "581");
  release();
});
