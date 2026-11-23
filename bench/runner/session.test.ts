// The session runner offline: a real core with a scripted Main and a scripted Executor, no model, no container.
//
//   node --test bench/runner/*.test.ts
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ConversationEntry, PivotEvent } from "@pivot/core";
import { createFakeExecutor, createFakeHostServices, createFakeMessenger } from "@pivot/extension-api/testing";
import { call, deferred, parseTrigger, say, scripted, withPivot, workDirEnv, type Last, type Scripted } from "../../packages/core/test/kit.ts";
import { runSession, SESSION_SOURCE, ticketIdFor, type SessionPivot, type SessionScript, type TurnCounter } from "./session.ts";
import { bridgeCommand, itemOf, pivotExtension } from "./bash-entry.ts";

const OPTIONS = { timeout: 60_000 };
const TURNS_MAX = 200;

interface Court {
  readonly counter: TurnCounter;
  readonly scripts: Scripted;
  // Counts another scripted model (an Executor's) on the same counter, as pivot-run counts every request.
  counted(other: Scripted): Scripted;
}

// The runner's own counter, driven by the scripted Main: one call into the router is one model turn. `beforeTurn` is
// awaited before a request counts, as a tool's run is: Main is mid-run then, with no request in flight.
type Router = (last: Last, index: number) => AssistantMessage | Promise<AssistantMessage>;

