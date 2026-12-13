// A Report's follow-up request keeps the tab it was written from, so another instruction can follow, and gives that tab
// up once the person opens something else: only the tab they left closes, and the view they opened stays. A Report
// nobody sent from, a failed send, the tab they are still on and a pinned tab are left where they are.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createActions } from "../src/state/actions/index.ts";
import { createClient } from "../src/state/client.ts";
import { createStore, initialState, tabsOf, viewKey } from "../src/state/store.ts";
import type { View } from "../src/state/types.ts";

const MAIN: View = { kind: "main" };
const SENT = { status: 200, body: { result: "accepted" } };
const REPORT = { kind: "report", ticketId: "T1", seq: 2 } as const;
const KEY = viewKey(REPORT);
const ticket = (id: string) => ({ kind: "ticket", id }) as const;
const readyTicket = { ticketId: "T1", status: "working", updatedAt: 1, latestReport: { state: "ready" as const, text: "done", receivedAt: 100, seq: 2 } };

type Answer = { status: number; body: unknown } | undefined;

/** The actions over a fresh state, with the server answering `say` the way the test tells it to. */
function consoleOf(say: () => Answer | Promise<Answer> = () => SENT) {
  const stored = new Map<string, string>();
  const handles: string[] = [];
  const history: { id: string; kind: string; triggerRef: string; text: string; at: number }[] = [];
  const client = createClient({
    fetch: (async (url: URL) => {
      if (url.pathname.endsWith("/handle")) handles.push(url.pathname);
      const answer = url.pathname === "/api/withdraw" ? { status: 200, body: { result: "withdrawn" } } : url.pathname === "/api/say"
        ? await say()
        : url.pathname.startsWith("/api/inbox/")
          ? { status: 200, body: { mark: null, asOf: 1 } }
          : url.pathname === "/api/tickets"
            ? { status: 200, body: { items: [readyTicket], counts: {} } }
            : url.pathname === "/api/history"
              ? { status: 200, body: { items: history, next: undefined } }
              : SENT;
      return { ok: (answer?.status ?? 200) < 400, status: answer?.status ?? 200, json: async () => answer?.body, headers: { get: () => null } };
    }) as never,
    EventSource: class {} as never,
    origin: "http://console.test",
  });
  const store = createStore(initialState());
  store.state.tickets = [readyTicket];
  const actions = createActions({
    store,
    client,
    storage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) },
    setTimeout: () => undefined,
    randomId: () => "m-1",
  });
  return { store, actions, stored, handles, history };
}

/** The views one area holds, by key, in their order. */
const keysIn = (state: Parameters<typeof tabsOf>[0], area: "center" | "right") => tabsOf(state, area).map((tab) => viewKey(tab));

/** A held `say`: the test settles the request when it wants the answer to land. */
function heldSay() {
  let release: (answer: Answer) => void = () => undefined;
  const answer = new Promise<Answer>((resolve) => void (release = resolve));
  return { say: () => answer, release: (value: Answer) => release(value) };
}

for (const action of ["cancelPending", "editPending"] as const) {
  test(`${action} leaves a queued follow-up unhandled`, async () => {
    const { actions, handles } = consoleOf(() => ({ status: 200, body: { result: "accepted", inputMode: "queue" } }));
    actions.open(REPORT);
    assert.ok(await actions.send(REPORT, "follow up"));
    assert.ok(await actions[action](MAIN, "m-1"));
    assert.deepEqual(handles, []);
  });
}

test("Main taking the queued reply handles its Report once", async () => {
  const { actions, handles, history } = consoleOf(() => ({ status: 200, body: { result: "accepted", inputMode: "queue" } }));
  actions.open(REPORT);
  assert.ok(await actions.send(REPORT, "follow up"));
  assert.deepEqual(handles, []);
  history.push({ id: "entry", kind: "user", triggerRef: "user:m-1", text: "follow up", at: 101 });
  await actions.loadOlder(MAIN);
  assert.deepEqual(handles, ["/api/inbox/T1/handle"]);
});

