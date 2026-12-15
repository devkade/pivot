import assert from "node:assert/strict";
import { test } from "node:test";
import { threadKey, type Report } from "@pivot/extension-api";
import { createFakeExecutor, waitUntil } from "@pivot/extension-api/testing";
import type { FailpointName, TicketView } from "../src/index.ts";
import { CoreError } from "../src/index.ts";
import { parseReportLines } from "./follow-format.ts";
import { call, observedTelemetry, parseReport, say, scripted, SOURCE, withPivot, whenAssigned, withTimeout, type Started, type StartConfig } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const isInvalid = (error: unknown): boolean => error instanceof CoreError && error.code === "invalid_input";

type Draft = Omit<Report, "ticketId">;

interface World {
  readonly pivot: Started;
  readonly ticketId: string;
  readonly telemetry: ReturnType<typeof observedTelemetry>;
  report(draft: Draft): ReturnType<Started["core"]["report"]>;
  view(): Promise<TicketView>;
  // The first `count` relays Main saw, parsed.
  relays(count: number): Promise<ReturnType<typeof parseReportLines>[]>;
  // Waits for `prior` relays, then reports a unique `progress` and checks its relay is the very next one: nothing else was relayed.
  sentinel(prior: number): Promise<void>;
}

async function startTicket(pivot: Started, telemetry: ReturnType<typeof observedTelemetry>, main: ReturnType<typeof scripted>, index = 0): Promise<World> {
  const trigger = await pivot.messenger.emit({ text: `quiet ${index}`, addressed: false });
  const { ticketId } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
  await whenAssigned(pivot, telemetry, ticketId);
  let sentinels = 0;
  const base = main.calls.length;
  const world: World = {
    pivot,
    ticketId,
    telemetry,
    report: (draft) => pivot.core.report({ ticketId, ...draft }),
    async view() {
      const view = await pivot.core.read({ kind: "ticket", ticketId });
      assert.ok(view, "the ticket exists");
      return view;
    },
    async relays(count) {
      await withTimeout(main.whenCalls(base + count), `${count} relayed Reports`);
      return main.calls.slice(base, base + count).map((last) => parseReportLines(last.text));
    },
    async sentinel(prior) {
      sentinels += 1;
      const text = `sentinel ${index}.${sentinels}`;
      await withTimeout(main.whenCalls(base + prior), `${prior} relayed Reports`);
      await world.report({ state: "progress", text });
      await withTimeout(main.whenCalls(base + prior + 1), "the sentinel's relay");
      assert.equal(parseReport(main.calls[base + prior]!.text)?.body, text, "the sentinel's relay is the next one: nothing else was relayed");
    },
  };
  return world;
}

async function withTicket(body: (world: World) => Promise<void>, config: Partial<StartConfig> = {}): Promise<void> {
  const main = scripted(() => say("ok"));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry, ...config }, async (pivot) => {
    await body(await startTicket(pivot, telemetry, main));
  });
}

test("QS1: a question on a progress Report makes the Ticket Attention", OPTIONS, async () => {
  await withTicket(async (world) => {
    assert.deepEqual(await world.report({ state: "progress", text: "did the easy part", question: "limit to after 2020?" }), { result: "accepted", stage: "open" });
    const view = await world.view();
    assert.equal(view.status, "attention");
    assert.equal(view.stage, "open");
    assert.deepEqual(
      view.questions.map(({ id, text, blocking }) => ({ id, text, blocking })),
      [{ id: "q1", text: "limit to after 2020?", blocking: false }],
    );
    assert.equal(typeof view.questions[0]!.askedAt, "number");

    const [relay] = await world.relays(1);
    assert.deepEqual(relay!.questions, [{ id: "q1", blocking: false, text: "limit to after 2020?" }]);
    assert.equal(relay!.status, "attention");
    assert.ok(relay!.lastLine.startsWith("threads:"), "the threads line is still last");
    await world.sentinel(1);
  });
});

