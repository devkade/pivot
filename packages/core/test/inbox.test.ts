// The Inbox's handled state: what opening a Report does to it, what the 처리 action and a reply to Main do, what undo and
// set-aside keep, and the one deploy sweep that closes the backlog. The rules are the person-visible ones from
// research/pivot-inbox-design/decisions.md; the durable part is InboxMarksDoc, which a phone and a desktop share. A
// reading is quiet: it records the handling and sends nothing, because a note would wake the run that just reported.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { CTX } from "../src/ctx.ts";
import { execForQuestions, periodsSettled, QUESTION, rep, viewOf, waitStatus, withAttention } from "./attention-kit.ts";
import { observedTelemetry, scripted, say, SOURCE, startPivot, withTimeout } from "./kit.ts";
import { resume } from "./stop-kit.ts";
import { profileExecutor, shield, TEST_OPTIONS } from "./recovery-kit.ts";

const latestOf = async (pivot: Parameters<typeof viewOf>[0], ticketId: string) => (await pivot.core.read({ kind: "ticket", ticketId }))?.latestReport;

test("interim Reports stay in Main and history without Inbox marks, even when they ask questions", TEST_OPTIONS, async () => {
  for (const state of ["progress", "idle", "blocked"] as const) {
    const exec = execForQuestions(() => say("working"));
    await withAttention({ exec }, async ({ pivot, ticket, main }) => {
      const { ticketId } = await ticket();
      await exec.whenCalls(1);
      await pivot.core.report({ ticketId, state, text: `${state} interim update` });
      await main.whenRelays(1);
      assert.match(main.relays()[0]!.body, new RegExp(`${state} interim update`));
      const entries = await pivot.core.entries({ conversation: "main", limit: 20 });
      assert.ok(entries.items.some((entry) => entry.report?.ticketId === ticketId && entry.report.text === `${state} interim update`));
      for (const action of [{ kind: "seen" }, { kind: "handle", how: "explicit" }] as const) {
        const marks = await pivot.core.inbox({ ...action, ticketId });
        assert.equal(marks.marks[ticketId], undefined, `${state} is not an Inbox Report, including an implicit blocked question`);
      }
      if (state === "blocked") assert.equal((await viewOf(pivot, ticketId)).questions.length, 1, "the implicit question stays open");
    });
  }
});

test("kickoff heartbeats remain in Main and history but cannot become Inbox marks; later notes stay Main-only", TEST_OPTIONS, async () => {
  const exec = execForQuestions(() => say("working"));
  const clock = { t: Date.now() };
  await withAttention({ exec, now: () => clock.t }, async ({ pivot, main, telemetry }) => {
    const trigger = await pivot.messenger.emit({ text: "start kickoff work", addressed: false });
    const { ticketId, startThread } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "kickoff work" });
    await exec.whenCalls(1);
    await pivot.core.progress({ ticketId, step: "inspect then verify" });
    const latest = await latestOf(pivot, ticketId);
    assert.equal(latest?.heartbeat, true);
    const cards = await pivot.core.read({ kind: "tickets" });
    assert.equal(cards.items.find((card) => card.ticketId === ticketId)?.latestReport?.heartbeat, true);
    await main.whenRelays(1);
    assert.match(main.relays()[0]!.body, /inspect then verify/);
    const entries = await pivot.core.entries({ conversation: "main", limit: 20 });
    assert.equal(entries.items.find((entry) => entry.report?.ticketId === ticketId)?.report?.heartbeat, true, "Main history retains the kickoff Report");
    const seen = await pivot.core.inbox({ kind: "seen", ticketId });
    assert.equal(seen.marks[ticketId]?.handled ?? null, null);
    assert.equal(seen.marks[ticketId]?.seen ?? null, null);
    clock.t += 180_000;
    await pivot.core.progress({ ticketId, step: "inspection", note: "a partial result is ready" });
    assert.equal((await latestOf(pivot, ticketId))?.heartbeat, undefined);
    assert.equal((await pivot.core.inbox({ kind: "seen", ticketId })).marks[ticketId]?.handled ?? null, null);
    await pivot.core.report({ ticketId, state: "ready", text: "finished first period" });
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "first period sealed");
    await resume(pivot, ticketId, startThread);
    await exec.whenCalls(2);
    await assert.rejects(pivot.core.progress({ ticketId, step: "too soon after resume" }), /180 seconds remain/, "the interval survives the next Ticket period");
    clock.t += 180_000;
    await pivot.core.progress({ ticketId, step: "starting the follow-up" });
    assert.ok((await latestOf(pivot, ticketId))!.seq! > 3, "the ticket-wide sequence does not restart at one");
    assert.equal((await latestOf(pivot, ticketId))?.heartbeat, true, "a resumed period gets its own kickoff despite the ticket-wide sequence");
  });
});

