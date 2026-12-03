import assert from "node:assert/strict";
import { test } from "node:test";
import { readUsage } from "../src/usage.ts";
import { execForQuestions, periodsSettled, rep, withAttention } from "./attention-kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

test("readUsage lifts each Ticket, every model call and tool call by role, and Main's answers from stored records", TEST_OPTIONS, async () => {
  const exec = execForQuestions(({ first }) => (first ? rep({ state: "ready", text: "done" }) : undefined));
  await withAttention({ exec }, async (world) => {
    const { ticketId } = await world.ticket();
    await world.telemetry.waitFor(periodsSettled(world.pivot, ticketId, 1), "the Ticket to complete");
    await world.pivot.messenger.emit({ text: "how is it going?" });
    await world.pivot.probe.mainIdle();
    const facts = await readUsage(world.pivot.storage);
    assert.equal(facts.tickets.length, 1);
    const [ticket] = facts.tickets;
    assert.equal(ticket?.ticketId, ticketId);
    assert.equal(ticket?.runs, 1);
    assert.ok(ticket?.firstEndedAt !== undefined && ticket.firstEndedAt >= ticket.startedAt);
    assert.ok(facts.calls.some((call) => call.role === "main"), "Main's calls");
    assert.ok(facts.calls.some((call) => call.role === "executor" && call.ticketId === ticketId), "the Executor's calls, with their Ticket");
    assert.ok(facts.tools.some((tool) => tool.role === "executor" && tool.tool === "report"));
    assert.ok(facts.answers.length >= 1, "the person's message to Main");
    assert.ok(facts.answers.every((answer) => answer.enteredAt >= answer.receivedAt));
    assert.equal((await readUsage(world.pivot.storage, { since: Date.now() + 60_000 })).tickets.length, 0, "since drops what came before it");
  });
});

test("readUsage finds Main's conversation with no Ticket yet", TEST_OPTIONS, async () => {
  await withAttention({}, async (world) => {
    await world.pivot.messenger.emit({ text: "hello" });
    await world.pivot.probe.mainIdle();
    const facts = await readUsage(world.pivot.storage);
    assert.equal(facts.tickets.length, 0);
    assert.ok(facts.calls.some((call) => call.role === "main"), "Main's calls are read without a Ticket to find Main by");
    assert.ok(facts.answers.length >= 1);
  });
});