test("QS2: blocked with only text becomes one blocking item", OPTIONS, async () => {
  await withTicket(async (world) => {
    await world.report({ state: "blocked", text: "need a key" });
    const view = await world.view();
    assert.equal(view.status, "blocked");
    assert.equal(view.stage, "open");
    assert.deepEqual(
      view.questions.map(({ text, blocking }) => ({ text, blocking })),
      [{ text: "need a key", blocking: true }],
    );
    assert.equal(view.latestReport?.state, "blocked");
    const [relay] = await world.relays(1);
    assert.deepEqual(relay!.questions.map((item) => item.blocking), [true]);
    assert.equal(relay!.status, "blocked");
  });
});

test("QS3: a question and then blocked without a question share one item (figure 06)", OPTIONS, async () => {
  await withTicket(async (world) => {
    await world.report({ state: "progress", text: "partial", question: "which range?" });
    await world.report({ state: "blocked", text: "cannot go on" });
    const view = await world.view();
    assert.equal(view.status, "blocked");
    assert.deepEqual(
      view.questions.map(({ id, text, blocking }) => ({ id, text, blocking })),
      [{ id: "q1", text: "which range?", blocking: true }],
      "no second item, the first one is now blocking",
    );
    const relays = await world.relays(2);
    assert.deepEqual(relays[1]!.questions, [{ id: "q1", blocking: true, text: "which range?" }], "the relay shows the escalation");
    assert.equal(relays[1]!.status, "blocked");
  });
});

test("QS4: a blocking question blocks; blocked turns every open item blocking", OPTIONS, async () => {
  await withTicket(async (world) => {
    await world.report({ state: "progress", text: "p", question: "must know?", blocking: true });
    assert.equal((await world.view()).status, "blocked");
    assert.deepEqual((await world.view()).questions.map((item) => item.blocking), [true]);
  });
  await withTicket(async (world) => {
    await world.report({ state: "progress", text: "p", question: "nice to know?" });
    assert.equal((await world.view()).status, "attention");
    await world.report({ state: "blocked", text: "stuck", question: "really need this?" });
    const view = await world.view();
    assert.equal(view.status, "blocked");
    assert.deepEqual(
      view.questions.map(({ id, blocking }) => ({ id, blocking })),
      [
        { id: "q1", blocking: true },
        { id: "q2", blocking: true },
      ],
    );
    const relays = await world.relays(2);
    assert.deepEqual(relays[1]!.questions.map((item) => item.id).sort(), ["q1", "q2"], "the opened and the escalated item are both on the relay");
  });
});

test("QS5: idle, working, attention and idle again", OPTIONS, async () => {
  await withTicket(async (world) => {
    await world.report({ state: "idle", text: "waiting for the build" });
    assert.deepEqual([(await world.view()).status, (await world.view()).questions], ["idle", []]);
    await world.report({ state: "progress", text: "the build finished" });
    assert.equal((await world.view()).status, "working");
    await world.report({ state: "idle", text: "idle but curious", question: "ship it?" });
    assert.equal((await world.view()).status, "attention", "open items dominate the idle flag");
    await world.report({ state: "idle", text: "never mind", withdraw: ["q3"] });
    const view = await world.view();
    assert.equal(view.status, "idle", "the flag is set and nothing is open");
    assert.deepEqual(view.questions, []);
    const [progress, asking, withdrawn] = await world.relays(3);
    assert.equal(progress!.status, "working");
    assert.equal(asking!.questions[0]?.id, "q3");
    assert.equal(withdrawn!.withdrawn[0]?.id, "q3");
  });
});

test("QS6: failed ends the period: the status is failed, the Ticket stays open for a retry, and every open item closes (D11)", OPTIONS, async () => {
  await withTicket(async (world) => {
    assert.deepEqual(await world.report({ state: "failed", text: "the first try failed" }), { result: "accepted", stage: "open" });
    const failed = await world.view();
    assert.equal(failed.status, "failed");
    assert.equal(failed.latestReport?.state, "failed");
    assert.deepEqual(failed.questions, []);
    assert.deepEqual(await world.report({ state: "progress", text: "late" }), { result: "ignored", stage: "open" }, "the period's result is recorded");
  });
  await withTicket(async (world) => {
    await world.report({ state: "progress", text: "p", question: "any hint?" });
    await world.report({ state: "failed", text: "stuck again" });
    const view = await world.view();
    assert.equal(view.status, "failed");
    assert.equal(view.latestReport?.state, "failed");
    assert.deepEqual(view.questions, [], "a failed Report withdraws what it left open");
  });
  await withTicket(async (world) => {
    await assert.rejects(world.report({ state: "failed", text: "no", question: "why?" }), /cannot carry a question/);
  });
});

