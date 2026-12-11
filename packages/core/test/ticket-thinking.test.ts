import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { candidateLines } from "../src/candidates.ts";
import { CoreError } from "../src/index.ts";
import { ticketIdOf } from "../src/ids.ts";
import { formatTicket } from "../src/view-text.ts";
import { parseCandidates } from "./follow-format.ts";
import { execForFollowUps, periodsSettled } from "./follow-kit.ts";
import { call, CONSOLE_SOURCE as SOURCE, consoleTrigger, deferred, observedTelemetry, parseTrigger, say, scripted, startPivot, withPivot, workDirEnv } from "./kit.ts";
import { profileExecutor, shield, TEST_OPTIONS } from "./recovery-kit.ts";

const quietMain = () => scripted(() => say("ok"));

// A Ticket's Executor runs at a thinking level of its own: the configured one for every Ticket
// (`models.executor.thinkingLevel`), the Executor's own setting above that, and a person's request for one Ticket
// above both, kept on resume. Absent everywhere, everything is as it was before the setting existed.

test("without the setting the Executor keeps the shared thinking level and no new text appears", TEST_OPTIONS, async () => {
  const executor = profileExecutor({ submit: true });
  const hold = deferred();
  await withPivot({ main: quietMain(), exec: execForFollowUps({ gates: { 0: hold.promise } }), executor: executor.extension, thinkingLevel: "low" }, async ({ core }) => {
    try {
      await core.receive(consoleTrigger("default", "work"));
      const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: "default", brief: "work" });
      await executor.whenStarted(1);
      assert.equal((await core.read({ kind: "agent", conversation: { ticketId } }))?.thinkingLevel, "low", "the shared level, as before the Executor had one of its own");
      assert.equal((await core.read({ kind: "agent", conversation: "main" }))?.thinkingLevel, "low");
      const view = await core.read({ kind: "ticket", ticketId });
      assert.ok(view);
      assert.doesNotMatch(formatTicket(view, 0), /\nthinking:/, "no new text when no level is named");
    } finally {
      hold.resolve();
    }
  });
});

test("the configured Executor thinking level reaches its Tickets and leaves Main's level alone", TEST_OPTIONS, async () => {
  const executor = profileExecutor({ submit: true });
  const hold = deferred();
  await withPivot({ main: quietMain(), exec: execForFollowUps({ gates: { 0: hold.promise } }), executor: executor.extension, thinkingLevel: "low", ...{ executorThinkingLevel: "high" } }, async ({ core }) => {
    try {
      await core.receive(consoleTrigger("configured", "work"));
      const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: "configured", brief: "work" });
      await executor.whenStarted(1);
      assert.equal((await core.read({ kind: "agent", conversation: { ticketId } }))?.thinkingLevel, "high");
      assert.equal((await core.read({ kind: "agent", conversation: "main" }))?.thinkingLevel, "low", "Main keeps the shared level");
    } finally {
      hold.resolve();
    }
  });
});

test("an Executor's own thinking level still wins over the configured Executor level", TEST_OPTIONS, async () => {
  const executor = profileExecutor({ submit: true, ...{ thinkingLevel: "medium" } });
  const hold = deferred();
  await withPivot(
    { main: quietMain(), exec: execForFollowUps({ gates: { 0: hold.promise } }), executor: executor.extension, thinkingLevel: "low", ...{ executorThinkingLevel: "high" } },
    async ({ core }) => {
      try {
        await core.receive(consoleTrigger("own", "work"));
        const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: "own", brief: "work" });
        await executor.whenStarted(1);
        assert.equal((await core.read({ kind: "agent", conversation: { ticketId } }))?.thinkingLevel, "medium");
      } finally {
        hold.resolve();
      }
    },
  );
});

