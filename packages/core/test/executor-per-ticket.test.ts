import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { Assignment, ExecutorExtension } from "@pivot/extension-api";
import { createFakeExecutor, type FakeExecutor } from "@pivot/extension-api/testing";
import { CoreError } from "../src/index.ts";
import { ticketIdOf } from "../src/ids.ts";
import {
  call,
  CONSOLE_SOURCE as SOURCE,
  consoleTrigger as triggerOf,
  deferred,
  mainThatAnswersInText,
  observedTelemetry,
  parseTrigger,
  say,
  scripted,
  startPivot,
  withPivot,
  withTimeout,
} from "./kit.ts";
import { crashAt, fell, shield } from "./recovery-kit.ts";

const OPTIONS = { timeout: 60_000 };

// A fake external Executor that tells when its first `start` returned.
function observed(name: string) {
  const fake = createFakeExecutor({ name, description: `Executor ${name} for tests.` });
  const started = deferred<Assignment>();
  const wrapped: FakeExecutor = {
    ...fake,
    async start(assignment, context) {
      await fake.start(assignment, context);
      started.resolve(assignment);
    },
  };
  return { executor: wrapped, firstStart: () => withTimeout(started.promise, `${name}.start`, 15_000) };
}

const idOf = (triggerId: string): string => ticketIdOf(SOURCE, triggerId, 0);

test("create_ticket with an executor runs on that Executor; without it, on the default", OPTIONS, async () => {
  const alpha = observed("alpha");
  const beta = observed("beta");
  await withPivot({ main: mainThatAnswersInText(), executors: { alpha: alpha.executor, beta: beta.executor }, defaultExecutor: "alpha", messengerless: true }, async ({ core }) => {
    await core.receive(triggerOf("m1", "work"));
    await core.receive(triggerOf("m2", "other work"));
    await core.createTicket({ source: SOURCE, triggerId: "m1", brief: "on beta", executor: "beta" });
    await core.createTicket({ source: SOURCE, triggerId: "m2", brief: "on the default" });
    await beta.firstStart();
    await alpha.firstStart();
    assert.deepEqual(beta.executor.started.map((a) => a.ticketId), [idOf("m1")]);
    assert.deepEqual(alpha.executor.started.map((a) => a.ticketId), [idOf("m2")]);
  });
});

test("deliver and stop reach the Executor the Ticket is on, not the default", OPTIONS, async () => {
  const alpha = observed("alpha");
  const beta = observed("beta");
  const telemetry = observedTelemetry();
  // A Main that answers in text only: this test drives createTicket itself, and a Main that opened a Ticket of its own
  // on the default Executor would race the assertions below (it did, once the merge changed the timing).
  await withPivot({ main: scripted(() => say("ok")), telemetry, executors: { alpha: alpha.executor, beta: beta.executor }, defaultExecutor: "alpha", messengerless: true }, async ({ core }) => {
    await core.receive(triggerOf("m1", "work"));
    await core.createTicket({ source: SOURCE, triggerId: "m1", brief: "on beta", executor: "beta" });
    await beta.firstStart();
    await core.receive(triggerOf("m2", "and also this"));
    await core.deliver({ ticketId: idOf("m1"), source: SOURCE, triggerId: "m2" });
    await telemetry.waitFor(async () => beta.executor.delivered.length === 1, "the delivery to reach beta");
    assert.equal(alpha.executor.delivered.length, 0);
    await core.stop({ ticketId: idOf("m1") });
    assert.deepEqual(beta.executor.stopCalls, [idOf("m1")]);
    assert.deepEqual(alpha.executor.stopCalls, []);
    assert.deepEqual(alpha.executor.started, []);
  });
});

