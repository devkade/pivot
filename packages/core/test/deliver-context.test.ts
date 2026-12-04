import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { CoreError } from "../src/errors.ts";
import { triggerRefOf } from "../src/ids.ts";
import { deliveryText, POINTS_AT_TEXT_MAX } from "../src/messages.ts";
import { formatTicket } from "../src/view-text.ts";
import { deliverInput, execForFollowUps, newTicket, periodsSettled, post, withFollow } from "./follow-kit.ts";
import { parseCandidates } from "./follow-format.ts";
import { call, deferred, observedTelemetry, parseTrigger, say, scripted, SOURCE, startPivot, withTimeout } from "./kit.ts";
import { profileExecutor, shield, TEST_OPTIONS } from "./recovery-kit.ts";

const MAIN_LABEL = "Main's reading of this message (Main's interpretation, not the person's words)";
const RULE = "Where the two conflict, the person's words win.";

const rejectsWith = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: unknown) => error instanceof CoreError && error.code === code);

test("DC1: a live delivery carries Main's context and the quoted earlier message; one without them is unchanged", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, exec, executor }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await withTimeout(exec.whenCalls(1), "the Executor's first model call, held at the gate");

    const earlier = await post(pivot, startThread, "QUICK: the table also needs a header row");
    const pointer = await post(pivot, startThread, "같이 넣읍시다");
    const context = "The person wants the header row from their earlier message added in this same change.";
    const pointsAt = { source: SOURCE, triggerId: earlier.triggerId };
    assert.equal((await pivot.core.deliver({ ...deliverInput(ticketId, pointer), context, pointsAt })).result, "delivered");
    await withTimeout(executor.whenDelivered(1), "the first extension.deliver");

    const input = executor.deliveries[0]!.input;
    assert.equal(input, deliveryText(pointer, { context, pointsAt: earlier }));
    const lines = input.split("\n");
    assert.ok(lines[0]!.startsWith("The person (") && lines[0]!.endsWith(": 같이 넣읍시다"), "the person's words come first, verbatim");
    assert.equal(lines[1], `${MAIN_LABEL}: ${context}`, "Main's reading is its own labelled block");
    assert.ok(input.includes(`(message ${triggerRefOf(SOURCE, earlier.triggerId)} from `), "the quote names the message it came from");
    assert.ok(input.includes("QUICK: the table also needs a header row"), "the pointed-at text is quoted from its record");
    assert.ok(input.includes(RULE));

    const plain = await post(pivot, startThread, "and keep the footer");
    await pivot.core.deliver(deliverInput(ticketId, plain));
    await withTimeout(executor.whenDelivered(2), "the second extension.deliver");
    assert.equal(executor.deliveries[1]!.input, deliveryText(plain), "no context: the delivery is byte for byte what it was");
    assert.ok(!executor.deliveries[1]!.input.includes(MAIN_LABEL));

    const view = await pivot.core.read({ kind: "ticket", ticketId });
    assert.equal(view?.deliveryContext?.context, context, "read_tickets shows what Main told the Executor");
    assert.equal(view?.deliveryContext?.pointsAt, triggerRefOf(SOURCE, earlier.triggerId));
    assert.ok(formatTicket(view!, Date.now()).includes(`context you gave the executor at `));
    hold.resolve();
  });
});

test("DC2: pointsAt is capped, must name a received earlier message, and blank context adds nothing", TEST_OPTIONS, async () => {
  const hold = deferred();
  await withFollow({ gates: { 0: hold.promise } }, async ({ pivot, exec, executor }) => {
    const { ticketId, startThread } = await newTicket(pivot, () => executor.whenStarted(1));
    await withTimeout(exec.whenCalls(1), "the Executor's first model call, held at the gate");

    const long = await post(pivot, startThread, `QUICK: ${"가".repeat(4990)}끝`);
    const pointer = await post(pivot, startThread, "그거요");
    await rejectsWith(pivot.core.deliver({ ...deliverInput(ticketId, pointer), pointsAt: { source: SOURCE, triggerId: "never-received" } }), "invalid_input");
    await rejectsWith(pivot.core.deliver({ ...deliverInput(ticketId, pointer), pointsAt: { source: SOURCE, triggerId: pointer.triggerId } }), "invalid_input");
    assert.equal(executor.deliveries.length, 0, "a refused pointer hands nothing over");

    await pivot.core.deliver({ ...deliverInput(ticketId, pointer), pointsAt: { source: SOURCE, triggerId: long.triggerId } });
    await withTimeout(executor.whenDelivered(1), "extension.deliver");
    const input = executor.deliveries[0]!.input;
    assert.ok(input.includes(`... (first ${POINTS_AT_TEXT_MAX} of ${long.text.length} characters)`), "the quote says it was clipped");
    assert.ok(!input.includes("끝"), "the text past the cap is not quoted");
    assert.ok(input.length < POINTS_AT_TEXT_MAX + 1000);

    const blank = await post(pivot, startThread, "ok");
    await pivot.core.deliver({ ...deliverInput(ticketId, blank), context: "   " });
    await withTimeout(executor.whenDelivered(2), "the second extension.deliver");
    assert.equal(executor.deliveries[1]!.input, deliveryText(blank));
    hold.resolve();
  });
});

