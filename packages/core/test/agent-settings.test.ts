import assert from "node:assert/strict";
import { test } from "node:test";
import { defineExtension, section } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { CoreError, type FailpointName } from "../src/index.ts";
import { execForFollowUps, mainForFollowUps, newTicket, periodsSettled } from "./follow-kit.ts";
import { consoleTrigger, deferred, observedTelemetry, say, scripted, SOURCE, startPivot } from "./kit.ts";
import { profileExecutor, shield, TEST_OPTIONS } from "./recovery-kit.ts";

const rejectsWith = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: unknown) => error instanceof CoreError && error.code === code);

test("setAgent writes the model and level a conversation's next request asks for; the read agrees with Durable", TEST_OPTIONS, async () => {
  const hold = deferred();
  const executor = profileExecutor({ submit: true });
  const pivot = await startPivot({ main: mainForFollowUps(), exec: execForFollowUps({ gates: { 0: hold.promise } }), executor: executor.extension });
  try {
    assert.deepEqual(await pivot.core.read({ kind: "agent", conversation: "main" }), { model: { provider: "faux-main", model: "main-1" }, thinkingLevel: "medium" });

    const both = await pivot.core.setAgent({ conversation: "main", model: { provider: "faux-main", model: "main-2" }, thinkingLevel: "high" });
    assert.deepEqual(both, { model: { provider: "faux-main", model: "main-2" }, thinkingLevel: "high" });
    assert.deepEqual(await pivot.core.read({ kind: "agent", conversation: "main" }), both);
    assert.deepEqual(await pivot.probe.mainSettings(), { model: "faux-main/main-2", thinkingLevel: "high" }, "the read is the record Durable resolves");
    assert.deepEqual(await pivot.core.setAgent({ conversation: "main", thinkingLevel: "low" }), { model: { provider: "faux-main", model: "main-2" }, thinkingLevel: "low" });

    const { ticketId } = await newTicket(pivot, () => executor.whenStarted(1));
    assert.deepEqual(await pivot.core.read({ kind: "agent", conversation: { ticketId } }), { model: { provider: "faux-exec", model: "exec-1" }, thinkingLevel: "medium" });
    assert.deepEqual(await pivot.core.setAgent({ conversation: { ticketId }, model: { provider: "faux-exec", model: "exec-2" } }), { model: { provider: "faux-exec", model: "exec-2" }, thinkingLevel: "medium" });
    assert.equal((await pivot.probe.executorSettings(ticketId)).model, "faux-exec/exec-2");
    assert.deepEqual(await pivot.core.setAgent({ conversation: { ticketId } }), { model: { provider: "faux-exec", model: "exec-2" }, thinkingLevel: "medium" }, "a call that names no field changes nothing");
    assert.deepEqual(await pivot.core.setAgent({ conversation: { ticketId }, model: null }), { thinkingLevel: "medium" }, "null clears the model");
    hold.resolve();
  } finally {
    await pivot.stop();
  }
});

test("setAgent refuses a bad or unknown conversation and a bad value, and a Ticket with no conversation yet has nothing to set", TEST_OPTIONS, async () => {
  const gate = deferred();
  const testHooks = {
    async failpoint(name: FailpointName) {
      if (name === "ticket.before-start-commit") await gate.promise;
    },
  };
  const pivot = await startPivot({ main: scripted(() => say("ok")), exec: execForFollowUps(), executor: profileExecutor({ submit: true }).extension, testHooks });
  try {
    await rejectsWith(pivot.core.setAgent(null as never), "invalid_input");
    await rejectsWith(pivot.core.setAgent({ conversation: "other" as never }), "invalid_input");
    await rejectsWith(pivot.core.setAgent({ conversation: { ticketId: "nope" } }), "unknown_ticket");
    await rejectsWith(pivot.core.setAgent({ conversation: "main", thinkingLevel: "loud" as never }), "invalid_input");
    await rejectsWith(pivot.core.setAgent({ conversation: "main", model: { provider: "", model: "x" } }), "invalid_input");
    await rejectsWith(pivot.core.read({ kind: "agent", conversation: { ticketId: "nope" } }), "unknown_ticket");

    const trigger = await pivot.messenger.emit({ text: "start work", addressed: false });
    const { ticketId } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work" });
    assert.equal(await pivot.core.read({ kind: "agent", conversation: { ticketId } }), undefined, "no Executor conversation yet, as entries answers");
    await rejectsWith(pivot.core.setAgent({ conversation: { ticketId }, thinkingLevel: "high" }), "unavailable");
  } finally {
    gate.resolve();
    await pivot.stop();
  }
});

