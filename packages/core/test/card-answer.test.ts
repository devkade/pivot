import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor, type FakeExecutor } from "@pivot/extension-api/testing";
import { cardMarker, type ThreadKey, type Trigger } from "@pivot/extension-api";
import { consoleTrigger, SOURCE, observedTelemetry, say, scripted, startPivot, whenAssigned, withTimeout, type Scripted, type Started } from "./kit.ts";
import { crashAt, fell, shield, TEST_OPTIONS } from "./recovery-kit.ts";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";

const OPTIONS = [
  { key: "a", label: "Ship", result: "merges now" },
  { key: "b", label: "Hold", result: "waits for a fix" },
  { key: "c", label: "Cancel", result: "closes the work" },
] as const;

const INTERVIEW = { questions: [{ text: "Which branch should I publish?", kind: "choice" as const, options: OPTIONS }] };

function replyTrigger(ticketId: string, thread: string, triggerId: string, text: string, pv: number): Trigger {
  return {
    source: SOURCE,
    triggerId,
    threadKeys: [thread as never],
    author: { id: "owner", name: "Owner" },
    text,
    addressed: true,
    receivedAt: 1_000,
    raw: {},
    cardReply: { ticketId, pv },
  };
}

interface World {
  readonly pivot: Started;
  readonly main: Scripted;
  readonly executor: FakeExecutor;
  readonly telemetry: ReturnType<typeof observedTelemetry>;
  readonly ticketId: string;
  readonly startThread: string;
  stop(): Promise<void>;
}

async function startQuestion(main = scripted(() => say("ok"))): Promise<World> {
  const telemetry = observedTelemetry();
  const executor = createFakeExecutor();
  const pivot = await startPivot({ main, executor, telemetry });
  try {
    const trigger = await pivot.messenger.emit({ text: "start work", addressed: false });
    const { ticketId, startThread } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
    await whenAssigned(pivot, telemetry, ticketId);
    return { pivot, main, executor, telemetry, ticketId, startThread, stop: () => pivot.stop() };
  } catch (error) {
    await pivot.stop();
    throw error;
  }
}

test("a verified owner's numbered choice 2 closes the question and delivers the resolved option without a Main turn", TEST_OPTIONS, async () => {
  const world = await startQuestion();
  const { pivot, main, executor, ticketId, startThread } = world;
  try {
    assert.equal((await pivot.core.report({ ticketId, state: "progress", text: "which branch?", interview: INTERVIEW })).result, "accepted");
    await withTimeout(pivot.probe.mainIdle(), "the question relay to settle");
    const calls = main.calls.length;

    const other = await pivot.core.receive({ ...replyTrigger(ticketId, pivot.messenger.channel, "wrong-thread", "2", 1), addressed: false });
    assert.notEqual(other.disposition.kind, "ticket");
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.questions.length, 1);
    const received = await pivot.core.receive(replyTrigger(ticketId, startThread, "answer-2", "2", 1));
    assert.equal(received.result, "accepted");
    assert.deepEqual(received.disposition, { kind: "ticket", ticketId });
    assert.equal(received.delivery, "delivered");
    await executor.settle();
    assert.deepEqual((await pivot.core.read({ kind: "ticket", ticketId }))?.questions, []);
    assert.ok(executor.delivered.some((entry) => entry.ticketId === ticketId && String(entry.input).includes("선택: Hold")), JSON.stringify(executor.delivered));
    assert.equal(main.calls.length, calls, "no Main model call for the numbered answer");

    const again = await pivot.core.receive(replyTrigger(ticketId, startThread, "answer-2", "2", 1));
    assert.equal(again.result, "duplicate");
    assert.equal(again.delivery, "delivered");
    assert.equal(executor.delivered.filter((entry) => entry.ticketId === ticketId).length, 1, "a duplicate closes and delivers once");
    assert.equal(main.calls.length, calls, "a duplicate sends nothing to Main");
  } finally {
    await world.stop();
  }
});