// RC-01 (2026-11-16): "한번 둘다 진행해봅시다" reopened a completed Ticket whose brief named two tracks, and the Executor
// started release work nobody asked for. Main knew the message pointed at the review request; now the tool lets it say so.
const BRIEF = "Two tracks are in play: a CLI design and a 0.1.0 release. Only write the CLI design document; no branch, no release.";
const REVIEW = "REVIEW: critique the CLI proposal: which commands are really needed, security, user behaviour; no branch, no code.";
const POINTER = "한번 둘다 진행해봅시다. 결과가 어떻게 나오는지";
const CONTEXT = "Kade wants this ticket to write the critique of the CLI proposal asked for in the review request (the second reviewer of two). It does not mean starting the release track.";

function rc01Main() {
  let reviewRef: string | undefined;
  let pending: string | undefined;
  return scripted((last) => {
    if (last.role === "toolResult") {
      if (pending === undefined) return say("ok");
      const threadKey = pending;
      pending = undefined;
      return call("reply", { threadKey, text: "on it" });
    }
    const trigger = parseTrigger(last.text);
    if (!trigger) return say("ok");
    if (last.text.includes("REVIEW:")) {
      reviewRef = trigger.ref;
      return call("reply", { threadKey: trigger.thread, text: "noted" });
    }
    const card = parseCandidates(last.text).cards[0];
    if (last.text.includes(POINTER) && card && reviewRef) {
      pending = trigger.thread;
      return call("deliver", { triggerRef: trigger.ref, ticketId: card.ticketId, context: CONTEXT, pointsAt: reviewRef });
    }
    return call("reply", { threadKey: trigger.thread, text: "ok" });
  });
}

test("DC3: an RC-01 pointer resumes a completed ticket with input that names the work, and it survives a reopen", TEST_OPTIONS, async () => {
  const storage = new MemoryStorage();
  const messenger = createFakeMessenger();
  const main = rc01Main();
  const hold = deferred();
  const executor = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  const first = await startPivot({ main, exec: execForFollowUps({ gates: { 1: hold.promise } }), executor: executor.extension, telemetry, storage: shield(storage), messenger });
  let ticketId: string;
  try {
    const started = await newTicket(first, () => executor.whenStarted(1), BRIEF);
    ticketId = started.ticketId;
    await telemetry.waitFor(periodsSettled(first, ticketId, 1), "the first period to end and seal");

    const review = await post(first, started.startThread, REVIEW);
    await withTimeout(first.probe.mainIdle(), "Main to note the review request");
    await post(first, started.startThread, POINTER);
    await withTimeout(executor.whenStarted(2), "the resumed extension.start");

    const brief = executor.starts[1]!.brief;
    assert.equal(executor.starts[1]!.reason, "resume");
    assert.ok(brief.includes(POINTER), "the person's words are delivered as they are");
    assert.ok(brief.includes(`${MAIN_LABEL}: ${CONTEXT}`), "Main's reading is there, labelled as Main's");
    assert.ok(brief.includes(REVIEW), "the review request is quoted: the input names the work");
    assert.ok(brief.includes(RULE));
    assert.ok(brief.indexOf(POINTER) < brief.indexOf(MAIN_LABEL), "the person's words come before Main's reading");
    assert.ok(brief.includes("Continue it with what the person wrote"), "the resume card still follows");

    const view = await first.core.read({ kind: "ticket", ticketId });
    assert.deepEqual({ context: view?.deliveryContext?.context, pointsAt: view?.deliveryContext?.pointsAt }, { context: CONTEXT, pointsAt: triggerRefOf(SOURCE, review.triggerId) });
  } finally {
    await first.stop();
    hold.resolve();
  }

  // A reopen reads what was committed, not what the first process held: the resumed Assignment is started again from the
  // stored resume text, and read_tickets still shows Main's context.
  const again = profileExecutor({ submit: false });
  const second = await startPivot({ main: rc01Main(), exec: execForFollowUps(), executor: again.extension, telemetry: observedTelemetry(), storage: shield(storage), messenger: messenger.restart() });
  try {
    const view = await second.core.read({ kind: "ticket", ticketId });
    assert.equal(view?.deliveryContext?.context, CONTEXT);
    await withTimeout(again.whenStarted(1), "the reopened period's start");
    assert.ok(again.starts[0]!.brief.includes(`${MAIN_LABEL}: ${CONTEXT}`));
    assert.ok(again.starts[0]!.brief.includes(REVIEW));
  } finally {
    await second.stop();
  }
});