test("notes and explicit progress before the first heartbeat never become arrivals", TEST_OPTIONS, async () => {
  for (const first of ["note", "report"] as const) {
    const exec = execForQuestions(() => say("working"));
    await withAttention({ exec }, async ({ pivot, ticket }) => {
      const { ticketId } = await ticket();
      await exec.whenCalls(1);
      if (first === "note") await pivot.core.progress({ ticketId, step: "inspect", note: "the premise changed" });
      else await pivot.core.report({ ticketId, state: "progress", text: "explicit progress" });
      assert.equal((await latestOf(pivot, ticketId))?.heartbeat, undefined);
      // Explicit reports do not restart the heartbeat throttle; a note does. The classification is independent of it.
      if (first === "report") {
        await assert.rejects(pivot.core.progress({ ticketId, step: "first heartbeat after report" }), /180 seconds remain/);
        const seen = await pivot.core.inbox({ kind: "seen", ticketId });
        assert.equal(seen.marks[ticketId]?.handled ?? null, null, "neither explicit progress nor heartbeat is an Inbox mark target");
      }
    });
  }
});

test("progress questions retain their Report reference and Inbox marks while ordinary progress does not", TEST_OPTIONS, async () => {
  for (const payload of [
    { question: QUESTION },
    { interview: { questions: [{ text: QUESTION, kind: "choice" as const, options: [{ key: "a", label: "A", result: "Use A" }, { key: "b", label: "B", result: "Use B" }] }] } },
  ]) {
    const exec = execForQuestions(() => say("working"));
    await withAttention({ exec }, async ({ pivot, ticket }) => {
      const { ticketId } = await ticket();
      await exec.whenCalls(1);
      await pivot.core.report({ ticketId, state: "progress", text: "work continues; please decide", ...payload });
      const view = await viewOf(pivot, ticketId);
      assert.equal(view.status, "attention");
      assert.equal(view.questions?.length, 1);
      const entries = await pivot.core.entries({ conversation: "main", limit: 20 });
      const report = entries.items.find((entry) => entry.report?.ticketId === ticketId)?.report;
      assert.ok(report?.interview, "both plain and choice questions expose a structured Interview");
      const seen = await pivot.core.inbox({ kind: "seen", ticketId });
      assert.equal(seen.marks[ticketId]?.seen?.seq, view.latestReport?.seq);
      assert.equal(seen.marks[ticketId]?.handled?.state, "progress", "question Reports remain valid mark targets");
    });
  }
});

test("IN1: a idle Report is handled by opening it, and only a result Report waits for 처리", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "idle", text: "halfway there" }) : undefined));
  await withAttention({ exec }, async (world) => {
    const { pivot, telemetry } = world;
    const { ticketId } = await world.ticket();
    await telemetry.waitFor(async () => (await latestOf(pivot, ticketId)) !== undefined, "the idle Report to be accepted");
    assert.deepEqual((await pivot.core.read({ kind: "inbox" })).marks[ticketId], undefined, "a Report nobody opened has no mark");

    const seen = await pivot.core.inbox({ kind: "seen", ticketId });
    const mark = seen.marks[ticketId];
    assert.equal(mark?.handled?.how, "read", "opening a idle Report handled it");
    assert.equal(mark?.seen?.seq, 1);
    assert.equal(mark?.handled?.text, "halfway there", "the handled view keeps the summary");

    // A repeat, or a page that names another Report, sends nothing and changes nothing.
    const again = await pivot.core.inbox({ kind: "seen", ticketId });
    assert.deepEqual(again.marks[ticketId], mark);
    const stale = await pivot.core.inbox({ kind: "seen", ticketId, report: { receivedAt: 1 } });
    assert.deepEqual(stale.marks[ticketId], mark, "a stale page does not mark the Report it did not see");

    const unread = await pivot.core.inbox({ kind: "unread", ticketId });
    assert.equal(unread.marks[ticketId]?.seen, null, "unread clears the opening");
    assert.equal(unread.marks[ticketId]?.handled, null, "and returns a idle Report to the list with it");
  });
});