test("QS7: ready and dropped close every open item and carry no question lines", OPTIONS, async () => {
  for (const state of ["ready", "dropped"] as const) {
    await withTicket(async (world) => {
      await world.report({ state: "progress", text: "p", question: "first?" });
      await world.report({ state: "blocked", text: "second" });
      assert.equal((await world.view()).status, "blocked");
      assert.deepEqual(await world.report({ state, text: "done", ...(state === "ready" ? { evidence: "checked" } : {}) }), {
        result: "accepted",
        stage: state === "ready" ? "completed" : "dropped",
      });
      const view = await world.view();
      assert.equal(view.status, state === "ready" ? "completed" : "dropped");
      assert.deepEqual(view.questions, []);
      const relays = await world.relays(3);
      assert.deepEqual([relays[2]!.questions, relays[2]!.withdrawn], [[], []], "the result is the news");
      assert.equal(relays[2]!.status, state === "ready" ? "completed" : "dropped");
      assert.deepEqual(await world.pivot.core.read({ kind: "open-tickets" }), []);
      assert.deepEqual(await world.report({ state: "progress", text: "late" }), { result: "ignored", stage: state === "ready" ? "completed" : "dropped" });
    });
  }
});

test("QS8: withdraw closes named open items and nothing else", OPTIONS, async () => {
  const clock = { t: Date.now() };
  await withTicket(async (world) => {
    await world.pivot.probe.mainIdle();
    clock.t += 180_000;
    await world.report({ state: "progress", text: "s1", question: "format?" });
    await world.pivot.probe.mainIdle();
    clock.t += 180_000;
    await world.report({ state: "progress", text: "s2", withdraw: ["q1"] });
    await world.pivot.probe.mainIdle();
    clock.t += 180_000;
    await world.report({ state: "progress", text: "s3", withdraw: ["q99"] });
    await world.pivot.probe.mainIdle();
    clock.t += 180_000;
    await world.report({ state: "progress", text: "s4", withdraw: ["q1"] });
    assert.equal((await world.view()).status, "working");
    await world.pivot.probe.mainIdle();
    clock.t += 180_000;
    await world.report({ state: "blocked", text: "need the range" });
    const blocked = await world.view();
    assert.deepEqual(blocked.questions.map((item) => [item.id, item.blocking]), [["q5", true]]);
    await world.pivot.probe.mainIdle();
    clock.t += 180_000;
    await world.report({ state: "progress", text: "s6", withdraw: ["q5"] });
    const view = await world.view();
    assert.equal(view.status, "working", "the last blocking item withdrawn: Blocked ends");
    assert.deepEqual(view.questions, []);

    const relays = await world.relays(6);
    assert.deepEqual(relays[1]!.withdrawn, [{ id: "q1", text: "format?" }]);
    assert.deepEqual(relays[2]!.withdrawn, [], "an unknown id is ignored");
    assert.deepEqual(relays[3]!.withdrawn, [], "a closed id is ignored");
    assert.deepEqual(relays[5]!.withdrawn, [{ id: "q5", text: "need the range" }]);
  }, { now: () => clock.t });
});

test("QS9: invalid fields are rejected and write nothing", OPTIONS, async () => {
  await withTicket(async (world) => {
    const rejected: [string, Draft][] = [
      ["question with ready", { state: "ready", text: "done", question: "x?" }],
      ["question with dropped", { state: "dropped", text: "no", question: "x?" }],
      ["empty question", { state: "progress", text: "p", question: " " }],
      ["over-long question", { state: "progress", text: "p", question: "x".repeat(2001) }],
      ["blocking without question", { state: "progress", text: "p", blocking: true }],
      ["nine withdraw ids", { state: "progress", text: "p", withdraw: Array.from({ length: 9 }, (_, index) => `q${index}`) }],
    ];
    for (const [name, draft] of rejected) await assert.rejects(world.report(draft), isInvalid, name);
    assert.equal((await world.view()).latestReport, undefined);

    for (let index = 1; index <= 8; index++) await world.report({ state: "progress", text: `report ${index}`, question: `question ${index}` });
    await assert.rejects(world.report({ state: "progress", text: "report 9", question: "question 9" }), isInvalid, "the ninth open question");
    const view = await world.view();
    assert.equal(view.questions.length, 8);
    assert.equal(view.latestReport?.text, "report 8");
    await world.sentinel(8);
  });
});

