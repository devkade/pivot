// The investigation records (#695): what a person's message chose and where it was placed, how long it waited queued,
// the shape of a tool result, and that a record keeps content only in the `dev` profile.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { armedBy, fellArmed, shield } from "./recovery-kit.ts";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { PROVIDER_RETRY_RECORD, SUBMISSION_RECORD, TICKET_IDLE_RECORD, TOOL_RESULT_RECORD, toolResultShape } from "../src/observe.ts";
import { call, consoleTrigger, deferred, observedTelemetry, say, scripted, startPivot, SOURCE, whenAssigned, withPivot, withTimeout, type ObservedTelemetry, type Scripted } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

test("#758: a placement after a crash still identifies the submission that waited", OPTIONS, async () => {
  const base = new MemoryStorage();
  const crash = armedBy(base);
  const { main, gate, started } = gatedMain();
  const telemetry = observedTelemetry();
  const first = await startPivot({ main, executor: createFakeExecutor(), storage: crash.storage, telemetry });
  await first.core.receive(consoleTrigger("active", "apple"));
  await withTimeout(started.promise, "Main to start");
  await first.core.receive(consoleTrigger("waiting", "banana"));
  const queued = await until(() => spansNamed(telemetry, SUBMISSION_RECORD).find((span) => span.attributes.stage === "queued"), "admission");
  crash.arm();
  gate.resolve();
  await fellArmed(first, Promise.resolve());
  const reopened = observedTelemetry();
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), storage: shield(base), telemetry: reopened }, async () => {
    const placed = await until(() => spansNamed(reopened, SUBMISSION_RECORD).find((span) => span.attributes.stage === "placed" && span.attributes.submission === queued.attributes.submission), "recovered placement");
    assert.equal(placed.attributes["wait.recovered"], true);
  });
});

// A Main whose first run holds its first request open until `gate` opens, then makes one tool call (the boundary a steered
// message is placed at) and answers. Any later run answers at once.
function gatedMain() {
  const gate = deferred();
  const started = deferred();
  const main: Scripted = scripted(async (_last, index) => {
    if (index === 0) {
      started.resolve();
      await gate.promise;
      return call("read_tickets", {});
    }
    return say("answered");
  });
  return { main, gate, started };
}

const spansNamed = (telemetry: ObservedTelemetry, name: string) => telemetry.inner.getSpans().filter((span) => span.name === name);

// The records are settled by the telemetry context once their commit has published; wait until one matches.
async function until<T>(read: () => T | undefined, what: string): Promise<T> {
  return withTimeout(
    (async () => {
      for (;;) {
        const found = read();
        if (found !== undefined) return found;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    })(),
    what,
  );
}

test("an input record names the mode chosen, the mode it resolved to and where the message went", OPTIONS, async () => {
  const { main, gate, started } = gatedMain();
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), inputMode: "queue", telemetry }, async ({ core }) => {
    await core.receive(consoleTrigger("first", "apple"));
    await withTimeout(started.promise, "the first Main request");
    // Option+Enter on a `queue` instance is `other`: the opposite of the setting, resolved at admission.
    const trigger = consoleTrigger("second", "banana");
    const second = await core.receive(trigger, { inputMode: "other" });
    assert.equal(second.inputMode, "steer");
    gate.resolve();
    await withTimeout(main.whenCalls(2), "the held run's second request");
    const record = await until(
      () => spansNamed(telemetry, "pivot.receive").find((span) => span.attributes.triggerId === trigger.triggerId && span.attributes.result === "accepted"),
      "the second message's receive record",
    );
    assert.equal(record.attributes["input.choice"], "other");
    assert.equal(record.attributes["input.setting"], "queue");
    assert.equal(record.attributes["input.mode"], "steer");
    assert.equal(record.attributes["input.whenBusy"], "steer");
    assert.equal(record.attributes["input.from"], "person");
    assert.equal(record.attributes.destination, "main");
    const submission = record.attributes.submission;
    assert.equal(typeof submission, "number", "the record names the submission the relay was admitted as");
    assert.equal(record.attributes["text.len"], "banana".length);
    assert.equal(record.attributes["text.sample"], undefined, "the default `prod` profile keeps no message text");
  });
});