// R-03: Durable applies an agent only when it creates the conversation, so a changed setting must be shown to reach the
// conversation a Ticket starts after it.
test("a live change of the Executor level reaches the next Ticket and leaves Main's level alone", TEST_OPTIONS, async () => {
  const executor = profileExecutor({ submit: true });
  const hold = deferred();
  await withPivot({ main: quietMain(), exec: execForFollowUps({ gates: { 0: hold.promise, 1: hold.promise } }), executor: executor.extension, thinkingLevel: "low" }, async ({ core, pivot }) => {
    try {
      await core.receive(consoleTrigger("before", "work"));
      const first = await core.createTicket({ source: SOURCE, triggerId: "before", brief: "work" });
      await executor.whenStarted(1);
      assert.equal((await core.read({ kind: "agent", conversation: { ticketId: first.ticketId } }))?.thinkingLevel, "low");
      await pivot.reconfigure({ executorThinkingLevel: "high" });
      await core.receive(consoleTrigger("after", "more work"));
      const second = await core.createTicket({ source: SOURCE, triggerId: "after", brief: "more work" });
      await executor.whenStarted(2);
      assert.equal((await core.read({ kind: "agent", conversation: { ticketId: second.ticketId } }))?.thinkingLevel, "high", "the Ticket that starts after the change runs at the new level");
      assert.equal((await core.read({ kind: "agent", conversation: "main" }))?.thinkingLevel, "low", "Main's level is not the Executor's");
    } finally {
      hold.resolve();
    }
  });
});

test("create_ticket passes the person's thinking level to the Executor session and Ticket detail", TEST_OPTIONS, async () => {
  const executor = profileExecutor({ submit: true });
  const hold = deferred();
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    return trigger ? call("create_ticket", { triggerRef: trigger.ref, brief: "work", thinkingLevel: "high" }) : say("ok");
  });
  await withPivot({ main, exec: execForFollowUps({ gates: { 0: hold.promise } }), executor: executor.extension }, async ({ core }) => {
    try {
      await core.receive(consoleTrigger("chosen", "use high"));
      await executor.whenStarted(1);
      const ticketId = ticketIdOf(SOURCE, "chosen", 0);
      assert.equal((await core.read({ kind: "agent", conversation: { ticketId } }))?.thinkingLevel, "high");
      const view = await core.read({ kind: "ticket", ticketId });
      assert.ok(view);
      assert.match(formatTicket(view, 0), /\nthinking: high/);
      const summary = (await core.read({ kind: "tickets" })).items.find((item) => item.ticketId === ticketId) as { thinkingLevel?: string } | undefined;
      assert.equal(summary?.thinkingLevel, "high");
      assert.equal((await core.read({ kind: "agent", conversation: "main" }))?.thinkingLevel, "medium", "Main's level is untouched");
    } finally {
      hold.resolve();
    }
  });
});

test("the built-in Executor uses the requested thinking level instead of its configured one", TEST_OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const hold = deferred();
  const dir = await mkdtemp(join(tmpdir(), "pivot-ticket-thinking-"));
  try {
    await withPivot({ main: quietMain(), exec: execForFollowUps({ gates: { 0: hold.promise } }), builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home"), thinkingLevel: "low" }, env: workDirEnv, telemetry, messengerless: true }, async ({ core }) => {
      try {
        await core.receive(consoleTrigger("builtin-thinking", "use high"));
        const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: "builtin-thinking", brief: "work", ...{ thinkingLevel: "high" } });
        await telemetry.waitFor(async () => (await core.read({ kind: "ticket", ticketId }))?.assignments === 1, "the built-in Executor's Assignment to start");
        assert.equal((await core.read({ kind: "agent", conversation: { ticketId } }))?.thinkingLevel, "high", "the requested level, not the built-in Executor's own low");
        assert.equal(((await core.read({ kind: "ticket", ticketId })) as { thinkingLevel?: string } | undefined)?.thinkingLevel, "high");
      } finally {
        hold.resolve();
      }
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an Executor that manages its own model refuses a Ticket thinking level rather than ignoring it", TEST_OPTIONS, async () => {
  const executor = createFakeExecutor();
  await withPivot({ main: quietMain(), executor }, async ({ core, messenger }) => {
    await core.receive(consoleTrigger("external", "use high"));
    await assert.rejects(core.createTicket({ source: SOURCE, triggerId: "external", brief: "work", ...{ thinkingLevel: "high" } }), /manages its own/);
    assert.equal(await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, "external", 0) }), undefined);
    assert.equal(messenger.openedThreads.length, 0);
    assert.deepEqual(executor.started, []);
  });
});