test("IN2: a ready Report is read on opening and handled only by 처리; a reply to Main counts too", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "ready", text: "the work is done" }) : undefined));
  await withAttention({ exec }, async (world) => {
    const { pivot, telemetry } = world;
    const { ticketId } = await world.ticket();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the Ticket to complete");

    const seen = await pivot.core.inbox({ kind: "seen", ticketId });
    assert.equal(seen.marks[ticketId]?.seen?.seq, 1, "opening marked it read");
    assert.equal(seen.marks[ticketId]?.handled, null, "a result Report stays in the list until 처리");

    const handled = await pivot.core.inbox({ kind: "handle", ticketId, how: "explicit" });
    assert.equal(handled.marks[ticketId]?.handled?.how, "explicit");
    assert.equal(handled.marks[ticketId]?.handled?.state, "ready");
    assert.equal(handled.marks[ticketId]?.handled?.text, "the work is done");

    const undone = await pivot.core.inbox({ kind: "unhandle", ticketId });
    assert.equal(undone.marks[ticketId]?.handled, null);
    assert.equal(undone.marks[ticketId]?.seen?.seq, 1, "undo brings it back read, not fresh");

    const replied = await pivot.core.inbox({ kind: "handle", ticketId, how: "reply" });
    assert.equal(replied.marks[ticketId]?.handled?.how, "reply", "a reply to Main handled it too");
  });
});

test("IN3: an open question can be set aside and brought back", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "idle", text: "a question first", question: QUESTION }) : undefined));
  await withAttention({ exec }, async (world) => {
    const { pivot, telemetry } = world;
    const { ticketId } = await world.ticket();
    await waitStatus(pivot, telemetry, ticketId, "attention");
    const [question] = (await viewOf(pivot, ticketId)).questions;
    assert.ok(question?.id !== undefined);

    // Reading the Report that carries the question answers nothing: the question stays open and the Ticket keeps waiting.
    const read = await pivot.core.inbox({ kind: "seen", ticketId });
    assert.equal(read.marks[ticketId]?.handled?.how, "read", "the Report was read");
    assert.deepEqual((await viewOf(pivot, ticketId)).questions.map((item) => item.id), [question.id], "the question is still open");
    assert.equal((await viewOf(pivot, ticketId)).status, "attention", "and the Ticket still waits on it");

    const aside = await pivot.core.inbox({ kind: "aside", ticketId, questionId: question.id });
    assert.deepEqual(aside.marks[ticketId]?.aside, [question.id]);
    assert.deepEqual((await viewOf(pivot, ticketId)).questions.map((item) => item.id), [question.id], "the question stays open, unanswered");
    assert.deepEqual((await pivot.core.inbox({ kind: "aside", ticketId, questionId: question.id })).marks[ticketId]?.aside, [question.id], "a repeat changes nothing");

    const back = await pivot.core.inbox({ kind: "unaside", ticketId, questionId: question.id });
    assert.deepEqual(back.marks[ticketId]?.aside, []);
  });
});

test("IN4: reading a Report that is not a result handles it and sends nothing to Main or the Executor", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "idle", text: "halfway there" }) : undefined));
  await withAttention({ exec }, async (world) => {
    const { pivot, executor, telemetry, main } = world;
    const { ticketId } = await world.ticket();
    await telemetry.waitFor(async () => (await latestOf(pivot, ticketId)) !== undefined, "the idle Report to be accepted");
    await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying the Report");
    const mainCalls = main.calls.length;
    const execCalls = exec.calls.length;

    const seen = await pivot.core.inbox({ kind: "seen", ticketId });
    assert.equal(seen.marks[ticketId]?.handled?.how, "read", "the mark still says the reading handled it");
    assert.equal(seen.marks[ticketId]?.seen?.seq, 1, "and that the Report was opened");

    // The reading is the whole of the handling, so nothing is sent: Main's context is spared a note it must read, and the
    // run that reported is not woken to answer it (which is what starts the read-and-report loop).
    await withTimeout(pivot.probe.mainIdle(), "Main to settle");
    assert.equal(main.calls.length, mainCalls, "Main made no turn for a note");
    const messages = await pivot.probe.mainMessages();
    assert.deepEqual(
      messages.filter((message) => message.role === "user" && message.text.includes("[inbox]")),
      [],
      "Main was told nothing",
    );
    assert.equal(executor.deliveries.length, 0, "the Executor was handed nothing");
    assert.equal(exec.calls.length, execCalls, "and its model made no request");

    // A repeat, and a second read after the settle, still send nothing, and no reading started another Report.
    assert.deepEqual((await pivot.core.inbox({ kind: "seen", ticketId })).marks[ticketId], seen.marks[ticketId]);
    assert.equal(executor.deliveries.length, 0);
    assert.equal((await latestOf(pivot, ticketId))?.seq, 1, "the Report the reading handled is still the newest one");
  });
});