test("a non-grammar reply, a reply with no open question, and an ambiguous multi-question reply stay ordinary Main messages", TEST_OPTIONS, async () => {
  const world = await startQuestion();
  const { pivot, main, ticketId, startThread } = world;
  try {
    assert.equal((await pivot.core.report({ ticketId, state: "progress", text: "which?", interview: INTERVIEW })).result, "accepted");
    await withTimeout(pivot.probe.mainIdle(), "relay");
    const beforeInvalid = main.calls.length;
    const invalid = await pivot.core.receive(replyTrigger(ticketId, startThread, "invalid", "2번으로 할게요, 나머지는 알아서", 1));
    assert.equal(invalid.disposition.kind, "main-session");
    await withTimeout(pivot.probe.mainIdle(), "invalid message relay");
    assert.equal(main.calls.length, beforeInvalid + 1);
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.questions.length, 1, "the question stays open");

    assert.equal((await pivot.core.report({ ticketId, state: "progress", text: "more choices", interview: { questions: [{ text: "Also which env?", options: OPTIONS.slice(0, 2) }] } })).result, "accepted");
    await withTimeout(pivot.probe.mainIdle(), "second relay");
    const beforeAmbiguous = main.calls.length;
    const ambiguous = await pivot.core.receive(replyTrigger(ticketId, startThread, "ambiguous", "1", 2));
    assert.equal(ambiguous.disposition.kind, "main-session", "two open questions make a bare number ambiguous");
    await withTimeout(pivot.probe.mainIdle(), "ambiguous message relay");
    assert.equal(main.calls.length, beforeAmbiguous + 1);
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.questions.length, 2, "nothing closed on the ambiguous reply");
  } finally {
    await world.stop();
  }
});

test("a stale card generation closes nothing and leaves one current-card line in chat, once per duplicate", TEST_OPTIONS, async () => {
  const world = await startQuestion();
  const { pivot, main, executor, telemetry, ticketId, startThread } = world;
  try {
    assert.equal((await pivot.core.report({ ticketId, state: "progress", text: "old card", interview: INTERVIEW })).result, "accepted");
    await withTimeout(pivot.probe.mainIdle(), "first relay");
    const revised = { questions: [{ text: "Which branch should I publish?", kind: "choice" as const, options: [
      { key: "a", label: "Ship today", result: "merges now" },
      { key: "b", label: "Wait", result: "waits for a fix" },
    ] }] };
    assert.equal((await pivot.core.report({ ticketId, state: "progress", text: "new card", interview: revised })).result, "accepted");
    await withTimeout(pivot.probe.mainIdle(), "second relay");
    await assert.rejects(pivot.core.receive(consoleTrigger("old-console", "선택: Ship"), {
      deliverTo: ticketId, answers: ["q1"], answerReportSeq: 1,
    }), /question card changed/);
    const calls = main.calls.length;

    const stale = await pivot.core.receive(replyTrigger(ticketId, startThread, "stale-3", "3", 1));
    assert.equal(stale.result, "accepted");
    assert.equal(stale.disposition.kind, "filtered");
    await telemetry.waitFor(async () => pivot.messenger.posts(startThread as ThreadKey).some((post) => post.text.includes("바뀌었습니다")), "the stale notice in chat");
    const notices = pivot.messenger.posts(startThread as ThreadKey).filter((post) => post.text.includes("바뀌었습니다"));
    assert.equal(notices.length, 1);
    assert.match(notices[0]!.text, /지금 열려 있는 질문/);
    assert.match(notices[0]!.text, /1\. Ship today/);
    assert.match(notices[0]!.text, /2\. Wait/);
    assert.equal(main.calls.length, calls, "a stale reply gets no Main turn");
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.questions.length, 1, "nothing closed");
    assert.equal(executor.delivered.length, 0, "nothing delivered to the Executor");

    const again = await pivot.core.receive(replyTrigger(ticketId, startThread, "stale-3", "3", 1));
    assert.equal(again.result, "duplicate");
    assert.equal(pivot.messenger.posts(startThread as ThreadKey).filter((post) => post.text.includes("바뀌었습니다")).length, 1, "the chat line is sent once");
  } finally {
    await world.stop();
  }
});

test("a numbered reply after its question closed is an ordinary message, not a second answer", TEST_OPTIONS, async () => {
  const world = await startQuestion();
  const { pivot, main, executor, telemetry, ticketId, startThread } = world;
  try {
    assert.equal((await pivot.core.report({ ticketId, state: "progress", text: "which?", interview: INTERVIEW })).result, "accepted");
    await withTimeout(pivot.probe.mainIdle(), "relay");
    assert.equal((await pivot.core.receive(replyTrigger(ticketId, startThread, "answer-b", "2", 1))).delivery, "delivered");
    await telemetry.waitFor(async () => executor.delivered.length === 1, "the first answer");
    assert.deepEqual((await pivot.core.read({ kind: "ticket", ticketId }))?.questions, []);

    const beforeNoQuestion = main.calls.length;
    const ordinary = await pivot.core.receive(replyTrigger(ticketId, startThread, "no-question", "2", 1));
    assert.equal(ordinary.disposition.kind, "main-session", "no open question means an ordinary message");
    await withTimeout(pivot.probe.mainIdle(), "ordinary relay");
    assert.equal(main.calls.length, beforeNoQuestion + 1);
    assert.equal(executor.delivered.length, 1);
  } finally {
    await world.stop();
  }
});