test("retry refuses a switch to an Executor that cannot apply the Ticket's thinking level", TEST_OPTIONS, async () => {
  const alpha = profileExecutor({ submit: true });
  const external = createFakeExecutor();
  const telemetry = observedTelemetry();
  const exec = scripted(async () => call("report", { state: "failed", text: "try again" }));
  await withPivot({ main: quietMain(), exec, executors: { alpha: { ...alpha.extension, name: "thinking-alpha" }, external }, defaultExecutor: "alpha", telemetry }, async (pivot) => {
    await pivot.core.receive(consoleTrigger("retry-thinking", "use high"));
    const { ticketId } = await pivot.core.createTicket({ source: SOURCE, triggerId: "retry-thinking", brief: "work", ...{ thinkingLevel: "high" } });
    await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the failed period to seal");
    await assert.rejects(pivot.core.retry({ ticketId, executor: "external" }), (error: unknown) => error instanceof CoreError && error.code === "invalid_input" && /manages its own/.test(error.message));
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.assignments, 1, "refusal creates no new period");
    assert.deepEqual(external.started, []);
  });
});

test("createTicket refuses an unknown thinking level before making a Ticket or opening a thread", TEST_OPTIONS, async () => {
  await withPivot({ main: quietMain(), executor: profileExecutor({ submit: false }).extension }, async ({ core, messenger }) => {
    await core.receive(consoleTrigger("bad", "work"));
    for (const level of ["extreme", "", 3, null]) {
      await assert.rejects(
        core.createTicket({ source: SOURCE, triggerId: "bad", brief: "work", ...{ thinkingLevel: level as never } }),
        (error: unknown) => error instanceof CoreError && error.code === "invalid_input" && /thinkingLevel must be one of/.test(error.message),
      );
      assert.equal(await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, "bad", 0) }), undefined);
      assert.equal(messenger.openedThreads.length, 0);
    }
  });
});

test("candidate cards show the requested thinking level and leave default cards byte-for-byte unchanged", () => {
  const card = { ticketId: "t", displayId: "work-t", vias: ["start-thread" as const], stage: "open" as const, title: "Work", delivery: "continue" as const, status: "working" as const, questions: [], at: 1 };
  const before = ["candidate tickets (found by the router; nothing is connected automatically):", '- ticket work-t (open) "Work"', "  via: start-thread", "  delivery: continue"];
  assert.deepEqual(candidateLines([card], { canAttach: true }), before);
  const chosen = candidateLines([{ ...card, ...{ thinkingLevel: "high" } }], { canAttach: true });
  assert.deepEqual(chosen, [...before.slice(0, 3), "  thinking: high", before[3]]);
  assert.equal(parseCandidates(chosen.join("\n")).cards[0]?.ticketId, "work-t");
});

test("reopen with a changed Executor level and resume keep the Ticket's requested thinking level", TEST_OPTIONS, async () => {
  const storage = shield(new MemoryStorage());
  const telemetry = observedTelemetry();
  const executor = profileExecutor({ submit: true });
  const first = await startPivot({ main: quietMain(), exec: execForFollowUps(), executor: executor.extension, storage, telemetry, thinkingLevel: "low" });
  let ticketId: string;
  try {
    await first.core.receive(consoleTrigger("resume-level", "use high"));
    ({ ticketId } = await first.core.createTicket({ source: SOURCE, triggerId: "resume-level", brief: "work", ...{ thinkingLevel: "high" } }));
    await telemetry.waitFor(periodsSettled(first, ticketId, 1), "the first period to seal");
  } finally {
    await first.stop();
  }
  const hold = deferred();
  const second = await startPivot({ main: quietMain(), exec: execForFollowUps({ gates: { 0: hold.promise } }), executor: executor.extension, executorModel: { provider: "faux-exec", modelId: "exec-2" }, ...{ executorThinkingLevel: "low" }, storage, telemetry });
  try {
    const resumed = await second.core.receive(consoleTrigger("resume-level-again", "carry on"), { deliverTo: ticketId });
    assert.equal(resumed.delivery, "resumed");
    await telemetry.waitFor(async () => (await second.core.read({ kind: "ticket", ticketId }))?.assignments === 2, "the resumed period to start");
    assert.equal((await second.core.read({ kind: "agent", conversation: { ticketId } }))?.thinkingLevel, "high", "the Ticket's own level survives the restart and the new configured level");
    const view = await second.core.read({ kind: "ticket", ticketId });
    assert.ok(view);
    assert.match(formatTicket(view, 0), /\nthinking: high/);
  } finally {
    hold.resolve();
    await second.stop();
  }
});