test("IN5: the explicit 처리 still tells Main, and the Ticket's Executor while its period is open", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "idle", text: "halfway there" }) : undefined));
  await withAttention({ exec }, async (world) => {
    const { pivot, executor, telemetry } = world;
    const { ticketId } = await world.ticket();
    await telemetry.waitFor(async () => (await latestOf(pivot, ticketId)) !== undefined, "the idle Report to be accepted");
    // Put the reading aside so the decision to handle it is the person's own, on a Report whose period is still open.
    await pivot.core.inbox({ kind: "seen", ticketId });
    await pivot.core.inbox({ kind: "unhandle", ticketId });

    const handled = await pivot.core.inbox({ kind: "handle", ticketId, how: "explicit" });
    assert.equal(handled.marks[ticketId]?.handled?.how, "explicit");
    await withTimeout(executor.whenDelivered(1), "the Executor's note");
    assert.match(executor.deliveries[0]!.input, /handled your report \(idle\)/);
    await withTimeout(pivot.probe.mainIdle(), "Main to read the note");
    const messages = await pivot.probe.mainMessages();
    assert.ok(
      messages.some((message) => message.role === "user" && message.text.includes("[inbox]")),
      "Main was told which Report was handled",
    );
  });
});

test("IN5b: 확인함 handles a result Report quietly: nothing goes to Main or the Executor", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "ready", text: "the work is done" }) : undefined));
  await withAttention({ exec }, async (world) => {
    const { pivot, executor, telemetry, main } = world;
    const { ticketId } = await world.ticket();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the Ticket to complete");
    await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying the Report");
    const mainCalls = main.calls.length;

    const handled = await pivot.core.inbox({ kind: "handle", ticketId, how: "read" });
    assert.equal(handled.marks[ticketId]?.handled?.how, "read", "the result Report left the list");
    assert.equal(handled.marks[ticketId]?.seen?.seq, 1, "and counts as read");

    await withTimeout(pivot.probe.mainIdle(), "Main to settle");
    assert.equal(main.calls.length, mainCalls, "Main made no turn for a note");
    assert.deepEqual((await pivot.probe.mainMessages()).filter((message) => message.role === "user" && message.text.includes("[inbox]")), [], "Main was told nothing");
    assert.equal(executor.deliveries.length, 0, "the Executor was handed nothing");
  });
});

test("IN6: opening the upgraded store marks the backlog handled once, and later Reports start unhandled", TEST_OPTIONS, async () => {
  const base = new MemoryStorage();
  const storage = shield(base);
  const main = scripted(() => say("ok"));
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "ready", text: "the backlog Report" }) : undefined));
  const executor = profileExecutor({ submit: true });
  const firstTelemetry = observedTelemetry();

  const first = await startPivot({ main, exec, executor: executor.extension, storage, telemetry: firstTelemetry });
  const triggerId = (await first.messenger.emit({ text: "please finish" })).triggerId;
  const { ticketId } = await first.core.createTicket({ source: SOURCE, triggerId, brief: "finish it" });
  await withTimeout(firstTelemetry.waitFor(periodsSettled(first, ticketId, 1), "the Ticket to complete"), "the backlog Ticket");
  assert.deepEqual((await first.core.read({ kind: "inbox" })).marks[ticketId], undefined, "the sweep ran before this Report existed");
  await first.stop();
  // The store as the build before this one left it: a Ticket with a Report, and no Inbox document at all.
  const wiped = await base.scanDocuments({ scope: { kind: "session" }, at: "current", kind: "pivot.inbox-marks" }, 10, undefined, CTX);
  const retired = await base.commit(
    [wiped.items.map((record) => ({ type: "document.retire" as const, id: record.id }))],
    () => {},
    CTX,
  );
  assert.equal(retired.kind, "stored");

  // Opening the store is the deploy: the one Report already waiting is marked handled as `bulk`.
  const secondTelemetry = observedTelemetry();
  const second = await startPivot({ main, exec, executor: executor.extension, storage, telemetry: secondTelemetry, messenger: first.messenger.restart() });
  try {
    const swept = (await second.core.read({ kind: "inbox" })).marks[ticketId];
    assert.equal(swept?.handled?.how, "bulk");
    assert.equal(swept?.handled?.text, "the backlog Report");

    // A Report accepted after the sweep starts unhandled.
    const next = (await second.messenger.emit({ text: "one more" })).triggerId;
    const created = await second.core.createTicket({ source: SOURCE, triggerId: next, brief: "one more thing" });
    await withTimeout(
      secondTelemetry.waitFor(async () => (await second.core.read({ kind: "ticket", ticketId: created.ticketId }))?.latestReport !== undefined, "the second Report"),
      "the second Ticket's Report",
    );
    assert.equal((await second.core.read({ kind: "inbox" })).marks[created.ticketId], undefined, "a Report after the sweep starts fresh");
  } finally {
    await second.stop();
  }
});