test("QS10: repeats are ignored; the same question under another summary opens no second item", OPTIONS, async () => {
  const clock = { t: Date.now() };
  await withTicket(async (world) => {
    const draft: Draft = { state: "progress", text: "s1", question: "limit?" };
    assert.deepEqual(await world.report(draft), { result: "accepted", stage: "open" });
    assert.deepEqual(await world.report(draft), { result: "ignored", stage: "open", identical: true }, "a repeat changes nothing and says it was identical");
    assert.deepEqual(await world.report({ state: "progress", text: "s2", question: "limit?" }), { result: "accepted", stage: "open" });
    assert.deepEqual((await world.view()).questions.map((item) => item.id), ["q1"]);

    clock.t += 180_000;
    await world.report({ state: "progress", text: "s3", withdraw: ["q1"] });
    clock.t += 180_000;
    await world.report({ state: "progress", text: "s4", question: "limit?" });
    const view = await world.view();
    assert.deepEqual(view.questions, [], "a withdrawn question is not reopened by a replay");
    assert.equal(view.status, "working");

    const relays = await world.relays(4);
    assert.equal(relays[0]!.questions.length, 1);
    assert.deepEqual(relays[1]!.questions, [], "the same question again opens and escalates nothing");
    assert.deepEqual(relays[3]!.questions, []);
    clock.t += 180_000;
    await world.sentinel(4);
  }, { now: () => clock.t });
});

test("QS11: report.after-attention-commit fires only for Reports that changed the items", OPTIONS, async () => {
  const clock = { t: Date.now() };
  const hits = new Map<FailpointName, number>();
  const testHooks = {
    failpoint(name: FailpointName) {
      hits.set(name, (hits.get(name) ?? 0) + 1);
    },
  };
  await withTicket(
    async (world) => {
      const attention = (): number => hits.get("report.after-attention-commit") ?? 0;
      clock.t += 180_000;
      await world.report({ state: "progress", text: "plain" });
      assert.equal(attention(), 0, "plain progress");
      clock.t += 180_000;
      await world.report({ state: "progress", text: "asks", question: "which?" });
      assert.equal(attention(), 1, "a question");
      clock.t += 180_000;
      await world.report({ state: "progress", text: "asks", question: "which?" });
      assert.equal(attention(), 1, "an ignored repeat");
      clock.t += 180_000;
      await world.report({ state: "progress", text: "plain again" });
      assert.equal(attention(), 1);
      clock.t += 180_000;
      await world.report({ state: "blocked", text: "stuck" });
      assert.equal(attention(), 2, "blocked that escalated an item");
      clock.t += 180_000;
      await world.report({ state: "progress", text: "found it", withdraw: ["q2"] });
      assert.equal(attention(), 3, "a withdraw");
      clock.t += 180_000;
      await world.report({ state: "idle", text: "nothing to do" });
      assert.equal(attention(), 3, "idle");
      clock.t += 180_000;
      await world.report({ state: "ready", text: "done" });
      assert.equal(attention(), 3, "an ending Report");
    },
    { testHooks, now: () => clock.t },
  );
});

test("QS12: open-tickets lists the four open statuses, not the ended Ticket", OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const worlds: World[] = [];
    for (let index = 0; index < 5; index++) worlds.push(await startTicket(pivot, telemetry, main, index));
    const [working, asking, blocked, idle, ended] = worlds as [World, World, World, World, World];
    await working.report({ state: "progress", text: "busy" });
    await asking.report({ state: "progress", text: "p", question: "q?" });
    await blocked.report({ state: "blocked", text: "stuck" });
    await idle.report({ state: "idle", text: "quiet" });
    await ended.report({ state: "ready", text: "done" });

    const open = await pivot.core.read({ kind: "open-tickets" });
    assert.deepEqual(
      new Map(open.map((view) => [view.ticketId, [view.status, view.stage]])),
      new Map([
        [working.ticketId, ["working", "open"]],
        [asking.ticketId, ["attention", "open"]],
        [blocked.ticketId, ["blocked", "open"]],
        [idle.ticketId, ["idle", "open"]],
      ]),
    );
  });
});