test("renderInterviewText returns the numbered card and number map used by the relay", async () => {
  const { renderInterviewText, lowerInterviewSurface, checkInterviewInput } = await import("../src/interview-surface.ts");
  const surface = lowerInterviewSurface({
    ticketId: "T1",
    seq: 7,
    interview: checkInterviewInput({ title: "Publish?", ...INTERVIEW }),
    questions: [{ id: "q7", blocking: false }],
  });
  const rendered = renderInterviewText(surface, { ticketId: "T1", seq: 7, ko: false });
  assert.match(rendered.text, /Publish\?/);
  assert.match(rendered.text, /1\. Ship · merges now/);
  assert.match(rendered.text, /2\. Hold · waits for a fix/);
  assert.match(rendered.text, /3\. Cancel · closes the work/);
  assert.deepEqual([...rendered.map.values()].map((target) => [target.number, target.questionId, target.key]), [
    [1, "q7", "a"],
    [2, "q7", "b"],
    [3, "q7", "c"],
  ]);
  assert.equal(rendered.pv, 7);
  assert.equal(cardMarker("T1", 7), "[[pivot-card T1:7]]");
});

test("a crash after the answer commit is completed by the duplicate retry without a second delivery", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const executor = createFakeExecutor();
  const base = new MemoryStorage();
  const crash = crashAt("receive.after-handover-commit");
  const telemetry = observedTelemetry();
  const first = await startPivot({ main, executor, telemetry, storage: crash.wrap(base), testHooks: crash.hooks });
  let ticketId = "";
  let startThread = "";
  try {
    const trigger = await first.messenger.emit({ text: "start work", addressed: false });
    ({ ticketId, startThread } = await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" }));
    await whenAssigned(first, telemetry, ticketId);
    assert.equal((await first.core.report({ ticketId, state: "progress", text: "which?", interview: INTERVIEW })).result, "accepted");
    await assert.rejects(first.core.receive(replyTrigger(ticketId, startThread, "answer-crash", "2", 1)), /crash at receive\.after-handover-commit/);
    await fell(first, crash);
  } finally {
    await first.stop();
  }
  assert.deepEqual((await first.messenger.restart().posts(startThread as never)).length >= 0, true);
  const second = await startPivot({ main, executor, telemetry: observedTelemetry(), storage: shield(base), messenger: first.messenger.restart() });
  try {
    const replay = await second.core.receive(replyTrigger(ticketId, startThread, "answer-crash", "1", 1));
    assert.equal(replay.result, "duplicate");
    assert.equal(replay.delivery, "delivered");
    assert.deepEqual((await second.core.read({ kind: "ticket", ticketId }))?.questions, [], "the retried answer closes the question");
    assert.match(String(executor.delivered[0]?.input), /선택: Hold/);
    assert.equal(executor.delivered.filter((entry) => entry.ticketId === ticketId).length, 1, "the retry delivers the answer once");
  } finally {
    await second.stop();
  }
});

test("a text question answers by number with direct text, and a choice number with a comment carries both", TEST_OPTIONS, async () => {
  const world = await startQuestion();
  try {
    assert.equal((await world.pivot.core.report({ ticketId: world.ticketId, state: "progress", text: "name?", question: "What name should I use?" })).result, "accepted");
    await withTimeout(world.pivot.probe.mainIdle(), "the text question relay");
    assert.equal((await world.pivot.core.receive(replyTrigger(world.ticketId, world.startThread, "text-answer", "1: Ada", 1))).delivery, "delivered");
    await withTimeout(world.telemetry.waitFor(async () => world.executor.delivered.some((entry) => String(entry.input).includes("Ada")), "the text answer delivery"), "the text answer");
    assert.deepEqual((await world.pivot.core.read({ kind: "ticket", ticketId: world.ticketId }))?.questions, []);

    assert.equal((await world.pivot.core.report({ ticketId: world.ticketId, state: "progress", text: "which?", interview: INTERVIEW })).result, "accepted");
    await withTimeout(world.pivot.probe.mainIdle(), "the choice relay");
    assert.equal((await world.pivot.core.receive(replyTrigger(world.ticketId, world.startThread, "choice-note", "2: tomorrow", 2))).delivery, "delivered");
    await withTimeout(world.telemetry.waitFor(async () => world.executor.delivered.some((entry) => String(entry.input).includes("선택: Hold / 추가 의견: tomorrow")), "the choice with comment delivery"), "the commented choice");
    assert.deepEqual((await world.pivot.core.read({ kind: "ticket", ticketId: world.ticketId }))?.questions, []);
  } finally {
    await world.stop();
  }
});