test("a follow-up keeps the Report's own tab, and opening another tab closes only the one it left", async () => {
  const { store, actions } = consoleOf();
  actions.open(REPORT);
  assert.equal(await actions.send(REPORT, "1번 지시: 먼저 로그를 봐 주세요"), true);
  assert.equal(store.state.view.kind, "report", "the page stays on the Report it answered from");
  assert.deepEqual(keysIn(store.state, "center"), ["main", KEY], "and nothing else opened or closed");

  // A second instruction follows from the same tab, as Kade sends several in a row.
  assert.equal(await actions.send(REPORT, "2번 지시: 다음은 테스트입니다"), true);
  assert.deepEqual(keysIn(store.state, "center"), ["main", KEY]);

  actions.open(ticket("T2"));
  assert.deepEqual(keysIn(store.state, "center"), ["main", "ticket:T2"], "only the Report the person left is gone");
  const shown = store.state.view;
  assert.equal(viewKey(shown), "ticket:T2", "and the tab they opened is what shows");
});

test("another Report opened from an answered one shows itself, with the answered one gone", async () => {
  const { store, actions } = consoleOf();
  const first = { kind: "report", ticketId: "T1", seq: 2 } as const;
  actions.open(first);
  assert.equal(await actions.send(first, "지시"), true);
  // The Ticket moved on: a newer Report is what the Inbox and a link open now.
  store.state.tickets = [{ ...readyTicket, latestReport: { state: "ready", text: "second", receivedAt: 200, seq: 3 } }];
  actions.open({ kind: "report", ticketId: "T1", seq: 3 });
  assert.deepEqual(keysIn(store.state, "center"), ["main", "report:T1:3"], "the answered Report's tab is the one that closed");
  assert.equal(viewKey(store.state.view), "report:T1:3");
});

test("re-selecting the tab, drawing the Report again and a pinned tab keep it open", async () => {
  const { store, actions } = consoleOf();
  actions.open(REPORT);
  assert.equal(await actions.send(REPORT, "지시"), true);
  actions.open(REPORT);
  assert.ok(keysIn(store.state, "center").includes(KEY), "the same tab selected again is not a departure");
  actions.reportRead(REPORT);
  actions.reportShown("T1");
  await setImmediate();
  assert.ok(keysIn(store.state, "center").includes(KEY), "a redraw of the document closes nothing");

  actions.toggleTabPin(REPORT);
  actions.open(ticket("T2"));
  assert.deepEqual(keysIn(store.state, "center"), [KEY, "main", "ticket:T2"], "a pinned tab is the person's own choice and stays");
});

test("a Report nobody sent from stays open, and a failed send leaves its tab where it is", async () => {
  const untouched = consoleOf();
  untouched.actions.open(REPORT);
  untouched.actions.open(ticket("T2"));
  assert.ok(keysIn(untouched.store.state, "center").includes(KEY), "a Report with no follow-up is closed only by the person");

  const failed = consoleOf(() => ({ status: 503, body: { message: "offline" } }));
  failed.actions.open(REPORT);
  assert.equal(await failed.actions.send(REPORT, "지시"), false);
  failed.actions.open(ticket("T2"));
  assert.deepEqual(keysIn(failed.store.state, "center"), ["main", KEY, "ticket:T2"], "a send that never reached Main claims nothing");
});

test("moving on while the request is out closes the tab when the answer lands, and never the view opened since", async () => {
  const held = heldSay();
  const { store, actions } = consoleOf(() => held.say());
  actions.open(REPORT);
  const sent = actions.send(REPORT, "지시");
  actions.open(ticket("T2"));
  assert.ok(keysIn(store.state, "center").includes(KEY), "the answer has not landed, so its tab is still the person's");
  held.release(SENT);
  assert.equal(await sent, true);
  assert.deepEqual(keysIn(store.state, "center"), ["main", "ticket:T2"], "the tab they left closes once the request is out");
  assert.equal(viewKey(store.state.view), "ticket:T2", "and the view they opened meanwhile is still what shows");

  const lost = heldSay();
  const failing = consoleOf(() => lost.say());
  failing.actions.open(REPORT);
  const inFlight = failing.actions.send(REPORT, "지시");
  failing.actions.open(ticket("T3"));
  lost.release({ status: 503, body: { message: "offline" } });
  assert.equal(await inFlight, false);
  assert.deepEqual(keysIn(failing.store.state, "center"), ["main", KEY, "ticket:T3"], "a request that failed on the way closes nothing");
});