test("a placed submission records its entry, its run and the link to its admission; a queued one records its wait", OPTIONS, async () => {
  const { main, gate, started } = gatedMain();
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), inputMode: "queue", telemetry }, async ({ core }) => {
    await core.receive(consoleTrigger("first", "apple"));
    await withTimeout(started.promise, "the first Main request");
    const queued = await core.receive(consoleTrigger("second", "banana"));
    assert.equal(queued.inputMode, "queue");
    const waiting = await until(
      () => spansNamed(telemetry, SUBMISSION_RECORD).find((span) => span.attributes.stage === "queued"),
      "the queued submission's record",
    );
    assert.equal(typeof waiting.attributes.submission, "number");
    assert.equal(waiting.attributes.conversation, 1, "Main's conversation");
    assert.equal(waiting.attributes.type, "input");
    assert.equal(waiting.attributes.whenBusy, "followUp", "the record carries the mode the admission was made with");

    gate.resolve();
    await withTimeout(main.whenCalls(3), "the queued message's own run");
    const placed = await until(
      () => spansNamed(telemetry, SUBMISSION_RECORD).find((span) => span.attributes.stage === "placed" && span.attributes.submission === waiting.attributes.submission),
      "the same submission's placed record",
    );
    assert.equal(typeof placed.attributes.entry, "number", "the transcript entry it was placed as");
    assert.equal(typeof placed.attributes.run, "number", "the run that placed it");
    assert.equal(placed.attributes.joined, false, "a followUp queued behind a run is placed by the next run, not the one that was going");
    assert.equal(typeof placed.attributes["wait.ms"], "number", "queue wait, measured at placement");
    assert.ok((placed.attributes["wait.ms"] as number) >= 0);
    assert.ok(String(placed.attributes.request).startsWith("relay:"), "the submission's request key names the trigger");
    assert.ok(placed.links.length > 0, "the record links to the admission span the submission carries");

    // trigger → submission: the admission span Durable records inside the receive commit links back to the message's span.
    const received = spansNamed(telemetry, "pivot.receive").find((span) => span.attributes.triggerId === "second" && span.attributes.result === "accepted")!;
    const admission = spansNamed(telemetry, "pi.durable.submit").find((span) => span.links.some((link) => JSON.stringify(link.context) === JSON.stringify(received.context)));
    assert.ok(admission, "the admission represents the second message and links to its receive record");

    // #701: `wait.ms` is the queue wait only. The record of what the submission answered is the whole run after that, and
    // a reader summing `wait.ms` by kind must not count a run's length as queue.
    await withTimeout(main.whenCalls(3), "the queued message's own run");
    const answered = await until(
      () => spansNamed(telemetry, SUBMISSION_RECORD).find((span) => span.attributes.stage === "done" && span.attributes.submission === waiting.attributes.submission),
      "the same submission's done record",
    );
    assert.equal(answered.attributes["wait.ms"], undefined, "the done record carries no queue wait: its time from admission is the run that answered it");
  });
});

test("a tool result's record carries its shape, its error flag and its size, and dev adds a sample", OPTIONS, async () => {
  // The reader's own shape classification, over the shapes an empty error result was confused between.
  const entry = (content: unknown, isError = false) =>
    ({ id: 1, conversationId: 1, kind: "pi.tool-result", model: [{ role: "toolResult", toolName: "read", toolCallId: "call_1", isError, content }] }) as unknown as EntryRecord;
  assert.equal(toolResultShape(entry(undefined)).shape, "none");
  assert.equal(toolResultShape(entry([])).shape, "empty-blocks");
  assert.equal(toolResultShape(entry([{ type: "text", text: "" }])).shape, "empty-text");
  assert.deepEqual([toolResultShape(entry([{ type: "text", text: "hello" }])).shape, toolResultShape(entry([{ type: "text", text: "hello" }])).blocks], ["text", 1]);
  assert.equal(toolResultShape(entry([{ type: "text", text: "" }], true)).isError, true, "#640's empty error result is told apart by its flag");

  const main: Scripted = scripted((_last, index) => (index === 0 ? call("read_tickets", {}) : say("done")));
  const telemetry = observedTelemetry();
  await withPivot({ main, executor: createFakeExecutor(), telemetry, observationProfile: "dev" }, async ({ core }) => {
    await core.receive(consoleTrigger("first", "apple"));
    const record = await until(() => spansNamed(telemetry, TOOL_RESULT_RECORD)[0], "the tool result's record");
    assert.equal(record.attributes["tool.name"], "read_tickets");
    assert.equal(record.attributes.shape, "text");
    assert.equal(typeof record.attributes.blocks, "number");
    assert.equal(record.attributes.is_error, false);
    assert.equal(typeof record.attributes["text.len"], "number");
    assert.equal(typeof record.attributes["text.sample"], "string", "the `dev` profile keeps a short sample");
  });
});

