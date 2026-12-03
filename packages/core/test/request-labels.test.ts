import assert from "node:assert/strict";
import { test } from "node:test";
import { execForQuestions, periodsSettled, rep, withAttention } from "./attention-kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

// Main's and the Executors' model requests went out under the same span names with nothing to tell them apart but a join
// from the response id back to its conversation. The core now labels the span Durable hands each request.
test("each model request's phase span names its role, conversation and, for an Executor, its Ticket", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "ready", text: "done" }) : undefined));
  await withAttention({ exec }, async (world) => {
    const { ticketId } = await world.ticket();
    await world.telemetry.waitFor(periodsSettled(world.pivot, ticketId, 1), "the Ticket to complete");
    const labelled = world.telemetry.inner.getSpans().filter((span) => span.name === "pi.durable.phase" && span.attributes["pivot.role"] !== undefined);
    const main = labelled.filter((span) => span.attributes["pivot.role"] === "main");
    const executor = labelled.filter((span) => span.attributes["pivot.role"] === "executor");
    assert.ok(main.length > 0, "Main's requests are labelled main");
    assert.ok(main.every((span) => span.attributes["pivot.ticket"] === undefined));
    assert.ok(executor.length > 0, "the Executor's requests are labelled executor");
    assert.ok(executor.every((span) => span.attributes["pivot.ticket"] === ticketId), "with the Ticket they work on");
    assert.notEqual(main[0]!.attributes["pivot.conversation"], executor[0]!.attributes["pivot.conversation"]);
  });
});
