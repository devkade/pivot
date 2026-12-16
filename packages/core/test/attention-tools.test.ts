import assert from "node:assert/strict";
import { test } from "node:test";
import { statusEmphasisPrefix } from "@pivot/extension-api";
import fc from "fast-check";
import { CoreError } from "../src/errors.ts";
import {
  ANSWER_TEXT,
  BLOCKING_QUESTION,
  execForQuestions,
  parseStatusLine,
  QUESTION,
  rep,
  type ReportArgs,
  resultFor,
  round,
  selfCheckExecutor,
  statusOf,
  viewOf,
  waitStatus,
  withAttention,
} from "./attention-kit.ts";
import { deferred, say, SOURCE, withTimeout } from "./kit.ts";
import { periodsSettled } from "./follow-kit.ts";
import { profileExecutor, TEST_OPTIONS } from "./recovery-kit.ts";

test("MX1/MX4: a mixed round of Reports runs in call order, relays in order, and does not end the run (A1, spike R1)", TEST_OPTIONS, async () => {
  const clock = { t: Date.now() };
  const exec = execForQuestions(({ first, toolResults }) => {
    if (first) return round({ state: "blocked", text: "cannot go on without the range", question: BLOCKING_QUESTION }, { state: "progress", text: "still working on the rest" });
    if (toolResults === 2) {
      clock.t += 180_000;
      return rep({ state: "progress", text: "a later progress" });
    }
    return undefined;
  });
  await withAttention({ exec, now: () => clock.t }, async ({ pivot, main, telemetry, ticket }) => {
    const { ticketId } = await ticket();
    await withTimeout(exec.whenCalls(3), "the run's two further requests");
    await withTimeout(main.whenRelays(3), "three relayed Reports");

    assert.deepEqual(exec.toolResultsAt, [0, 2, 3], "the next request follows after both results of the round");
    const relays = main.relays();
    assert.deepEqual(
      relays.map((relay) => relay.body),
      [
        `${statusEmphasisPrefix("blocked", "cannot go on without the range", "en")}cannot go on without the range`,
        "still working on the rest",
        "a later progress",
      ],
      "relays arrive in call order",
    );
    assert.deepEqual(
      relays.map((relay) => relay.lines.status),
      ["blocked", "blocked", "blocked"],
    );
    await waitStatus(pivot, telemetry, ticketId, "blocked");
    const view = await viewOf(pivot, ticketId);
    assert.deepEqual(
      view.questions.map(({ text, blocking }) => ({ text, blocking })),
      [{ text: BLOCKING_QUESTION, blocking: true }],
      "a later progress did not clear it",
    );
  });
});

test("MX1b: progress with a question, then a plain progress in one round: attention, one item, two relays", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) =>
    first ? round({ state: "progress", text: "did the easy part", question: QUESTION }, { state: "progress", text: "and more" }) : undefined,
  );
  await withAttention({ exec }, async ({ pivot, main, ticket }) => {
    const { ticketId } = await ticket();
    await withTimeout(main.whenRelays(2), "two relayed Reports");
    await withTimeout(exec.whenCalls(2), "the request after the round");
    assert.equal(exec.toolResultsAt[1], 2, "the next request comes after both results");
    assert.deepEqual(
      main.relays().map((relay) => [relay.body, relay.lines.questions.length]),
      [
        [`${statusEmphasisPrefix("progress", "did the easy part", "en")}did the easy part`, 1],
        ["and more", 0],
      ],
    );
    const view = await viewOf(pivot, ticketId);
    assert.equal(view.status, "attention");
    assert.equal(view.questions.length, 1);
  });
});