test("one card resolves distinct questions together and rejects mixed valid and unknown numbers atomically", TEST_OPTIONS, async () => {
  const world = await startQuestion();
  const { pivot, ticketId, startThread, executor } = world;
  try {
    const interview = { questions: [...INTERVIEW.questions, { text: "Next?", options: OPTIONS }] };
    await pivot.core.report({ ticketId, state: "progress", text: "both", interview });
    await pivot.probe.mainIdle();
    assert.equal((await pivot.core.receive(replyTrigger(ticketId, startThread, "bad", "2 7", 1))).disposition.kind, "main-session");
    assert.equal((await pivot.core.receive(replyTrigger(ticketId, startThread, "both", "2 4 2", 1))).delivery, "delivered");
    await executor.settle();
    assert.deepEqual((await pivot.core.read({ kind: "ticket", ticketId }))?.questions, []);
    assert.equal(executor.delivered.length, 1);
    assert.deepEqual(String(executor.delivered[0]?.input).match(/선택: [A-Za-z]+/g), ["선택: Hold", "선택: Ship"]);
  } finally {
    await world.stop();
  }
});

test("a partial close keeps canonical card numbers: reply 3 picks the first remaining option, and a text question keeps its number", TEST_OPTIONS, async () => {
  const world = await startQuestion();
  const { pivot, executor, telemetry, ticketId, startThread } = world;
  try {
    const interview = {
      questions: [
        { text: "First choice?", kind: "choice" as const, options: [
          { key: "a", label: "A", result: "alpha" },
          { key: "b", label: "B", result: "beta" },
        ] },
        { text: "Second choice?", kind: "choice" as const, options: [
          { key: "c", label: "FirstRemaining", result: "gamma" },
          { key: "d", label: "SecondRemaining", result: "delta" },
          { key: "e", label: "ThirdRemaining", result: "epsilon" },
        ] },
      ],
    };
    assert.equal((await pivot.core.report({ ticketId, state: "progress", text: "two choices", interview })).result, "accepted");
    await withTimeout(pivot.probe.mainIdle(), "the two-question card relay");
    assert.equal((await pivot.core.receive(consoleTrigger("close-first", "close first via console"), { deliverTo: ticketId, answers: ["q1"] })).delivery, "delivered");
    await telemetry.waitFor(async () => (await pivot.core.read({ kind: "ticket", ticketId }))?.questions.length === 1, "only the second question open");

    const reply = await pivot.core.receive(replyTrigger(ticketId, startThread, "partial-3", "3", 1));
    assert.equal(reply.delivery, "delivered");
    await executor.settle();
    const delivered = executor.delivered.map((entry) => String(entry.input)).join("\n");
    assert.ok(delivered.includes("선택: FirstRemaining"), delivered);
    assert.ok(!delivered.includes("ThirdRemaining"), "number 3 is the displayed number of the first remaining option, not a local index");
    assert.deepEqual((await pivot.core.read({ kind: "ticket", ticketId }))?.questions, []);

    const textInterview = {
      questions: [
        { text: "Which mode?", kind: "choice" as const, options: [
          { key: "x", label: "Fast", result: "quick" },
          { key: "y", label: "Safe", result: "careful" },
        ] },
        { text: "What name?", kind: "text" as const },
      ],
    };
    assert.equal((await pivot.core.report({ ticketId, state: "progress", text: "choice and name", interview: textInterview })).result, "accepted");
    await withTimeout(pivot.probe.mainIdle(), "the choice and text card relay");
    const open = (await pivot.core.read({ kind: "ticket", ticketId }))?.questions ?? [];
    const first = open.find((question) => question.text === "Which mode?");
    const second = open.find((question) => question.text === "What name?");
    assert.ok(first && second);
    assert.equal((await pivot.core.receive(consoleTrigger("close-mode", "close mode via console"), { deliverTo: ticketId, answers: [first.id] })).delivery, "delivered");
    const stale = await pivot.core.receive(replyTrigger(ticketId, startThread, "old-choice", "1", 1));
    assert.equal(stale.disposition.kind, "filtered");
    await telemetry.waitFor(async () => pivot.messenger.posts(startThread as ThreadKey).some(post => post.text.includes("3. What name?")), "stale notice keeps the text slot");
    const textReply = await pivot.core.receive(replyTrigger(ticketId, startThread, "partial-text-3", "3: Ada", 2));
    assert.equal(textReply.delivery, "delivered");
    await executor.settle();
    assert.ok(executor.delivered.some((entry) => String(entry.input).includes("Ada")), JSON.stringify(executor.delivered));
    assert.deepEqual((await pivot.core.read({ kind: "ticket", ticketId }))?.questions, []);
  } finally {
    await world.stop();
  }
});
