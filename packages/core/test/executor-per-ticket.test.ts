import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { Assignment } from "@pivot/extension-api";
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
  await withPivot({ main: mainThatAnswersInText(), executors: { alpha: alpha.executor, beta: beta.executor }, defaultExecutor: "alpha", messengerless: true }, async ({ core }) => {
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
    assert.deepEqual(await core.retry({ ticketId, executor: "beta" }), { result: "retried", ticketId, assignment: 3 });
    assert.deepEqual(beta.executor.started.map((a) => a.number), [1, 2, 3]);
    assert.deepEqual(alpha.executor.started, [], "the default was never asked");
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