test("MX2: blocked and idle in one round: blocked dominates; the answer returns the Ticket to working", TEST_OPTIONS, async () => {
  const hold = deferred();
  const exec = execForQuestions(async ({ first, last }) => {
    if (first) return round({ state: "blocked", text: "need the range" }, { state: "idle", text: "nothing else to do" });
    if (last.role === "user") await hold.promise;
    return undefined;
  });
  await withAttention({ exec }, async ({ pivot, telemetry, ticket, say }) => {
    const { ticketId, startThread } = await ticket();
    await withTimeout(exec.whenCalls(2), "the closing request");
    await waitStatus(pivot, telemetry, ticketId, "blocked");
    const view = await viewOf(pivot, ticketId);
    assert.deepEqual(
      view.questions.map(({ text, blocking }) => ({ text, blocking })),
      [{ text: "need the range", blocking: true }],
      "the blocked text became the blocking item (D4)",
    );

    await say(startThread, `ANSWER:${ticketId} ${ANSWER_TEXT}`);
    await waitStatus(pivot, telemetry, ticketId, "working");
    hold.resolve();
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the Ticket to complete and seal");
  });
});

test("MX3: idle then progress in one round: working", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? round({ state: "idle", text: "waiting for the build" }, { state: "progress", text: "the build finished" }) : undefined));
  await withAttention({ exec }, async ({ pivot, main, ticket }) => {
    const { ticketId } = await ticket();
    await withTimeout(main.whenRelays(1), "the progress Report");
    await withTimeout(exec.whenCalls(2), "the request after the round");
    assert.deepEqual(main.relays().map((relay) => relay.body), ["the build finished"]);
    assert.equal(await statusOf(pivot, ticketId), "working");
  });
});

// A `progress` Report is not a result, so a run that sent one and stopped is asked again (ticket 4d1a98966bb7e16e: that
// assumption is what left a Ticket hanging). The question it opened survives until a Report ends the Ticket.
test("MX5: a run that ends after a progress Report with a question is waiting for the person, and is not nudged", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "progress", text: "did the easy part", question: QUESTION }) : undefined));
  const executor = selfCheckExecutor();
  await withAttention({ exec, executor }, async ({ pivot, main, ticket }) => {
    const { ticketId } = await ticket();
    await withTimeout(main.whenRelays(1), "the question relayed");
    await executor.whenIdle();
    await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying");
    assert.deepEqual(executor.nudges, [], "a question hands the decision to the person, so the run answered");
    assert.equal(await statusOf(pivot, ticketId), "attention", "the Ticket waits on the person, visibly");
    assert.deepEqual(
      main.relays().map((relay) => [relay.body, relay.lines.questions.length]),
      [[`${statusEmphasisPrefix("progress", "did the easy part", "en")}did the easy part`, 1]],
      "the question is relayed once, and no failed Report follows it",
    );
  });
});

test("MX5b: a run that ends after only a progress Report with no question is nudged once, and the result it then reports ends the Ticket", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "progress", text: "did the easy part" }) : undefined));
  const executor = selfCheckExecutor();
  await withAttention({ exec, executor }, async ({ pivot, main, telemetry, ticket }) => {
    const { ticketId } = await ticket();
    await withTimeout(exec.whenCalls(2), "the closing request");
    await executor.whenIdle();
    await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying");
    assert.deepEqual(executor.nudges, ["nudge:1:1"], "a progress Report that asks nothing leaves the run unreported, so the loop asks again");
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the Ticket to complete and seal");
    assert.equal(await statusOf(pivot, ticketId), "completed");
    assert.deepEqual(
      main.relays().map((relay) => relay.body),
      ["did the easy part", "RESULT:work"],
    );
  });
});