test("the dev profile adds a content sample to an input record, and prod keeps only its length", OPTIONS, async () => {
  const sampleOf = async (observationProfile: "dev" | "prod") => {
    const telemetry = observedTelemetry();
    return withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor(), telemetry, observationProfile }, async ({ core }) => {
      await core.receive(consoleTrigger("first", "the message text"));
      await until(() => spansNamed(telemetry, "pivot.receive").find((span) => span.attributes.result === "accepted"), "the receive record");
      const record = spansNamed(telemetry, "pivot.receive").find((span) => span.attributes.result === "accepted")!;
      return record.attributes["text.sample"];
    });
  };
  assert.equal(await sampleOf("dev"), "the message text");
  assert.equal(await sampleOf("prod"), undefined);
});

test("a provider error that is retried records its attempt and the backoff it waits", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const main: Scripted = scripted((_last, index) =>
    index === 0 ? fauxAssistantMessage("", { stopReason: "error", errorMessage: "Provider overloaded (429)" }) : say("ok"),
  );
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async ({ core }) => {
    await core.receive(consoleTrigger("first", "hello"));
    const record = await until(() => spansNamed(telemetry, PROVIDER_RETRY_RECORD)[0], "the retry record");
    assert.equal(record.attributes.role, "main");
    assert.equal(record.attributes.attempt, 1, "the attempt that failed");
    assert.ok((record.attributes["retry.ms"] as number) >= 0, "the backoff the next attempt waits");
    assert.equal(typeof record.attributes["retry.at"], "number");
    assert.equal(record.attributes["text.len"], "Provider overloaded (429)".length);
    assert.equal(record.attributes["text.sample"], undefined, "the default `prod` profile keeps the error's length, not its text");
  });
});

test("a retried Ticket's new period records its idle interval like the first period's (#727)", OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const main: Scripted = scripted(() => say("ok"));
  await withPivot({ main, executor: createFakeExecutor(), telemetry }, async (pivot) => {
    const { core, messenger } = pivot;
    const trigger = await messenger.emit({ text: "work", addressed: false });
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
    await whenAssigned(pivot, telemetry, ticketId);
    assert.equal((await core.report({ ticketId, state: "failed", text: "the provider stopped" })).result, "accepted");
    await telemetry.waitEnded("pivot.ticket");
    const before = spansNamed(telemetry, TICKET_IDLE_RECORD).length;
    assert.deepEqual(await core.retry({ ticketId }), { result: "retried", ticketId, assignment: 2 });
    await telemetry.waitFor(async () => ((await core.read({ kind: "ticket", ticketId }))?.assignments ?? 0) >= 2, "the retry Assignment to start");
    // The retried period waits for its next input: that wait must be an idle interval of its own, not hidden by the
    // first period's terminal task.
    assert.equal((await core.report({ ticketId, state: "ready", text: "picked it up again" })).result, "accepted");
    const interval = await until(
      () => spansNamed(telemetry, TICKET_IDLE_RECORD).filter((span) => span.attributes.ticket === ticketId)[before],
      "the retried period's idle interval",
    );
    assert.equal(typeof interval.attributes["idle.ms"], "number");
    assert.ok((interval.attributes["idle.ms"] as number) >= 0);
    assert.equal(typeof interval.attributes.from, "number");
    assert.equal(typeof interval.attributes.reason, "string");
  });
});
