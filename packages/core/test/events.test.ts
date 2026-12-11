import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import type { PivotEvent } from "../src/index.ts";
import { call, observedTelemetry, openedIn, parseReport, parseTrigger, say, scripted, SOURCE, withPivot } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const ASK = "event-test request text that must never reach an event";
const RESULT = "event-test result text that must never reach an event";

const kinds = <K extends PivotEvent["kind"]>(events: readonly PivotEvent[], kind: K) =>
  events.filter((event): event is Extract<PivotEvent, { kind: K }> => event.kind === kind);

test("events: a Ticket from Trigger to relayed result reports each step once, with ids and no text", OPTIONS, async () => {
  const main = scripted((last) => {
    // Main's own start line in the new thread: the core posts nothing at creation.
    const started = openedIn(last);
    if (started) return call("reply", { threadKey: started.thread, text: "started on it" });
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: ASK });
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
    return say("ok");
  });
  const executor = createFakeExecutor();
  const telemetry = observedTelemetry();
  const events: PivotEvent[] = [];
  await withPivot({ main, executor, telemetry, onEvent: (event) => void events.push(event) }, async ({ core, messenger }) => {
    const trigger = await messenger.emit({ text: ASK });
    await telemetry.waitEnded("pivot.outbox.send");
    const [opened] = kinds(events, "ticket-opened");
    assert.ok(opened, "the Ticket was opened");

    await core.report({ ticketId: opened.ticketId, state: "ready", text: RESULT, evidence: "checked" });
    await telemetry.waitEnded("pivot.ticket");
    await telemetry.waitEnded("pivot.outbox.send", 2);

    assert.deepEqual(kinds(events, "trigger-received"), [{ kind: "trigger-received", source: SOURCE, triggerId: trigger.triggerId, addressed: true, duplicate: false }]);
    assert.deepEqual(
      kinds(events, "disposition").map((event) => [event.outcome, event.ticketIds]),
      [
        ["main-session", []],
        ["started", [opened.ticketId]],
      ],
    );
    assert.equal(opened.startThread, messenger.openedThreads[0]!.threadKey);
    assert.deepEqual(
      kinds(events, "receipt").map((event) => [event.result, event.attempts, event.messageId.startsWith("r_")]),
      [
        ["sent", 1, true],
        ["sent", 1, true],
      ],
      "two sends, both Main's own replies: its start line and the result; none of them the core's",
    );
    assert.deepEqual(kinds(events, "ticket-unanswered"), [], "Main answered, so the held line never went out");
    assert.deepEqual(kinds(events, "ticket-finished"), [{ kind: "ticket-finished", ticketId: opened.ticketId, outcome: "completed" }]);
    assert.ok(!JSON.stringify(events).includes("must never reach an event"), "no message text in any event");
  });
});

test("events: a repeated Trigger is marked duplicate and has no second disposition", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), onEvent: (event) => void events.push(event) }, async ({ messenger }) => {
    const trigger = await messenger.emit({ text: "hello", addressed: false });
    await messenger.replay([trigger]);
    assert.deepEqual(
      kinds(events, "trigger-received").map((event) => [event.addressed, event.duplicate]),
      [
        [false, false],
        [false, true],
      ],
    );
    assert.deepEqual(kinds(events, "disposition").map((event) => event.outcome), ["filtered"]);
  });
});

test("events: delivered, stopped and failed are each reported", OPTIONS, async () => {
  const events: PivotEvent[] = [];
  const telemetry = observedTelemetry();
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), telemetry, onEvent: (event) => void events.push(event) }, async ({ core, messenger }) => {
    const first = await messenger.emit({ text: "first", addressed: false });
    const second = await messenger.emit({ text: "second", addressed: false });
    const third = await messenger.emit({ text: "third", addressed: false });
    const { ticketId: delivering } = await core.createTicket({ source: SOURCE, triggerId: first.triggerId, brief: "work one" });
    const { ticketId: failing } = await core.createTicket({ source: SOURCE, triggerId: second.triggerId, brief: "work two" });

    await core.deliver({ ticketId: delivering, source: SOURCE, triggerId: third.triggerId });
    await telemetry.waitFor(async () => (await core.read({ kind: "ticket", ticketId: failing }))?.assignments === 1, "the second Ticket to start");
    await core.report({ ticketId: failing, state: "failed", text: "could not" });
    await core.stop({ ticketId: delivering });

    assert.ok(kinds(events, "disposition").some((event) => event.outcome === "delivered" && event.triggerId === third.triggerId && event.ticketIds[0] === delivering));
    assert.deepEqual(
      kinds(events, "ticket-finished").map((event) => [event.ticketId, event.outcome]),
      [
        [failing, "failed"],
        [delivering, "stopped"],
      ],
    );
  });
});