test("e723beac: only accepted Reports that answer the run count as reported", TEST_OPTIONS, async () => {
  const states = ["progress", "idle", "blocked", "failed", "ready", "dropped"] as const;
  const questions = ["absent", "empty", "whitespace", "substantive"] as const;
  const padding = fc.array(fc.constantFrom(" ", "\t", "\n", "\u00a0", "\u2003"), { minLength: 1, maxLength: 6 }).map((chars) => chars.join(""));
  await fc.assert(fc.asyncProperty(fc.constantFrom(...states), fc.constantFrom(...questions), padding, fc.string({ maxLength: 24 }), async (state, kind, space, suffix) => {
    const question = kind === "absent" ? undefined : kind === "empty" ? "" : kind === "whitespace" ? space : `${space}Which range? ${suffix}${space}`;
    const acceptsReport = kind === "absent" || (kind === "substantive" && state !== "ready" && state !== "dropped" && state !== "failed");
    const executor = profileExecutor({ submit: false });
    const exec = execForQuestions(({ first }) => first ? rep({ state, text: "work update", ...(question === undefined ? {} : { question }) }) : undefined);
    await withAttention({ exec, executor }, async ({ pivot, ticket }) => {
      const { ticketId } = await ticket();
      const run = await executor.conversations[0]!.submit("work", "assign:1");
      const outcome = await withTimeout(run.outcome, "the Executor run to settle");
      const view = await viewOf(pivot, ticketId);
      assert.equal(view.latestReport?.state, acceptsReport ? state : undefined);
      assert.equal(outcome.reported, acceptsReport && (state !== "progress" || kind === "substantive"));
    });
  }), {
    seed: 723946,
    numRuns: 32,
    examples: states.flatMap((state) => questions.map((kind): [ReportArgs["state"], typeof kind, string, string] => [state, kind, " \t", ""])),
  });
});

test("MX6: a run with no Report is nudged twice, then the extension reports failed: never blocked, idle or attention (D11)", TEST_OPTIONS, async () => {
  const silent = execForQuestions(() => say("no report"));
  const executor = selfCheckExecutor();
  await withAttention({ exec: silent, executor }, async ({ pivot, main, ticket }) => {
    const { ticketId } = await ticket();
    await withTimeout(main.whenRelays(1), "the failed Report relayed");
    await executor.whenIdle();
    assert.equal(silent.calls.length, 3, "the run and two nudges");
    assert.equal(executor.nudges.length, 2);
    const view = await viewOf(pivot, ticketId);
    assert.equal(view.status, "failed");
    assert.equal(view.stage, "open");
    assert.deepEqual(view.questions, []);
    assert.equal(view.latestReport?.state, "failed");
  });
});

test("MX7: a run that ends right after a blocked Report: the Ticket stays blocked, the model is not called again until the answer", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "blocked", text: "cannot go on", question: BLOCKING_QUESTION }) : undefined));
  const executor = selfCheckExecutor();
  await withAttention({ exec, executor }, async ({ pivot, telemetry, ticket, say }) => {
    const { ticketId, startThread } = await ticket();
    await withTimeout(exec.whenCalls(2), "the closing request");
    await executor.whenIdle();
    await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying");
    await waitStatus(pivot, telemetry, ticketId, "blocked");
    assert.equal(exec.calls.length, 2, "frozen: no polling, no nudge");
    assert.deepEqual(executor.nudges, []);

    await say(startThread, `ANSWER:${ticketId} ${ANSWER_TEXT}`);
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the answered Ticket to complete and seal");
    assert.equal(exec.calls.length, 3, "the answer run ends on its ready Report");
    assert.equal(exec.lastRequest().filter((text) => text.includes(ANSWER_TEXT)).length, 1);
    assert.equal((await viewOf(pivot, ticketId)).outcome?.text, resultFor("work"));
  });
});

test("MX8: an aborted Ticket with an open question is stopped: answers are refused and no question is readable", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "progress", text: "did the easy part", question: QUESTION }) : undefined));
  await withAttention({ exec }, async ({ pivot, telemetry, ticket, say }) => {
    const { ticketId, startThread } = await ticket();
    await waitStatus(pivot, telemetry, ticketId, "attention");
    const [question] = (await viewOf(pivot, ticketId)).questions;
    await pivot.probe.abortTicket(ticketId);
    await waitStatus(pivot, telemetry, ticketId, "stopped");
    assert.deepEqual((await viewOf(pivot, ticketId)).questions, []);

    const trigger = await say(startThread, "my answer");
    await assert.rejects(
      pivot.core.deliver({ ticketId, source: SOURCE, triggerId: trigger.triggerId, answers: [question!.id] }),
      (error: unknown) => error instanceof CoreError && error.code === "ticket_stopped",
    );
  });
});