function court(source: Router | Scripted, beforeTurn?: (index: number) => Promise<void>): Court {
  let turns = 0;
  let inFlight = 0;
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const inner = typeof source === "function" ? scripted(source) : source;
  const counter: TurnCounter = {
    get turns() {
      return turns;
    },
    get inFlight() {
      return inFlight;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const wrap = (target: Scripted, gate?: (index: number) => Promise<void>): Scripted => {
    let calls = 0;
    return {
      calls: target.calls,
      conversations: target.conversations,
      whenCalls: (count) => target.whenCalls(count),
      factory: async (context, options, state, model) => {
        await gate?.(calls++);
        turns++;
        inFlight++;
        notify();
        try {
          return await target.factory(context, options, state, model);
        } finally {
          inFlight--;
          notify();
        }
      },
    };
  };
  return { counter, scripts: wrap(inner, beforeTurn), counted: (other) => wrap(other) };
}

// Main's side of the script: one Ticket per item message, a follow-up delivered to item one's Ticket, a status
// question answered in text, and a stop of one named Ticket.
function mainRouter(): (last: Last) => AssistantMessage | Promise<AssistantMessage> {
  return (last) => {
    if (last.role === "toolResult") return say("ok");
    const trigger = parseTrigger(last.text);
    if (trigger === undefined) return say("noted");
    const [, triggerId = ""] = trigger.ref.split(":");
    switch (triggerId) {
      case "m1":
      case "s1":
        return call("create_ticket", { triggerRef: trigger.ref, brief: "item one" });
      case "m2":
        return call("create_ticket", { triggerRef: trigger.ref, brief: "item two" });
      case "m3":
        return call("create_ticket", { triggerRef: trigger.ref, brief: "item three" });
      case "m4":
        return call("deliver", { triggerRef: trigger.ref, ticketId: ticketIdFor("m1") });
      case "m5":
        return say("item one is ready; item two failed; item three is blocked");
      case "s2":
        return call("stop_ticket", { ticketId: ticketIdFor("s1") });
      default:
        return say("ok");
    }
  };
}

function eventBus() {
  const listeners = new Set<(event: PivotEvent) => void>();
  return {
    subscribe(listener: (event: PivotEvent) => void) {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
    emit(event: PivotEvent): void {
      for (const listener of [...listeners]) listener(event);
    },
  };
}

// The session's handle over the running core. The kit's own onEvent feeds the same bus the session subscribes to.
function sessionHandle(
  core: {
    receive: SessionPivot["receive"];
    read: SessionPivot["read"];
    entries: SessionPivot["entries"];
    watchEntries: SessionPivot["watchEntries"];
    stop: SessionPivot["stop"];
  },
  bus: ReturnType<typeof eventBus>,
): SessionPivot {
  return {
    receive: (trigger) => core.receive(trigger),
    read: (query) => core.read(query),
    entries: (query) => core.entries(query),
    watchEntries: (input, listener) => core.watchEntries(input, listener),
    events: bus,
    stop: (input) => core.stop(input),
  };
}

// A Main that reads its whole context, as a model does: several jobs can reach it in one run during a burst, and it
// opens one Ticket for every job card it has not opened one for yet.
function everyJobMain(): Scripted {
  const opened = new Set<string>();
  const inner = scripted(() => say("ok"));
  return {
    ...inner,
    factory: async (context, options, state, model) => {
      await inner.factory(context, options, state, model);
      for (const message of context.messages) {
        if (message.role !== "user") continue;
        const text = typeof message.content === "string" ? message.content : message.content.map((part) => ("text" in part ? part.text : "")).join("");
        for (const match of text.matchAll(/\[trigger (\S+)\]/g)) {
          const ref = match[1]!;
          if (opened.has(ref)) continue;
          opened.add(ref);
          return call("create_ticket", { triggerRef: ref, brief: `job ${ref}` });
        }
      }
      return say("ok");
    },
  };
}

const threeItems = (): SessionScript => ({
  items: [
    { id: "one", workDir: "/tmp/bench-item-one" },
    { id: "two", workDir: "/tmp/bench-item-two" },
    { id: "three", workDir: "/tmp/bench-item-three" },
  ],
  messages: [
    { id: "m1", item: "one", thread: "thread-1", text: "do item one", label: "new" },
    { id: "m2", item: "two", thread: "thread-2", text: "do item two", label: "new" },
    { id: "m3", item: "three", thread: "thread-3", text: "do item three", label: "new" },
    // The follow-up is written in item one's own Thread, which exists only after its Ticket opened.
    { id: "m4", item: "one", thread: "item:one", text: "also add the note", label: "deliver", after: { ticketOpened: "one" } },
    { id: "m5", thread: "thread-1", text: "how is it going?", label: "answer", after: { messageHandled: "m4" } },
  ],
});

test("three items, one follow-up and one question end as their Executors did", OPTIONS, async () => {
  const exec = createFakeExecutor({ name: "bench-exec" });
  exec.script(ticketIdFor("m1"), [{ state: "ready", text: "done", evidence: "checked" }]);
  exec.script(ticketIdFor("m2"), [{ state: "failed", text: "cannot: the test contradicts the brief" }]);
  exec.script(ticketIdFor("m3"), [{ state: "blocked", text: "which range should I cover?", question: "which range should I cover?" }]);
  // The follow-up resumes item one's period: a second run that reports ready again.
  exec.script(ticketIdFor("m1"), [{ state: "ready", text: "and the note is in", evidence: "checked" }]);

  const bus = eventBus();
  const { counter, scripts } = court(mainRouter());
  const dir = await mkdtemp(join(tmpdir(), "bench-session-"));
  const eventsPath = join(dir, "events.jsonl");
  try {
    const result = await withPivot(
      {
        main: scripts,
        executor: exec,
        messengerless: true,
        onEvent: bus.emit,
      },
      async ({ core }) => {
        const session = await runSession({ pivot: sessionHandle(core, bus), script: threeItems(), turns: counter, eventsPath, turnLimit: TURNS_MAX });
        await exec.settle();
        return session;
      },
    );

    assert.deepEqual(
      result.items.map((item) => [item.id, item.outcome]),
      [
        ["one", "ready"],
        ["two", "failed"],
        ["three", "blocked"],
      ],
    );
    assert.deepEqual(
      result.messages.map((message) => [message.id, message.action, message.correct]),
      [
        ["m1", "created", true],
        ["m2", "created", true],
        ["m3", "created", true],
        ["m4", "delivered", true],
        ["m5", "answered", true],
      ],
    );
    // A `failed` item is final on its own event, not by the turn limit: the session settled within the limit.
    assert.equal(result.finished, "settled");
    assert.ok(result.turns < TURNS_MAX, `expected fewer than ${TURNS_MAX} turns, saw ${result.turns}`);

    const lines = (await readFile(eventsPath, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { kind: string; message?: string; event?: PivotEvent });
    assert.deepEqual(
      lines.filter((line) => line.kind === "send").map((line) => line.message),
      ["m1", "m2", "m3", "m4", "m5"],
    );
    assert.ok(lines.some((line) => line.event?.kind === "ticket-finished"));
    assert.ok(lines.some((line) => line.event?.kind === "disposition"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a stop message ends its item as stopped", OPTIONS, async () => {
  const exec = createFakeExecutor({ name: "bench-exec" });
  // The Executor never finishes on its own: only the person's stop ends this Ticket.
  exec.script(ticketIdFor("s1"), [], { gate: new Promise<void>(() => {}) });

  const bus = eventBus();
  const { counter, scripts } = court(mainRouter());
  const script: SessionScript = {
    items: [{ id: "one", workDir: "/tmp/bench-item-one" }],
    messages: [
      { id: "s1", item: "one", thread: "thread-1", text: "do item one", label: "new" },
      { id: "s2", item: "one", thread: "thread-1", text: "stop item one", label: "stop", after: { ticketOpened: "one" } },
    ],
  };
  const result = await withPivot(
    {
      main: scripts,
      executor: exec,
      messengerless: true,
      onEvent: bus.emit,
    },
    async ({ core }) => runSession({ pivot: sessionHandle(core, bus), script, turns: counter, turnLimit: TURNS_MAX }),
  );
  assert.deepEqual(result.items.map((item) => [item.id, item.outcome]), [["one", "stopped"]]);
  assert.deepEqual(result.messages.map((message) => [message.id, message.action, message.correct]), [
    ["s1", "created", true],
    ["s2", "stopped", true],
  ]);
  assert.equal(result.finished, "settled");
});

test("the turn limit ends an item that never reports, as deadline", OPTIONS, async () => {
  const exec = createFakeExecutor({ name: "bench-exec" });
  exec.script(ticketIdFor("m1"), [{ state: "failed", text: "no" }]);
  // A gate that never resolves keeps item two's Ticket working with no model request behind it.
  exec.script(ticketIdFor("m2"), [], { gate: new Promise<void>(() => {}) });

  const bus = eventBus();
  const { counter, scripts } = court(mainRouter());
  const script: SessionScript = {
    items: [
      { id: "one", workDir: "/tmp/bench-item-one" },
      { id: "two", workDir: "/tmp/bench-item-two" },
    ],
    messages: [
      { id: "m1", item: "one", thread: "thread-1", text: "do item one", label: "new" },
      { id: "m2", item: "two", thread: "thread-2", text: "do item two", label: "new" },
    ],
  };
  const result = await withPivot(
    {
      main: scripts,
      executor: exec,
      messengerless: true,
      onEvent: bus.emit,
    },
    async ({ core }) => runSession({ pivot: sessionHandle(core, bus), script, turns: counter, turnLimit: 3 }),
  );
  assert.deepEqual(
    result.items.map((item) => [item.id, item.outcome]),
    [
      ["one", "failed"],
      ["two", "deadline"],
    ],
  );
  assert.equal(result.finished, "deadline");
  assert.ok(result.turns >= 3, `the limit was reached, saw ${result.turns}`);
});

// With a channel, Main's reply reaches the session as a receipt. Here Main replies first and opens the Ticket one request
// later, after a gap with no request in flight (a tool running). The session must wait for Main's run to end.
test("a reply sent before the Ticket opens does not end the session early", OPTIONS, async () => {
  const exec = createFakeExecutor({ name: "bench-exec" });
  exec.script(ticketIdFor("r1"), [{ state: "ready", text: "done", evidence: "checked" }]);
  const gap = deferred();
  let triggerRef = "";
  const { counter, scripts } = court(
    (last, index) => {
      const trigger = parseTrigger(last.text);
      if (index === 0 && trigger !== undefined) {
        triggerRef = trigger.ref;
        return call("reply", { threadKey: trigger.thread, text: "looking at it" });
      }
      if (index === 1) return call("create_ticket", { triggerRef, brief: "item one" });
      return say("ok");
    },
    (index) => (index === 1 ? gap.promise : Promise.resolve()),
  );
  const bus = eventBus();
  let replied = false;
  bus.subscribe((event) => {
    if (event.kind === "receipt" && event.result === "sent" && !event.messageId.startsWith("ack:")) replied = true;
  });
  const script: SessionScript = {
    items: [{ id: "one", workDir: "/tmp/bench-item-one" }],
    messages: [{ id: "r1", item: "one", thread: "thread-1", text: "do item one", label: "new" }],
  };
  const result = await withPivot(
    { main: scripts, executor: exec, messenger: createFakeMessenger({ name: SESSION_SOURCE.entry }), onEvent: bus.emit },
    async ({ core }) => {
      const handle = sessionHandle(core, bus);
      // The gap closes only once the session looked at Main's conversation after the reply: a session that settles on
      // the receipt alone never looks, and ends with the item unopened.
      const pivot: SessionPivot = {
        ...handle,
        entries: (query) => {
          if (replied) gap.resolve();
          return handle.entries(query);
        },
      };
      try {
        return await runSession({ pivot, script, turns: counter, turnLimit: TURNS_MAX, answersThroughChannel: true });
      } finally {
        gap.resolve();
      }
    },
  );
  assert.deepEqual(result.items.map((item) => [item.id, item.outcome]), [["one", "ready"]]);
  assert.deepEqual(result.messages.map((message) => [message.id, message.action, message.correct]), [["r1", "created", true]]);
  assert.equal(result.finished, "settled");
});

test("with a channel, a job Main only answers ends as answered", OPTIONS, async () => {
  const exec = createFakeExecutor({ name: "bench-exec" });
  const bus = eventBus();
  const { counter, scripts } = court((last) => {
    const trigger = parseTrigger(last.text);
    return trigger === undefined ? say("ok") : call("reply", { threadKey: trigger.thread, text: "I cannot do that from here." });
  });
  const script: SessionScript = {
    items: [{ id: "one", workDir: "/tmp/bench-item-one" }],
    messages: [{ id: "a1", item: "one", thread: "thread-1", text: "do item one", label: "new" }],
  };
  const result = await withPivot(
    { main: scripts, executor: exec, messenger: createFakeMessenger({ name: SESSION_SOURCE.entry }), onEvent: bus.emit },
    async ({ core }) => runSession({ pivot: sessionHandle(core, bus), script, turns: counter, turnLimit: TURNS_MAX, answersThroughChannel: true }),
  );
  assert.deepEqual(result.items.map((item) => [item.id, item.outcome]), [["one", "answered"]]);
  assert.deepEqual(result.messages.map((message) => [message.id, message.action, message.correct]), [["a1", "answered", false]]);
  assert.equal(result.finished, "settled");
});

// An item's limit is its own budget, counted from its Ticket's opening: when it runs out the runner stops that Ticket
// and the item ends `deadline` for that reason, while another item in the session keeps its own result.
test("an item whose budget runs out is stopped and ends as deadline, cause budget", OPTIONS, async () => {
  const exec = createFakeExecutor({ name: "bench-exec" });
  exec.script(ticketIdFor("m1"), [{ state: "ready", text: "done", evidence: "checked" }]);
  // Item two's Executor never reports: only its budget ends it.
  exec.script(ticketIdFor("m2"), [], { gate: new Promise<void>(() => {}) });
  const bus = eventBus();
  const { counter, scripts } = court(mainRouter());
  const script: SessionScript = {
    items: [
      { id: "one", workDir: "/tmp/bench-item-one", budgetMs: 60_000 },
      // Time is the behaviour under test here: a budget short enough to run out inside the test.
      { id: "two", workDir: "/tmp/bench-item-two", budgetMs: 50 },
    ],
    messages: [
      { id: "m1", item: "one", thread: "thread-1", text: "do item one", label: "new" },
      { id: "m2", item: "two", thread: "thread-2", text: "do item two", label: "new" },
    ],
  };
  const result = await withPivot(
    { main: scripts, executor: exec, messengerless: true, onEvent: bus.emit },
    async ({ core }) => runSession({ pivot: sessionHandle(core, bus), script, turns: counter, turnLimit: TURNS_MAX, wallClockMs: 30_000 }),
  );
  assert.deepEqual(
    result.items.map((item) => [item.id, item.outcome, item.deadlineCause]),
    [
      ["one", "ready", undefined],
      ["two", "deadline", "budget"],
    ],
  );
  // The session settled on its own: the stop ended the Ticket, the wall clock did not.
  assert.equal(result.finished, "settled");
  assert.ok((result.items[1]?.workMs ?? 0) >= 50, `item two worked its whole budget, saw ${result.items[1]?.workMs}`);
});

// A session handle with no core behind it, for the time an item's Ticket spends in `review`: the test writes the Ticket's
// conversation entries itself, with the times the runner must read them by. `open` is the Ticket's opening, `finish` the
// end of its work, `stop` what the runner's budget stop does to it.
function reviewSession() {
  const bus = eventBus();
  const entries: ConversationEntry[] = [];
  let sealed: "ready" | undefined;
  let stage: "working" | "ended" = "working";
  let stops = 0;
  const ticketId = ticketIdFor("m1");
  const at = (): number => Date.now();
  const handle: SessionPivot = {
    receive: async (trigger) => {
      bus.emit({ kind: "disposition", source: SESSION_SOURCE, triggerId: trigger.triggerId, outcome: "started", ticketIds: [ticketId] } as PivotEvent);
    },
    read: (async (query: { kind: string }) => {
      if (query.kind !== "ticket") return undefined;
      return { ticketId, status: stage === "working" ? "working" : "done", stage: stage === "working" ? "active" : "stopped", ...(sealed === undefined ? {} : { outcome: { state: sealed } }) };
    }) as SessionPivot["read"],
    entries: async (query) => {
      if (query.conversation === "main") return { items: [] };
      const newest = [...entries].reverse();
      return { items: query.limit === undefined ? newest : newest.slice(0, query.limit) };
    },
    watchEntries: async () => ({ stop: async () => {} }),
    events: bus,
    stop: async () => {
      stops++;
      stage = "ended";
      bus.emit({ kind: "ticket-finished", ticketId, outcome: "stopped" });
      return { result: "stopped" };
    },
  };
  let id = 0;
  return {
    handle,
    bus,
    get stops() {
      return stops;
    },
    open: () => bus.emit({ kind: "ticket-opened", ticketId, startThread: "thread-1" } as PivotEvent),
    reviewStart: (callId: string) => entries.push({ id: String(++id), at: at(), kind: "tool_call", text: "", tool: "review", callId, args: "{}" }),
    reviewEnd: (callId: string) => entries.push({ id: String(++id), at: at(), kind: "tool_result", text: "no defect", tool: "review", callId }),
    work: () => entries.push({ id: String(++id), at: at(), kind: "tool_call", text: "", tool: "bash", callId: `bash-${id}`, args: "{}" }),
    finishReady: () => {
      sealed = "ready";
      stage = "ended";
      bus.emit({ kind: "ticket-finished", ticketId, outcome: "completed" });
    },
  };
}

const reviewScript = (item: Partial<SessionScript["items"][number]>): SessionScript => ({
  items: [{ id: "one", workDir: "/tmp/bench-item-one", ...item }],
  messages: [{ id: "m1", item: "one", thread: "thread-1", text: "do item one", label: "new" }],
});
const quiet = (): TurnCounter => ({ turns: 0, inFlight: 0, subscribe: () => () => {} });
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// Time is the behaviour under test: budgets of a few hundred milliseconds, and a review that outlasts the budget.
test("time inside a review call is not charged to the item's budget", OPTIONS, async () => {
  const rig = reviewSession();
  const dir = await mkdtemp(join(tmpdir(), "bench-review-"));
  const eventsPath = join(dir, "events.jsonl");
  try {
    const running = runSession({ pivot: rig.handle, script: reviewScript({ budgetMs: 300 }), turns: quiet(), eventsPath, turnLimit: TURNS_MAX, wallClockMs: 20_000 });
    await sleep(50);
    rig.open();
    await sleep(50);
    rig.work();
    rig.reviewStart("r1");
    // The review runs past the budget (300 ms from the opening) with no event and no new entry for the runner to wake on.
    await sleep(700);
    assert.equal(rig.stops, 0, "the runner did not stop the item while its review ran");
    rig.reviewEnd("r1");
    rig.finishReady();
    const result = await running;
    const item = result.items[0]!;
    assert.deepEqual([item.outcome, item.deadlineCause], ["ready", undefined]);
    assert.ok((item.reviewMs ?? 0) >= 650, `the review was reported: ${item.reviewMs}`);
    assert.ok((item.workMs ?? 0) >= (item.reviewMs ?? 0) + 40, `workMs is wall time and includes the review: ${item.workMs} vs ${item.reviewMs}`);
    assert.ok((item.workMs ?? 0) - (item.reviewMs ?? 0) < 300, `the budget was measured without the review: ${item.workMs} - ${item.reviewMs}`);
    const notes = (await readFile(eventsPath, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.ok(!notes.some((note) => "budgetStop" in note));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a finished review is exempt too, and work past the budget still stops the item", OPTIONS, async () => {
  const rig = reviewSession();
  const running = runSession({ pivot: rig.handle, script: reviewScript({ budgetMs: 300 }), turns: quiet(), turnLimit: TURNS_MAX, wallClockMs: 20_000 });
  await sleep(20);
  rig.open();
  rig.reviewStart("r1");
  await sleep(400);
  rig.reviewEnd("r1");
  rig.work();
  // 400 ms of review are exempt, so the budget of 300 ms of work ends about 300 ms after the review did.
  await sleep(150);
  assert.equal(rig.stops, 0, "work and review together passed the budget, work alone did not");
  const result = await running;
  assert.deepEqual([result.items[0]?.outcome, result.items[0]?.deadlineCause], ["deadline", "budget"]);
  assert.ok((result.items[0]?.reviewMs ?? 0) >= 390, `review time ${result.items[0]?.reviewMs}`);
  assert.ok((result.items[0]?.workMs ?? 0) >= 690, `the work ran its budget after the review: ${result.items[0]?.workMs}`);
});

test("work alone past the budget, with no review, ends as deadline, cause budget", OPTIONS, async () => {
  const rig = reviewSession();
  const running = runSession({ pivot: rig.handle, script: reviewScript({ budgetMs: 150 }), turns: quiet(), turnLimit: TURNS_MAX, wallClockMs: 20_000 });
  await sleep(20);
  rig.open();
  rig.work();
  const result = await running;
  assert.deepEqual([result.items[0]?.outcome, result.items[0]?.deadlineCause, result.items[0]?.reviewMs], ["deadline", "budget", 0]);
  assert.equal(rig.stops, 1);
});

test("a review past reviewBudgetMs stops the item with a reviewBudgetStop note", OPTIONS, async () => {
  const rig = reviewSession();
  const dir = await mkdtemp(join(tmpdir(), "bench-review-budget-"));
  const eventsPath = join(dir, "events.jsonl");
  try {
    const running = runSession({ pivot: rig.handle, script: reviewScript({ budgetMs: 200, reviewBudgetMs: 150 }), turns: quiet(), eventsPath, turnLimit: TURNS_MAX, wallClockMs: 20_000 });
    await sleep(20);
    rig.open();
    rig.reviewStart("r1");
    // The review never ends: only its own limit stops the item, long before the session's wall clock.
    const result = await running;
    assert.deepEqual([result.items[0]?.outcome, result.items[0]?.deadlineCause], ["deadline", "budget"]);
    assert.ok((result.items[0]?.reviewMs ?? 0) >= 150, `review time ${result.items[0]?.reviewMs}`);
    assert.equal(result.finished, "settled");
    const notes = (await readFile(eventsPath, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.ok(notes.some((note) => "reviewBudgetStop" in note), "the journal says why the item was stopped");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// A burst sends every job before Main has handled the first. Main's first request waits until all three jobs were
// received, so a runner that waited for each job's handling before sending the next would never get there.
test("a burst of jobs: all are sent at once and each opens its own Ticket", OPTIONS, async () => {
  const exec = createFakeExecutor({ name: "bench-exec" });
  for (const id of ["b1", "b2", "b3"]) exec.script(ticketIdFor(id), [{ state: "ready", text: "done", evidence: "checked" }]);
  const bus = eventBus();
  const allReceived = deferred();
  let received = 0;
  bus.subscribe((event) => {
    if (event.kind === "trigger-received" && ++received === 3) allReceived.resolve();
  });
  const { counter, scripts } = court(everyJobMain(), (index) => (index === 0 ? allReceived.promise : Promise.resolve()));
  const script: SessionScript = {
    items: ["one", "two", "three"].map((id) => ({ id, workDir: `/tmp/bench-item-${id}` })),
    messages: ["one", "two", "three"].map((item, index) => ({
      id: `b${index + 1}`,
      item,
      thread: "channel",
      text: `do item ${item}`,
      label: "new" as const,
      after: { start: true as const },
      waitHandled: false,
    })),
  };
  const result = await withPivot(
    { main: scripts, executor: exec, messenger: createFakeMessenger({ name: SESSION_SOURCE.entry }), onEvent: bus.emit },
    async ({ core }) => {
      try {
        return await runSession({ pivot: sessionHandle(core, bus), script, turns: counter, turnLimit: TURNS_MAX, answersThroughChannel: true });
      } finally {
        allReceived.resolve();
      }
    },
  );
  assert.deepEqual(
    result.messages.map((message) => [message.id, message.action, message.tickets, message.correct]),
    [
      ["b1", "created", 1, true],
      ["b2", "created", 1, true],
      ["b3", "created", 1, true],
    ],
  );
  assert.deepEqual(
    result.items.map((item) => [item.id, item.outcome]),
    [
      ["one", "ready"],
      ["two", "ready"],
      ["three", "ready"],
    ],
  );
  assert.equal(result.finished, "settled");
});

test("a burst needs a channel", OPTIONS, async () => {
  const { counter } = court(() => say("ok"));
  const script: SessionScript = {
    items: [{ id: "one", workDir: "/tmp/bench-item-one" }],
    messages: [{ id: "b1", item: "one", thread: "channel", text: "do item one", label: "new", waitHandled: false }],
  };
  const unused = new Proxy({} as SessionPivot, {
    get: () => {
      throw new Error("the runner must refuse before touching Pivot");
    },
  });
  await assert.rejects(runSession({ pivot: unused, script, turns: counter }), /needs answersThroughChannel/);
});

// Main for the intervention scripts: a job message opens a Ticket; the change, written in that Ticket's thread, is
// delivered to it.
function interveningMain(): Router {
  return (last) => {
    if (last.role === "toolResult") return say("ok");
    const trigger = parseTrigger(last.text);
    if (trigger === undefined) return say("noted");
    if (trigger.ref.endsWith(":m1")) return call("create_ticket", { triggerRef: trigger.ref, brief: "the job" });
    if (trigger.ref.endsWith(":i1")) return call("deliver", { triggerRef: trigger.ref, ticketId: ticketIdFor("m1") });
    return say("ok");
  };
}

// InterventionBench injects its change after half of the steps the task took alone: the runner holds the message until
// the item's Executor has made that many model requests, and the change reaches the Ticket that is still working.
test("a message gated on Executor requests is sent mid-work and reaches the working Ticket", OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bench-intervene-"));
  let seenAt: number | undefined;
  const bus = eventBus();
  // The Executor waits at its fourth request until the change was received, and then until Main delivered it, so the
  // gate, not timing luck, decides when the change lands.
  const received = deferred();
  const delivered = deferred();
  bus.subscribe((event) => {
    if (event.kind === "trigger-received" && event.triggerId === "i1") received.resolve();
    if (event.kind === "disposition" && event.triggerId === "i1" && event.outcome === "delivered") delivered.resolve();
  });
  const { counter, scripts, counted } = court(interveningMain());
  const exec = counted(
    scripted(async (last, index) => {
      if (last.role === "user" && last.text.includes("also add the note")) seenAt ??= index;
      if (seenAt !== undefined) return last.role === "toolResult" ? say("finished") : call("report", { state: "ready", text: "done with the note", evidence: "echo printed" });
      if (index === 3) await received.promise;
      if (index >= 4) await delivered.promise;
      return call("bash", { command: `echo step ${index}` });
    }),
  );
  const script: SessionScript = {
    items: [{ id: "one", workDir: join(dir, "one") }],
    messages: [
      { id: "m1", item: "one", thread: "thread-1", text: "do the job", label: "new" },
      { id: "i1", item: "one", thread: "item:one", text: "also add the note", label: "deliver", after: { executorTurns: { item: "one", n: 3 } } },
    ],
  };
  try {
    const result = await withPivot(
      { main: scripts, exec, builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home") }, env: workDirEnv, messengerless: true, onEvent: bus.emit },
      async ({ core }) => runSession({ pivot: sessionHandle(core, bus), script, turns: counter, turnLimit: TURNS_MAX, wallClockMs: 30_000 }),
    );
    assert.deepEqual(result.messages.map((message) => [message.id, message.action, message.correct]), [
      ["m1", "created", true],
      ["i1", "delivered", true],
    ]);
    assert.ok(seenAt !== undefined && seenAt >= 3, `the change arrived after the third Executor request, at request ${seenAt}`);
    assert.equal(result.items[0]?.outcome, "ready");
    assert.deepEqual(result.items[0]?.tickets, [ticketIdFor("m1")]);
    assert.ok((result.items[0]?.executorTurns ?? 0) > 3, `requests counted: ${result.items[0]?.executorTurns}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an item whose Executor spends its request budget is stopped and ends as deadline, cause budget", OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bench-turn-budget-"));
  // The Executor never reports: it runs a command on every request until something stops it.
  const bus = eventBus();
  const { counter, scripts, counted } = court(interveningMain());
  const exec = counted(scripted((_last, index) => call("bash", { command: `echo step ${index}` })));
  const script: SessionScript = {
    items: [{ id: "one", workDir: join(dir, "one"), budgetTurns: 4 }],
    messages: [{ id: "m1", item: "one", thread: "thread-1", text: "do the job", label: "new" }],
  };
  try {
    const result = await withPivot(
      { main: scripts, exec, builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home"), maxTurns: 1000 }, env: workDirEnv, messengerless: true, onEvent: bus.emit },
      async ({ core }) => runSession({ pivot: sessionHandle(core, bus), script, turns: counter, turnLimit: TURNS_MAX, wallClockMs: 30_000 }),
    );
    assert.equal(result.items[0]?.outcome, "deadline");
    assert.equal(result.items[0]?.deadlineCause, "budget");
    assert.equal(result.finished, "settled");
    assert.ok((result.items[0]?.executorTurns ?? 0) >= 4, `the budget was spent: ${result.items[0]?.executorTurns}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// A person does not know the work already finished: when the Ticket ends before the Executor reached the change point,
// the change is sent then, and it reopens the Ticket.
test("a change whose point the work never reached is sent once the Ticket ended, and resumes it", OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bench-intervene-late-"));
  const bus = eventBus();
  const { counter, scripts, counted } = court(interveningMain());
  const exec = counted(
    scripted((last) => {
      if (last.role === "toolResult") return say("done");
      const changed = last.text.includes("also add the note");
      return call("report", { state: "ready", text: changed ? "note added" : "job done", evidence: "checked" });
    }),
  );
  const script: SessionScript = {
    items: [{ id: "one", workDir: join(dir, "one") }],
    messages: [
      { id: "m1", item: "one", thread: "thread-1", text: "do the job", label: "new" },
      { id: "i1", item: "one", thread: "item:one", text: "also add the note", label: "deliver", after: { executorTurns: { item: "one", n: 50 } } },
    ],
  };
  try {
    const result = await withPivot(
      { main: scripts, exec, builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home") }, env: workDirEnv, messengerless: true, onEvent: bus.emit },
      async ({ core }) => runSession({ pivot: sessionHandle(core, bus), script, turns: counter, turnLimit: TURNS_MAX, wallClockMs: 30_000 }),
    );
    const change = result.messages.find((message) => message.id === "i1");
    assert.deepEqual([change?.action, change?.via, change?.correct], ["delivered", "resumed", true]);
    assert.equal(result.items[0]?.outcome, "ready");
    assert.equal(result.finished, "settled");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the bash entry defines a bash tool for both roles", () => {
  const created = pivotExtension.create({}, createFakeHostServices({ agentHome: "/tmp/bench-home" }));
  assert.equal(created.agent?.durable.name, "pivot.bench.bash");
  assert.deepEqual(
    created.agent?.durable.tools?.map((tool) => tool.name),
    ["bash"],
  );
  assert.equal(created.agent?.scope, "both");
});

test("bash entry rewrites an item cwd and leaves Main's alone", () => {
  const rewritten = bridgeCommand("/work/item-2", "printf 'a b' && pwd");
  assert.notEqual(rewritten, undefined);
  assert.match(rewritten!, /^bx item-2 "\$\(printf %s '[A-Za-z0-9+/=]+' \| base64 -d\)"$/);
  const encoded = /'([A-Za-z0-9+/=]+)'/.exec(rewritten!)![1]!;
  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  assert.match(decoded, /^cd -- '\/work\/item-2'/);
  assert.match(decoded, /printf 'a b' && pwd/);
  assert.equal(bridgeCommand("/Users/dev/pivot-bot", "ls"), undefined);
  assert.equal(bridgeCommand("/work", "ls"), undefined);
  assert.equal(itemOf("/work/item-1/sub", "/work"), "item-1");
  assert.equal(itemOf("/workshop/x", "/work"), undefined);
});