test("QS13: concurrent Reports keep every item, distinct ids and relay order", OPTIONS, async () => {
  await withTicket(async (world) => {
    const results = await Promise.all([
      world.report({ state: "progress", text: "a", question: "first question?" }),
      world.report({ state: "progress", text: "b", question: "second question?" }),
    ]);
    assert.deepEqual(results, [
      { result: "accepted", stage: "open" },
      { result: "accepted", stage: "open" },
    ]);
    await world.report({ state: "blocked", text: "now blocked" });

    const view = await world.view();
    assert.equal(view.status, "blocked");
    assert.equal(view.questions.length, 2);
    assert.equal(new Set(view.questions.map((item) => item.id)).size, 2);
    assert.ok(view.questions.every((item) => item.blocking));

    const relays = await world.relays(3);
    assert.deepEqual(relays.slice(0, 2).map((relay) => relay.questions[0]!.id), ["q1", "q2"], "relays follow the Report sequence");
    assert.deepEqual(relays[2]!.questions.map((item) => item.id).sort(), ["q1", "q2"]);
  });
});

test("QS10: a blocked Report that escalates without repeating the question relays the question in its own thread", OPTIONS, async () => {
  const main = scripted((last) => {
    const match = /reportRef=(\S+) threadKey=(\S+)/.exec(last.text);
    return match && last.role !== "toolResult" ? call("reply", { reportRef: match[1]!, threadKey: match[2]! }) : say("ok");
  });
  const telemetry = observedTelemetry();
  const options = [
    { key: "a", label: "Ship", result: "merges now", pros: "fast", cons: "risky" },
    { key: "b", label: "Hold", result: "waits for a fix", pros: "safe", cons: "slow", recommended: true },
  ];
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { core, messenger } = pivot;
    const trigger = await messenger.emit({ text: "work", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
    await whenAssigned(pivot, telemetry, ticketId);
    const ticket = (await core.read({ kind: "ticket", ticketId }))!;
    assert.equal((await core.report({ ticketId, state: "progress", text: "asked", interview: { questions: [{ text: "Which export format?", options }] } })).result, "accepted");
    // A later person message arrives in another thread, so the newest message is not where the question was asked.
    const elsewhere = await messenger.emit({ text: "also check the numbers", inThread: threadKey("fake:thread:other"), addressed: false });
    await core.deliver({ ticketId, source: SOURCE, triggerId: elsewhere.triggerId });
    const body = [{ kind: "markdown" as const, text: "The export is ready except for the format." }];
    assert.equal((await core.report({ ticketId, state: "blocked", text: "stuck until the format is chosen", body })).result, "accepted");
    await waitUntil(() => messenger.sent.length >= 1, "the blocked Report relayed");
    await pivot.probe.mainIdle();
    const relay = messenger.sent[0]!;
    assert.equal(relay.threadKey, ticket.startThread, "the escalation is relayed where the question was asked, not to the newest message's thread");
    assert.match(relay.text, /Which export format\?/, "the relay names the question it escalated");
    assert.match(relay.text, /1\. Ship · merges now[\s\S]*Pros · fast[\s\S]*Cons · risky/, "and its choices with their trade-offs");
    assert.match(relay.text, /2\. Hold ★ · waits for a fix/);
  });
});