test("a reopen keeps an Executor's configured level, since nothing re-applies it, and re-applies the host's Main settings", TEST_OPTIONS, async () => {
  const storage = shield(new MemoryStorage());
  const executor = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  const first = await startPivot({ main: mainForFollowUps(), exec: execForFollowUps(), executor: executor.extension, storage, telemetry });
  let ticketId: string;
  try {
    ({ ticketId } = await newTicket(first, () => executor.whenStarted(1)));
    await telemetry.waitFor(periodsSettled(first, ticketId, 1), "the period to end and seal");
    assert.deepEqual(await first.core.setAgent({ conversation: { ticketId }, thinkingLevel: "high" }), { thinkingLevel: "high" }, "the seal cleared the period's model, and the call names no new one");
    await first.core.setAgent({ conversation: "main", thinkingLevel: "high" });
  } finally {
    await first.stop();
  }

  const resume = deferred();
  const reopened = await startPivot({ main: mainForFollowUps(), exec: execForFollowUps({ gates: { 0: resume.promise } }), executor: executor.extension, storage, thinkingLevel: "low" });
  try {
    assert.deepEqual(await reopened.core.read({ kind: "agent", conversation: { ticketId } }), { thinkingLevel: "high" }, "an explicit configure outlives the open that made it");
    assert.equal((await reopened.core.read({ kind: "agent", conversation: "main" }))?.thinkingLevel, "low", "the host's thinking level is applied to Main on every open");

    const resumed = await reopened.core.receive(consoleTrigger("resume-1", "carry on"), { deliverTo: ticketId });
    assert.equal(resumed.delivery, "resumed");
    await telemetry.waitFor(async () => (await reopened.core.read({ kind: "agent", conversation: { ticketId } }))?.model !== undefined, "the resumed period to configure its model");
    assert.deepEqual(
      await reopened.core.read({ kind: "agent", conversation: { ticketId } }),
      { model: { provider: "faux-exec", model: "exec-1" }, thinkingLevel: "high" },
      "a period's start sets the model and leaves the configured level alone",
    );
  } finally {
    resume.resolve();
    await reopened.stop();
  }
});

// An agent entry's scope can move between opens (the skills entry from executor to main, a coding tool the same way).
// A resumed Ticket must re-select its Executor's extensions from the current profile, as Main's root does on every
// open; otherwise the reopened conversation keeps showing what the old settings gave it.
test("a resumed Ticket re-selects its Executor's extensions: a section the current profile no longer names is gone", TEST_OPTIONS, async () => {
  const MARK = "EXECUTOR-LISTING-MARK";
  // Installed in both opens (Main holds it, as a scope of "main" would leave it); only the first profile names it.
  const listing = defineExtension({ name: "pivot.test.listing", sections: [section("listing", () => MARK)] });
  const sectionsSeen: Record<string, unknown>[] = [];
  const recording = (exec: ReturnType<typeof execForFollowUps>) => ({
    ...exec,
    factory: ((context, ...rest) => {
      const sections: Record<string, unknown> = {};
      for (const message of context.messages as readonly { role: string; sections?: Record<string, unknown> }[]) {
        if (message.role === "system") Object.assign(sections, message.sections);
      }
      sectionsSeen.push(sections);
      return exec.factory(context, ...rest);
    }) as typeof exec.factory,
  });
  const storage = shield(new MemoryStorage());
  const telemetry = observedTelemetry();
  const before = profileExecutor({ submit: true, extensions: ["pivot.test.listing"] });
  const first = await startPivot({ main: mainForFollowUps(), exec: recording(execForFollowUps()), executor: before.extension, mainAgent: listing, storage, telemetry });
  let ticketId: string;
  try {
    ({ ticketId } = await newTicket(first, () => before.whenStarted(1)));
    await telemetry.waitFor(periodsSettled(first, ticketId, 1), "the period to end and seal");
  } finally {
    await first.stop();
  }
  assert.ok(sectionsSeen.length > 0 && sectionsSeen.every((sections) => String(sections.listing).includes(MARK)), "the first period shows the section");
  sectionsSeen.length = 0;

  const after = profileExecutor({ submit: true });
  const reopened = await startPivot({ main: mainForFollowUps(), exec: recording(execForFollowUps()), executor: after.extension, mainAgent: listing, storage, telemetry });
  try {
    const resumed = await reopened.core.receive(consoleTrigger("resume-1", "carry on"), { deliverTo: ticketId });
    assert.equal(resumed.delivery, "resumed");
    await telemetry.waitFor(periodsSettled(reopened, ticketId, 2), "the resumed period to end and seal");
    assert.ok(sectionsSeen.length > 0, "the Executor was asked again");
    for (const sections of sectionsSeen) assert.equal(sections.listing ?? null, null, "the resumed period no longer shows the section");
  } finally {
    await reopened.stop();
  }
});
