// What the page says about its link to Pivot, the Health board and the Ticket list (#148): a word for each state, the
// time it rests on, and the raw error only as a detail. A link that comes back also has to leave the page able to read
// what it missed (#523), which is the state the last test here drives.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createActions } from "../src/state/actions/index.ts";
import { createClient } from "../src/state/client.ts";
import { createStore, initialState, type Store } from "../src/state/store.ts";
import { answerWords, connectionWords, healthSummary, listWords, UNREACHABLE_AFTER } from "../src/state/status.ts";
import type { View } from "../src/state/types.ts";

// A fixed afternoon, and an event a few minutes before it, on the machine's own clock.
const NOW = new Date(2026, 11, 2, 15, 30).getTime();
const AT = new Date(2026, 11, 2, 15, 27).getTime();

test("the connection is live, then reconnecting, then cannot reach Pivot with a Retry, each down state naming the last event", () => {
  const down = { connected: false, lastEventAt: AT, detail: "Failed to fetch" };
  assert.deepEqual(connectionWords({ connected: true, failures: 0, lastEventAt: AT, detail: undefined }, NOW), { state: "live", label: "연결됨", detail: undefined, retry: false });
  assert.deepEqual(connectionWords({ ...down, failures: 1 }, NOW), { state: "reconnecting", label: "다시 연결하는 중 \u00b7 마지막 수신 15:27", detail: "Failed to fetch", retry: false });
  assert.deepEqual(connectionWords({ ...down, failures: UNREACHABLE_AFTER - 1 }, NOW).state, "reconnecting");
  assert.deepEqual(connectionWords({ ...down, failures: UNREACHABLE_AFTER }, NOW), { state: "unreachable", label: "Pivot에 연결할 수 없습니다 \u00b7 마지막 수신 15:27", detail: "Failed to fetch", retry: true });
  assert.equal(connectionWords({ ...down, failures: 1, lastEventAt: undefined }, NOW).label, "다시 연결하는 중", "never heard from: no time to name");
});

test("the raw error never reaches the label", () => {
  for (const failures of [1, UNREACHABLE_AFTER]) {
    assert.doesNotMatch(connectionWords({ connected: false, failures, lastEventAt: AT, detail: "TypeError: Failed to fetch" }, NOW).label, /Failed to fetch/);
  }
});

const entry = (key: string, status: string, detail = "") => ({ key, status, detail, updatedAt: AT });

test("the Health board is one line: all ok, how many need attention, or no entries; the entries not ok come first", () => {
  const ok = [entry("core/a", "ok"), entry("core/b", "ok"), entry("core/c", "ok")];
  assert.deepEqual(healthSummary({ entries: ok, failed: false, readAt: AT }, NOW), { label: "점검 3개 모두 정상", attention: false, entries: ok });
  const mixed = [entry("core/a", "ok"), entry("receipt/r-1234", "degraded", "pending for 2h"), entry("core/b", "ok"), entry("core/c", "down")];
  const summary = healthSummary({ entries: mixed, failed: false, readAt: AT }, NOW);
  assert.equal(summary.label, "점검 4개 중 2개 주의 필요");
  assert.equal(summary.attention, true);
  assert.deepEqual(summary.entries.map((each) => each.key), ["receipt/r-1234", "core/c", "core/a", "core/b"]);
  assert.deepEqual(healthSummary({ entries: [], failed: false, readAt: AT }, NOW), { label: "점검 항목 없음", attention: false, entries: [] });
});

test("a failed read after a good one keeps the last state and says when it was read; before any, it says the read failed", () => {
  const ok = [entry("core/a", "ok")];
  const stale = healthSummary({ entries: ok, failed: true, readAt: AT }, NOW);
  assert.equal(stale.label, "점검 1개 모두 정상 \u00b7 15:27에 읽은 상태");
  assert.deepEqual(stale.entries, ok, "the entries stay");
  assert.equal(healthSummary({ entries: undefined, failed: true, readAt: undefined }, NOW).label, "Health board를 불러오지 못했습니다");
  assert.equal(healthSummary({ entries: undefined, failed: false, readAt: undefined }, NOW).label, "", "nothing read yet: nothing to say");
});

test("the Ticket list says it is stale only when its latest read failed, with the time of the list it shows", () => {
  assert.equal(listWords({ failed: false, readAt: AT }, NOW), undefined);
  assert.equal(listWords({ failed: true, readAt: AT }, NOW), "목록을 새로 읽지 못했습니다 \u00b7 15:27에 읽은 목록");
  assert.equal(listWords({ failed: true, readAt: undefined }, NOW), "목록을 읽지 못했습니다");
});

// ---- what a reconnect leaves behind for Load older (#523) ------------------------------------------------------------

const MAIN: View = { kind: "main" };