test("QS11: a blocked Report that repeats the question it escalates relays it once", OPTIONS, async () => {
  const main = scripted((last) => {
    const match = /reportRef=(\S+) threadKey=(\S+)/.exec(last.text);
    return match && last.role !== "toolResult" ? call("reply", { reportRef: match[1]!, threadKey: match[2]! }) : say("ok");
  });
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { core, messenger } = pivot;
    const trigger = await messenger.emit({ text: "work", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
    await whenAssigned(pivot, telemetry, ticketId);
    assert.equal((await core.report({ ticketId, state: "progress", text: "asked", question: "Ship it?" })).result, "accepted");
    const body = [{ kind: "markdown" as const, text: "Waiting on that answer." }];
    assert.equal((await core.report({ ticketId, state: "blocked", text: "blocked now", question: "Ship it?", body })).result, "accepted");
    await waitUntil(() => messenger.sent.length >= 1, "the blocked Report relayed");
    await pivot.probe.mainIdle();
    assert.equal(messenger.sent[0]!.text.match(/Ship it\?/g)?.length, 1, "the relayed card names the escalated question once");
  });
});

test("QS12: a blocked Report that repeats an open choice question as plain text relays its choices", OPTIONS, async () => {
  const main = scripted((last) => {
    const match = /reportRef=(\S+) threadKey=(\S+)/.exec(last.text);
    return match && last.role !== "toolResult" ? call("reply", { reportRef: match[1]!, threadKey: match[2]! }) : say("ok");
  });
  const telemetry = observedTelemetry();
  const options = [
    { key: "a", label: "Ship", result: "merges now", pros: "fast", cons: "risky" },
    { key: "b", label: "Hold", result: "waits for a fix", pros: "safe", cons: "slow", recommended: true },
  ];
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { core, messenger } = pivot;
    const trigger = await messenger.emit({ text: "work", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
    await whenAssigned(pivot, telemetry, ticketId);
    assert.equal((await core.report({ ticketId, state: "progress", text: "asked", interview: { questions: [{ text: "Which export format?", options }] } })).result, "accepted");
    // The blocked Report repeats the open question by its text, not as a new interview: the Ticket still offers its choices.
    const body = [{ kind: "markdown" as const, text: "Waiting on the format." }];
    assert.equal((await core.report({ ticketId, state: "blocked", text: "blocked now", question: "Which export format?", body })).result, "accepted");
    await waitUntil(() => messenger.sent.length >= 1, "the blocked Report relayed");
    await pivot.probe.mainIdle();
    const relay = messenger.sent[0]!;
    assert.match(relay.text, /1\. Ship · merges now/, "the relay keeps the choices the Ticket still offers");
    assert.match(relay.text, /2\. Hold ★ · waits for a fix/);
    assert.match(relay.text, /Reply with a number/, "and says how to answer them");
  });
});

test("QS13: revising an already-blocking choice question relays the revised choices", OPTIONS, async () => {
  const main = scripted((last) => {
    const match = /reportRef=(\S+) threadKey=(\S+)/.exec(last.text);
    return match && last.role !== "toolResult" ? call("reply", { reportRef: match[1]!, threadKey: match[2]! }) : say("ok");
  });
  const telemetry = observedTelemetry();
  const first = [
    { key: "a", label: "Ship", result: "merges now", pros: "fast", cons: "risky" },
    { key: "b", label: "Hold", result: "waits for a fix", pros: "safe", cons: "slow", recommended: true },
  ];
  const revised = [
    { key: "a", label: "Ship today", result: "merges now", pros: "fast", cons: "risky", recommended: true },
    { key: "b", label: "Hold", result: "waits for a fix", pros: "safe", cons: "slow" },
  ];
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { core, messenger } = pivot;
    const trigger = await messenger.emit({ text: "work", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
    await whenAssigned(pivot, telemetry, ticketId);
    assert.equal((await core.report({ ticketId, state: "blocked", text: "blocked", interview: { questions: [{ text: "Which export format?", options: first }] } })).result, "accepted");
    const body = [{ kind: "markdown" as const, text: "The trade-offs changed." }];
    assert.equal((await core.report({ ticketId, state: "progress", text: "revised", interview: { questions: [{ text: "Which export format?", options: revised }] }, body })).result, "accepted");
    await waitUntil(() => messenger.sent.length >= 1, "the revised Report relayed");
    await pivot.probe.mainIdle();
    const relay = messenger.sent.at(-1)!;
    assert.match(relay.text, /1\. Ship today ★ · merges now/, "the relay carries the revised choices the Ticket now offers");
    assert.match(relay.text, /2\. Hold · waits for a fix/);
  });
});