test("an unknown executor id is refused by createTicket and by the create_ticket tool, and nothing starts", OPTIONS, async () => {
  const alpha = observed("alpha");
  const beta = observed("beta");
  const results: string[] = [];
  const told = deferred();
  const main = scripted((last) => {
    if (last.role === "toolResult") {
      results.push(last.text);
      told.resolve();
      return say("noted");
    }
    const trigger = parseTrigger(last.text);
    return trigger ? call("create_ticket", { triggerRef: trigger.ref, brief: "work", executor: "nope" }) : say("ok");
  });
  await withPivot({ main, executors: { alpha: alpha.executor, beta: beta.executor }, defaultExecutor: "alpha", messengerless: true }, async ({ core, probe }) => {
    await core.receive(triggerOf("m1", "work"));
    await withTimeout(told.promise, "the tool result");
    await probe.mainIdle();
    assert.match(results[0]!, /^invalid_input: .*unknown executor "nope"; available: alpha, beta/);
    assert.match(main.calls[0]!.text, /executors \(pass an id/, "the trigger card lists the Executors");
    assert.match(main.calls[0]!.text, /alpha \(default\): Executor alpha for tests\. \| beta: Executor beta for tests\./);

    await assert.rejects(
      core.createTicket({ source: SOURCE, triggerId: "m1", brief: "work", executor: "nope" }),
      (error: unknown) => error instanceof CoreError && error.code === "invalid_input",
    );
    assert.equal(await core.read({ kind: "ticket", ticketId: idOf("m1") }), undefined, "no Ticket was made");
    assert.deepEqual([...alpha.executor.started, ...beta.executor.started], []);
  });
});

test("retry can switch the Executor: the failed period ends, a new one starts on the requested Executor", OPTIONS, async () => {
  const alpha = observed("alpha");
  const beta = observed("beta");
  const telemetry = observedTelemetry();
  await withPivot({ main: mainThatAnswersInText(), telemetry, executors: { alpha: alpha.executor, beta: beta.executor }, defaultExecutor: "alpha", messengerless: true }, async ({ core }) => {
    const ticketId = idOf("m1");
    alpha.executor.script(ticketId, [{ state: "failed", text: "alpha could not do it" }]);
    beta.executor.script(ticketId, [{ state: "ready", text: "beta did it" }]);
    await core.receive(triggerOf("m1", "work"));
    await core.createTicket({ source: SOURCE, triggerId: "m1", brief: "the brief" });
    await alpha.firstStart();
    await alpha.executor.settle();

    await assert.rejects(core.retry({ ticketId, executor: "nope" }), (error: unknown) => error instanceof CoreError && error.code === "invalid_input");
    const result = await core.retry({ ticketId, executor: "beta" });
    assert.deepEqual(result, { result: "retried", ticketId, assignment: 2 });
    await beta.firstStart();
    await beta.executor.settle();

    const start = beta.executor.started[0]!;
    assert.equal(start.reason, "retry");
    assert.equal(start.number, 2);
    assert.match(start.brief, /alpha could not do it/, "the new Executor learns what the old one reported");
    assert.match(start.brief, /the brief/, "and gets the original brief, since it has no earlier session");
    assert.deepEqual(alpha.executor.stopCalls, [ticketId], "the Executor the Ticket left was told to stop");
    await telemetry.waitFor(async () => (await core.read({ kind: "ticket", ticketId }))?.outcome?.text === "beta did it", "the Ticket to complete on beta");
    assert.equal(alpha.executor.started.length, 1);
  });
});

test("retry without an executor, or with the Ticket's own, stays on the Ticket's Executor", OPTIONS, async () => {
  const alpha = observed("alpha");
  const beta = observed("beta");
  const telemetry = observedTelemetry();
  await withPivot({ main: mainThatAnswersInText(), telemetry, executors: { alpha: alpha.executor, beta: beta.executor }, defaultExecutor: "alpha", messengerless: true }, async ({ core }) => {
    const ticketId = idOf("m1");
    beta.executor.script(ticketId, [{ state: "failed", text: "first try failed" }]);
    beta.executor.script(ticketId, [{ state: "failed", text: "second try failed" }]);
    beta.executor.script(ticketId, []);
    await core.receive(triggerOf("m1", "work"));
    await core.createTicket({ source: SOURCE, triggerId: "m1", brief: "on beta", executor: "beta" });
    await beta.firstStart();
    await beta.executor.settle();
    assert.equal((await core.retry({ ticketId })).result, "retried");
    await beta.executor.settle();
    await telemetry.waitFor(async () => (await core.read({ kind: "ticket", ticketId }))?.latestReport?.text === "second try failed", "the second failure");
    assert.deepEqual(await core.retry({ ticketId, executor: "beta" }), { result: "retried", ticketId, assignment: 3 });
    await telemetry.waitFor(async () => beta.executor.started.length === 3, "the third Assignment to start");
    assert.deepEqual(beta.executor.started.map((a) => a.number), [1, 2, 3]);
    assert.deepEqual(alpha.executor.started, [], "the default was never asked");
  });
});

test("retry naming another Executor while a retry is open is refused, not reported as that retry", OPTIONS, async () => {
  const alpha = observed("alpha");
  const beta = observed("beta");
  const gate = deferred();
  const telemetry = observedTelemetry();
  await withPivot({ main: mainThatAnswersInText(), telemetry, executors: { alpha: alpha.executor, beta: beta.executor }, defaultExecutor: "alpha", messengerless: true }, async ({ core }) => {
    const ticketId = idOf("m1");
    alpha.executor.script(ticketId, [{ state: "failed", text: "alpha could not do it" }]);
    // The retry's run is held before its first Report: the period is open and nothing has reported on it yet.
    alpha.executor.script(ticketId, [{ state: "ready", text: "alpha did it in the end" }], { gate: gate.promise });
    await core.receive(triggerOf("m1", "work"));
    await core.createTicket({ source: SOURCE, triggerId: "m1", brief: "the brief" });
    await alpha.firstStart();
    await alpha.executor.settle();

    assert.deepEqual(await core.retry({ ticketId }), { result: "retried", ticketId, assignment: 2 });
    await telemetry.waitFor(async () => alpha.executor.started.length === 2, "the retry Assignment to start");
    const before = await core.read({ kind: "ticket", ticketId });

    // A retry cannot move an Assignment that already runs: the answer must not name Alpha's retry as if it were this call's.
    const switched = await core.retry({ ticketId, executor: "beta" });
    assert.equal(switched.result, "not_retryable", "a retry on another Executor is refused while Alpha's is open");
    assert.deepEqual(beta.executor.started, [], "nothing started on Beta");
    assert.deepEqual(await core.read({ kind: "ticket", ticketId }), before, "nothing was written");

    gate.resolve();
    await alpha.executor.settle();
    await telemetry.waitFor(async () => (await core.read({ kind: "ticket", ticketId }))?.outcome?.text === "alpha did it in the end", "Alpha's retry to finish");
  });
});

test("a Ticket whose Executor is not available waits, shows in health, and runs on it again when it is back", OPTIONS, async () => {
  const storage = new MemoryStorage();
  const telemetry = observedTelemetry();
  const ticketId = idOf("m1");
  const alpha = observed("alpha");
  const beta = observed("beta");

  const crash = crashAt("create.after-commit");
  const first = await startPivot({
    main: mainThatAnswersInText(),
    telemetry,
    storage: crash.wrap(storage),
    testHooks: crash.hooks,
    executors: { alpha: alpha.executor, beta: beta.executor },
    defaultExecutor: "alpha",
    messengerless: true,
  });
  await first.core.receive(triggerOf("m1", "work"));
  await first.core.createTicket({ source: SOURCE, triggerId: "m1", brief: "on beta", executor: "beta" }).catch(() => undefined);
  await fell(first, crash);

  const without = await startPivot({ main: mainThatAnswersInText(), telemetry, storage: shield(storage), executors: { alpha: alpha.executor }, defaultExecutor: "alpha", messengerless: true });
  try {
    await telemetry.waitFor(
      async () => (await without.core.read({ kind: "health" })).some((entry) => entry.key === "core/executor:beta" && entry.status === "down" && entry.detail?.includes(ticketId) === true),
      "the health entry for the missing Executor",
    );
    const view = await without.core.read({ kind: "ticket", ticketId });
    assert.equal(view?.stage, "open", "the Ticket is open and waiting, not failed");
    assert.deepEqual([...alpha.executor.started, ...beta.executor.started], [], "nothing ran, least of all on the default");
  } finally {
    await without.stop();
  }

  const back = observed("beta");
  back.executor.script(ticketId, [{ state: "ready", text: "done on beta" }]);
  const again = await startPivot({
    main: mainThatAnswersInText(),
    telemetry,
    storage: shield(storage),
    executors: { alpha: alpha.executor, beta: back.executor },
    defaultExecutor: "alpha",
    messengerless: true,
    now: () => Date.now() + 3_600_000,
  });
  try {
    await back.firstStart();
    await back.executor.settle();
    assert.equal(back.executor.started[0]?.ticketId, ticketId);
    assert.deepEqual(alpha.executor.started, [], "the default never ran it");
    await telemetry.waitFor(async () => (await again.core.read({ kind: "ticket", ticketId }))?.outcome?.text === "done on beta", "the Ticket to complete");
    assert.equal((await again.core.read({ kind: "health" })).some((entry) => entry.key.startsWith("core/executor:")), false, "the health entry is gone");
  } finally {
    await again.stop();
  }
});

// X1 (packages/e2e/test/executors/executors.kill.test.ts, child.ts): a crash at `create.after-commit#1` with the
// Ticket on an external Executor (no `agentProfile`, so the core gives it no conversation and the default Executor
// never runs), carried through the deliver and stop tail the e2e child drives after a kill: a second Trigger
// delivered to the same Ticket, then a stop. The external Executor's own effects are plain records (the crash here is
// the core's own commit failing, not the extension's call, so the extension needs no crash awareness of its own,
// unlike `external-executor-recovery.test.ts`'s G6 kit).
const PROGRESS_TEXT = "on it, external";

interface ExternalEffect {
  readonly kind: "start" | "deliver" | "stop";
  readonly ticketId: string;
  readonly number?: number;
  readonly key?: string;
}

function trackingExternalExecutor() {
  const effects: ExternalEffect[] = [];
  const reported: number[] = [];
  const extension: ExecutorExtension = {
    kind: "executor",
    name: "x1-external",
    description: "An external Executor that reports progress once and never completes on its own.",
    async start(assignment, context) {
      effects.push({ kind: "start", ticketId: assignment.ticketId, number: assignment.number });
      await context.core.report({ ticketId: assignment.ticketId, state: "progress", text: PROGRESS_TEXT });
      reported.push(assignment.number);
    },
    async deliver(ticketId, _input, _context, delivery) {
      effects.push({ kind: "deliver", ticketId, key: delivery.key });
    },
    async stop(ticketId) {
      effects.push({ kind: "stop", ticketId });
    },
  };
  return { extension, effects, reported };
}

// Creates the Ticket on "external" the first time it sees a Trigger card and only then; a later Trigger card (the
// follow-up e2e's `drive()` delivers directly, not through Main) just gets "ok", the way the e2e child's own Main
// script only calls `create_ticket` for the Trigger whose text asks for the work.
function mainForX1() {
  let created = false;
  return scripted((last) => {
    if (last.role === "toolResult") return say("started");
    const trigger = parseTrigger(last.text);
    if (trigger) {
      if (created) return say("ok");
      created = true;
      return call("create_ticket", { triggerRef: trigger.ref, brief: "do the work on the external agent", executor: "external" });
    }
    if (last.text.startsWith("[report ticket ")) return say("noted");
    return say("ok");
  });
}

test("X1: a crash at create.after-commit#1 with an external Executor, carried through the deliver and stop tail: Main's cards, no duplicate ref, and the default Executor never ran", OPTIONS, async () => {
  const main = mainForX1();
  const dflt = observed("default");
  const external = trackingExternalExecutor();
  const storage = new MemoryStorage();
  const crash = crashAt("create.after-commit");
  const telemetry = observedTelemetry();
  const ticketId = idOf("m1");

  const first = await startPivot({
    main,
    telemetry,
    storage: crash.wrap(storage),
    testHooks: crash.hooks,
    executors: { default: dflt.executor, external: external.extension },
    defaultExecutor: "default",
    messengerless: true,
  });
  await first.core.receive(triggerOf("m1", "please do the work on ext")).catch(() => undefined);
  await fell(first, crash);
  assert.equal(external.effects.length, 0, "the crash landed before the external Executor was ever invoked");
  assert.deepEqual(dflt.executor.started, [], "the default Executor was never asked either");

  const pivot = await startPivot({
    main,
    telemetry,
    storage: shield(storage),
    executors: { default: dflt.executor, external: external.extension },
    defaultExecutor: "default",
    messengerless: true,
  });
  await telemetry.waitFor(async () => external.reported.includes(1), "the external Executor to report progress");

  await pivot.core.receive(triggerOf("m2", "one more thing for the same work"));
  await pivot.core.deliver({ ticketId, source: SOURCE, triggerId: "m2" }).catch(() => undefined);
  await telemetry.waitFor(async () => external.effects.some((effect) => effect.kind === "deliver"), "the delivery to reach the external Executor");

  await pivot.core.stop({ ticketId });
  await telemetry.waitFor(async () => (await pivot.core.read({ kind: "ticket", ticketId }))?.stage === "stopped", "the Ticket to stop");
  await pivot.probe.mainIdle();

  const view = await pivot.core.read({ kind: "ticket", ticketId });
  assert.equal(view?.stage, "stopped", "the Ticket was stopped");
  assert.equal(view?.outcome, undefined, "no result invented for a stopped Ticket");

  assert.deepEqual([...new Set(external.effects.map((effect) => effect.ticketId))], [ticketId], "every call into the external Executor was for this Ticket");
  assert.deepEqual([...new Set(external.effects.filter((effect) => effect.kind === "start").map((effect) => effect.number))], [1], "the external Executor was started for Assignment 1");
  assert.equal(external.effects.filter((effect) => effect.kind === "deliver").length, 1, "the delivery reached the external Executor once");
  assert.match(external.effects.find((effect) => effect.kind === "deliver")?.key ?? "", /^trigger:/, "under the delivery key of the second Trigger");
  assert.equal(external.effects.filter((effect) => effect.kind === "stop").length, 1, "the stop reached the external Executor");
  assert.deepEqual(external.reported, [1], "the external Executor reported itself");
  assert.deepEqual(dflt.executor.started, [], "the default Executor never ran this Ticket, in any process");

  const messages = await pivot.probe.mainMessages();
  const triggerCards = messages.filter((m) => m.role === "user" && m.text.startsWith("[trigger "));
  assert.equal(triggerCards.length, 2, "both Triggers reached Main once; the stop adds nothing");
  const ref = (triggerId: string) => `${SOURCE.entry}:${triggerId}`;
  const refsOf = triggerCards.map((m) => parseTrigger(m.text)?.ref);
  assert.deepEqual(refsOf, [ref("m1"), ref("m2")], "one card per Trigger, in order, no release card");
  assert.equal(new Set(refsOf).size, refsOf.length, "no Trigger reached Main twice");
  assert.equal(messages.filter((m) => m.role === "user" && m.text.startsWith("[ticket ")).length, 1, "the Ticket's creation is one entry in the Main conversation");
  // A progress Report that changes no question and has no channel to answer in stays in history without a Main turn, and
  // this messengerless Ticket is exactly that case: nothing is owed to a thread nobody writes in.
  assert.equal(messages.filter((m) => m.role === "user" && m.text.startsWith("[report ticket ")).length, 0, `the external Executor's report ("${PROGRESS_TEXT}") wakes no Main run`);
  const history = (await pivot.core.entries({ conversation: "main" })).items.filter((entry) => entry.report?.ticketId === ticketId);
  assert.deepEqual(history.map((entry) => entry.report?.text), [PROGRESS_TEXT], "the progress Report is in Main's history once");

  assert.deepEqual(await pivot.probe.pendingReceipts(), [], "no Receipt is pending");
  assert.equal(await pivot.core.read({ kind: "receipt", messageId: `open:${ticketId}` }), undefined, "no opening Receipt exists (messengerless, as the e2e child's own two-Executor host runs with no messenger)");

  await pivot.stop();
});