interface Call {
  readonly method: string;
  readonly path: string;
}

// A route may answer later (a promise), as a slow server would.
type Answer = { status: number; body: unknown };
type Route = (call: Call) => Answer | undefined | Promise<Answer | undefined>;

class FakeEventSource {
  static open: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.open.push(this);
  }
  close(): void {
    const at = FakeEventSource.open.indexOf(this);
    if (at !== -1) FakeEventSource.open.splice(at, 1);
  }
}

/** The state layer with no DOM: the client answers by route, and a follow's retry waits in `timers` until it is run. */
function harness(route: Route) {
  FakeEventSource.open = [];
  const calls: Call[] = [];
  const timers: (() => void)[] = [];
  const fetch = async (url: URL, init?: { method?: string; body?: string }) => {
    const call: Call = { method: init?.method ?? "GET", path: `${url.pathname}${url.search}` };
    calls.push(call);
    const answer = (await route(call)) ?? { status: 200, body: {} };
    return { ok: answer.status < 400, status: answer.status, json: async () => answer.body, headers: { get: () => null } };
  };
  const client = createClient({ fetch: fetch as never, EventSource: FakeEventSource as never, origin: "http://console.test" });
  const store: Store = createStore(initialState());
  const storage = { getItem: (): string | null => null, setItem: (): void => {}, removeItem: (): void => {} };
  const actions = createActions({ store, client, storage, setTimeout: (fn: () => void) => void timers.push(fn), randomId: () => "m-1" });
  return { store, actions, calls, timers };
}

// Two turns of the event loop: enough for a read, the one after it, and what their answers announce.
const settle = async (): Promise<void> => {
  await setImmediate();
  await setImmediate();
};

test("an older page that lands after a capped reconnect leaves the gap cursor where the reconnect put it", async () => {
  const page = (high: number, low: number, next?: string): Answer => ({
    status: 200,
    body: { items: Array.from({ length: high - low + 1 }, (_, index) => ({ id: String(high - index), at: high - index, kind: "system", text: `entry ${high - index}` })), ...(next === undefined ? {} : { next }) },
  });
  const pending: ((answer: Answer) => void)[] = [];
  // The page holds 40..21 when a person asks for older entries, and that read is held. Then the follow drops and rejoins
  // after 600 entries, more than the 25 pages the walk reads back, so what it saves is the cursor of the gap.
  let reconnected = false;
  const { actions, store, calls, timers } = harness((call) => {
    if (!call.path.startsWith("/api/history")) return undefined;
    const before = /[?&]before=(\d+)/.exec(call.path)?.[1];
    if (!reconnected) return before === undefined ? page(40, 21, "21") : new Promise<Answer>((resolve) => pending.push(resolve));
    const high = before === undefined ? 640 : Number(before) - 1;
    const low = Math.max(1, high - 19);
    return page(high, low, low > 1 ? String(low) : undefined);
  });
  const conversation = () => store.state.conversations.get("main")!;
  const release = actions.watch(MAIN);
  await settle();
  assert.equal(conversation().oldest, "21", "the page is open on the newest entries, and Load older reads below them");

  const older = actions.loadOlder(MAIN);
  await settle();
  reconnected = true;
  FakeEventSource.open[0]!.onerror?.();
  timers.shift()!();
  await settle();
  assert.equal(conversation().exhausted, false, "the walk stopped short of what the page held, so the conversation is not whole");
  assert.equal(conversation().oldest, "621", "the cursor is the gap's: the range between the walk's newest page and the page's entries");

  // The held page lands now, at the beginning of the range the person asked for before the reconnect.
  pending[0]!(page(20, 1));
  await older;
  assert.equal(conversation().exhausted, false, "Load older stays: the gap the reconnect named is still unread");
  assert.equal(conversation().oldest, "621", "the late page does not move the cursor below the gap");
  assert.equal(conversation().entries.has("1"), true, "the entries the late page did bring are kept");

  await actions.loadOlder(MAIN);
  assert.match(calls.at(-1)!.path, /[?&]before=621$/, "the next Load older reads the gap itself");
  release();
});

test("finished answers are said by whose they are and each one's first line, cut at whole characters, one line a batch", () => {
  assert.equal(answerWords("Main", ["\n  The build passes now.\nDetails follow."]), "Main 답변: The build passes now.");
  assert.equal(answerWords("Fix the build", ["가".repeat(150)]), `Fix the build 답변: ${"가".repeat(139)}\u2026`);
  assert.equal(answerWords("Main", ["First answer.", "  ", "Second answer.\nMore."]), "Main 답변 2개: First answer. \u00b7 Second answer.", "an empty step is not an answer");
  assert.equal(answerWords("Main", ["", " \n "]), undefined);
});