test("확인함 still closes its Report at once, and the mark it carried is forgotten", async () => {
  const { store, actions } = consoleOf();
  store.state.tickets = [readyTicket];
  actions.open(REPORT);
  assert.equal(await actions.send(REPORT, "지시"), true);
  actions.confirmReport(REPORT);
  assert.equal(store.state.view.kind, "main", "Main comes forward, as before");
  assert.deepEqual(keysIn(store.state, "center"), ["main"], "the Report is closed on the press");
  assert.equal(store.state.closeOnLeave.size, 0, "and its mark leaves with it");
  await setImmediate();
});

test("a Report its own area still shows is not closed under another area's tab, and leaves when that area moves on", async () => {
  const { store, actions } = consoleOf();
  actions.open(REPORT, "right");
  actions.open(ticket("T2"), "center");
  assert.equal(await actions.send(REPORT, "지시"), true);
  assert.deepEqual(keysIn(store.state, "right"), [KEY], "a Report still drawn in its area keeps its place");
  assert.equal(viewKey(store.state.view), "ticket:T2", "and the page stays on what the person is working in");

  actions.open(ticket("T3"), "right");
  assert.deepEqual(keysIn(store.state, "right"), ["ticket:T3"], "its own area moving on is what closes it");
  assert.equal(viewKey(store.state.view), "ticket:T3");
});

test("a send that lands after the person pinned the Report keeps its tab", async () => {
  const held = heldSay();
  const { store, actions } = consoleOf(() => held.say());
  actions.open(REPORT);
  actions.toggleTabPin(REPORT);
  const sent = actions.send(REPORT, "지시");
  actions.open(ticket("T2"));
  held.release(SENT);
  assert.equal(await sent, true);
  assert.ok(keysIn(store.state, "center").includes(KEY), "a pinned tab is the person's own choice: a late acknowledgement does not close it");
  assert.equal(viewKey(store.state.view), "ticket:T2", "and the page stays where they went");
});

test("a pane's width, and every other layout change, leaves a Report its own area still shows", async () => {
  const { store, actions } = consoleOf();
  actions.open(REPORT, "right");
  actions.open(ticket("T2"), "center");
  assert.equal(await actions.send(REPORT, "지시"), true);
  actions.setPaneWidth("right", 420);
  assert.deepEqual(keysIn(store.state, "right"), [KEY], "a width change is no departure: the Report its area shows keeps its tab");
  assert.equal(store.state.layout.rightCollapsed, false, "and the area it lives in is still open");

  actions.open(REPORT, "right");
  assert.deepEqual(keysIn(store.state, "right"), [KEY], "re-selecting it closes nothing");
  actions.open(ticket("T4"), "right");
  assert.deepEqual(keysIn(store.state, "right"), ["ticket:T4"], "its own area moving on is still what closes it");
});

test("a draft in another tab survives the cleanup, and is still the one that tab sends", async () => {
  const { store, actions, stored } = consoleOf();
  actions.open(ticket("T2"));
  actions.setDraft(ticket("T2"), "작성 중인 지시");
  actions.open(REPORT);
  assert.equal(await actions.send(REPORT, "지시"), true);
  actions.open(ticket("T2"));
  assert.equal(actions.draftOf(ticket("T2")), "작성 중인 지시", "another tab's draft is untouched");
  assert.ok([...stored.values()].includes("작성 중인 지시"));
  assert.equal(viewKey(store.state.view), "ticket:T2");
});

test("a Report's own unsent draft outlives its tab being closed", async () => {
  const { actions } = consoleOf();
  actions.open(REPORT);
  assert.equal(await actions.send(REPORT, "지시"), true);
  actions.setDraft(REPORT, "아직 보내지 않은 다음 지시");
  actions.open(MAIN);
  assert.equal(actions.draftOf(REPORT), "아직 보내지 않은 다음 지시", "closing the tab keeps what was typed in it");
});