test("TL1: question, blocking and withdraw reach core.report unchanged; the tool result carries status and open ids", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first, toolResults }) => {
    if (first) return rep({ state: "progress", text: "first part", question: QUESTION });
    if (toolResults === 1) return rep({ state: "progress", text: "second part", question: BLOCKING_QUESTION, blocking: true, withdraw: ["q1"] });
    return undefined;
  });
  await withAttention({ exec }, async ({ pivot, main, ticket }) => {
    const { ticketId } = await ticket();
    await withTimeout(exec.whenCalls(3), "the run to end");
    const [afterFirst, afterSecond] = [exec.calls[1]!.text, exec.calls[2]!.text];
    assert.ok(afterFirst.startsWith("report accepted; the ticket is open"), "the prefix is kept");
    assert.deepEqual(parseStatusLine(afterFirst), { status: "attention", questions: [{ id: "q1", blocking: false, text: QUESTION }] });
    assert.deepEqual(parseStatusLine(afterSecond), { status: "blocked", questions: [{ id: "q2", blocking: true, text: BLOCKING_QUESTION }] });

    await viewOf(pivot, ticketId);
    await withTimeout(main.whenRelays(2), "two relayed Reports");
    const second = main.relays()[1]!.lines;
    assert.deepEqual(second.questions, [{ id: "q2", blocking: true, text: BLOCKING_QUESTION }]);
    assert.deepEqual(second.withdrawn, [{ id: "q1", text: QUESTION }]);
  });
});

test("TL2: invalid fields from the Executor come back as an error result, the run continues, nothing is written", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first, toolResults }) => {
    if (first) return rep({ state: "ready", text: "done", question: QUESTION });
    if (toolResults === 1) return rep({ state: "progress", text: "carrying on" });
    return undefined;
  });
  await withAttention({ exec }, async ({ pivot, main, ticket }) => {
    const { ticketId } = await ticket();
    await withTimeout(exec.whenCalls(3), "the run to continue");
    assert.ok(exec.calls[1]!.text.startsWith("invalid_input:"), "the tool result is the error with its code");
    assert.ok(exec.calls[2]!.text.startsWith("report accepted"));
    const view = await viewOf(pivot, ticketId);
    assert.equal(view.stage, "open");
    assert.equal(view.status, "working");
    assert.deepEqual(view.questions, []);
    await withTimeout(main.whenRelays(1), "the one accepted Report relayed");
    assert.deepEqual(
      main.relays().map((relay) => relay.body),
      ["carrying on"],
      "the invalid Report was never relayed",
    );
  });
});

test("TL3: an identical tool call again is ignored, yet its result still shows the ids; one item, one relay", TEST_OPTIONS, async () => {
  const same = { state: "progress", text: "did the easy part", question: QUESTION } as const;
  const exec = execForQuestions(({ first, toolResults }) => (first || toolResults === 1 ? rep(same) : undefined));
  await withAttention({ exec }, async ({ pivot, main, ticket }) => {
    const { ticketId } = await ticket();
    await withTimeout(exec.whenCalls(3), "the run to end");
    assert.ok(exec.calls[2]!.text.startsWith("report ignored"));
    assert.deepEqual(parseStatusLine(exec.calls[2]!.text).questions, [{ id: "q1", blocking: false, text: QUESTION }]);
    await withTimeout(pivot.probe.mainIdle(), "Main to finish relaying");
    assert.equal(main.relays().length, 1);
    assert.equal((await viewOf(pivot, ticketId)).questions.length, 1);
  });
});
