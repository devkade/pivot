import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFakeExecutor, createFakePaneDriver, createMemoryClaimStore, waitUntil } from "@pivot/extension-api/testing";
import type { ExecutorContext, ExecutorExtension } from "@pivot/extension-api";
import fc from "fast-check";
import type { PivotEvent } from "../src/events.ts";
import { mayStart } from "../src/executor-sessions.ts";
import { ticketIdOf } from "../src/ids.ts";
import { recordProgress } from "../src/progress-latch.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, deferred, mainThatAnswersInText, say, scripted, type Started, withPivot, withTimeout, workDirEnv } from "./kit.ts";
import { gatedExec } from "./stop-kit.ts";

const OPTIONS = { timeout: 30_000 };

const until = waitUntil;

test("mayStart is a count: under the limit starts, at it refuses, no limit never refuses", () => {
  assert.equal(mayStart(0, 1), true);
  assert.equal(mayStart(0, 4), true, "an empty Executor starts");
  assert.equal(mayStart(1, 1), false, "at the limit, nothing new starts");
  assert.equal(mayStart(9, 4), false);
  assert.equal(mayStart(1_000, Number.POSITIVE_INFINITY), true, "no limit never refuses");
});

test("the progress latch moves forward and never back, so a repeated progress changes nothing", () => {
  assert.equal(recordProgress({}, 5), 5);
  assert.equal(recordProgress({ lastProgressAt: 5 }, 9), 9);
  assert.equal(recordProgress({ lastProgressAt: 9 }, 5), 9, "an earlier accepted progress does not move the latch back");
  assert.equal(recordProgress({ lastProgressAt: 9 }, 9), 9);
});

test("an accepted progress Report moves the Ticket's progress latch", OPTIONS, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-progress-"));
  try {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    // After its progress Report the run holds at the next model call, so the period stays open and its state readable.
    const hold = deferred();
    const exec = gatedExec({
      gates: { 1: hold.promise },
      plan: (_last, index) => (index === 0 ? call("report", { state: "progress", text: "checking the build" }) : say("finished")),
    });
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    await withPivot({ main: mainThatAnswersInText(), exec, builtin, env: workDirEnv, messengerless: true, now: () => 1_000 }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "check the build"));
      await until(async () => (await core.read({ kind: "ticket", ticketId })) !== undefined, "the Ticket");
      await until(async () => (await probe.lastProgressAt(ticketId)) !== undefined, "the progress latch");
      assert.equal(await probe.lastProgressAt(ticketId), 1_000, "the accepted progress set the latch to the clock it was accepted at");
      hold.resolve();
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// P7's count limit, refused as a `failed` Report: with one session free, the second Ticket is told why instead of
// waiting silently or starting a session that does not exist.
test("a Ticket past the Executor's maxSessions gets a failed Report instead of starting", OPTIONS, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-limit-"));
  try {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home"), maxSessions: 1 };
    // The first Ticket keeps working: a progress Report ends no period, so it stays open and the session stays taken.
    const exec = scripted(() => call("report", { state: "progress", text: "still working" }));
    await withPivot({ main: mainThatAnswersInText(), exec, builtin, env: workDirEnv, messengerless: true }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("m1", "first piece of work"));
      await core.receive(consoleTrigger("m2", "second piece of work"));
      const said = async (): Promise<string> => (await probe.mainMessages()).map((message) => message.text).join("\n");
      await until(async () => /already runs its limit of 1 Tickets/.test(await said()), "the refusal");
      assert.match(await said(), /already runs its limit of 1 Tickets/, "the refusal reached the person");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Issue #50: a refused Ticket never started, so it holds no session; its failed Report ended its period.
// One Executor with a single session: A runs behind a gate, every later Ticket is refused while A runs, then A ends.
// `when` resolves on `started:<ticketId>` (the Executor's `start`), `failed:<ticketId>` (a period sealed with a `failed`
// Report; `nth` waits for the nth one) and `completed:<ticketId>` (a period sealed ready), whether it fired before or after the call.
async function withOneSessionBusy(
  refused: readonly string[],
  body: (pivot: { readonly core: Started["core"]; readonly started: () => string[]; readonly when: (key: string, nth?: number) => Promise<string> }) => Promise<void>,
  whileBusy?: (core: Started["core"], deliveries: readonly unknown[], when: (key: string, nth?: number) => Promise<string>) => Promise<void>,
): Promise<void> {
  const counts = new Map<string, number>();
  const waiting = new Map<string, () => void>();
  const fire = (key: string): void => {
    const nth = (counts.get(key) ?? 0) + 1;
    counts.set(key, nth);
    waiting.get(`${key}#${nth}`)?.();
  };
  const when = (key: string, nth = 1): Promise<string> => {
    if ((counts.get(key) ?? 0) >= nth) return Promise.resolve(key);
    const signal = deferred<string>();
    waiting.set(`${key}#${nth}`, () => signal.resolve(key));
    return signal.promise;
  };
  const fake = createFakeExecutor({ maxSessions: 1 });
  const executor: ExecutorExtension = {
    ...fake,
    async start(assignment, context) {
      await fake.start(assignment, context);
      fire(`started:${assignment.ticketId}`);
    },
  };
  const ticketA = ticketIdOf(CONSOLE_SOURCE, "a", 0);
  const gate = deferred();
  fake.script(ticketA, [{ state: "ready", text: "done A" }], { gate: gate.promise });
  const onEvent = (event: PivotEvent): void => {
    if (event.kind === "ticket-finished") fire(`${event.outcome}:${event.ticketId}`);
  };
  await withPivot({ main: mainThatAnswersInText(), executor, messengerless: true, onEvent }, async ({ core }) => {
    await core.receive(consoleTrigger("a", "first piece of work"));
    await withTimeout(when(`started:${ticketA}`), "A to start");
    for (const triggerId of refused) {
      await core.receive(consoleTrigger(triggerId, `refused piece of work ${triggerId}`));
      await withTimeout(when(`failed:${ticketIdOf(CONSOLE_SOURCE, triggerId, 0)}`), `${triggerId} to be refused`);
    }
    try {
      await whileBusy?.(core, fake.delivered, when);
    } finally {
      gate.resolve();
    }
    await withTimeout(when(`completed:${ticketA}`), "A to end");
    await body({ core, started: () => fake.started.map((assignment) => `${assignment.reason}:${assignment.ticketId}`), when });
  });
}

test("V2: a capacity-refused Ticket does not hand a delivery to the Executor", OPTIONS, async () => {
  await withOneSessionBusy(["b"], async () => {}, async (core, deliveries, when) => {
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "b", 0);
    const trigger = consoleTrigger("follow-up", "one more thing");
    await core.receive(trigger);
    // The refused period ended, so the delivery resumes the Ticket in a new period; that period meets the full Executor too.
    assert.equal((await core.deliver({ ticketId, source: trigger.source, triggerId: trigger.triggerId })).result, "resumed");
    await withTimeout(when(`failed:${ticketId}`, 2), "the resumed period to be refused");
    assert.deepEqual(deliveries, [], "a refused Ticket must not run through deliver");
  });
});

test("a refused Ticket holds no session: after the running one ends, the next Ticket starts", OPTIONS, async () => {
  await withOneSessionBusy(["b"], async ({ core, when }) => {
    const ticketC = ticketIdOf(CONSOLE_SOURCE, "c", 0);
    await core.receive(consoleTrigger("c", "third piece of work"));
    const first = await withTimeout(Promise.race([when(`started:${ticketC}`), when(`failed:${ticketC}`)]), "C to start or be refused");
    assert.equal(first, `started:${ticketC}`, "C started: the refused B holds no session");
  });
});

test("two refused Tickets do not count each other: a retry of one starts once the running one ends", OPTIONS, async () => {
  await withOneSessionBusy(["b", "c"], async ({ core, started, when }) => {
    const ticketA = ticketIdOf(CONSOLE_SOURCE, "a", 0);
    const ticketB = ticketIdOf(CONSOLE_SOURCE, "b", 0);
    assert.equal((await core.retry({ ticketId: ticketB })).result, "retried");
    await withTimeout(when(`started:${ticketB}`), "B's retry to start");
    assert.deepEqual(started(), [`start:${ticketA}`, `retry:${ticketB}`], "B's retry started: the refused C holds no session");
  });
});

test("a retry that finds the Executor full ends in a failed Report; a later retry starts after a session frees", OPTIONS, async () => {
  const ticketA = ticketIdOf(CONSOLE_SOURCE, "a", 0);
  const ticketB = ticketIdOf(CONSOLE_SOURCE, "b", 0);
  await withOneSessionBusy(["b"], async ({ core, started, when }) => {
    const retried = await core.retry({ ticketId: ticketB });
    assert.equal(retried.result, "retried");
    await withTimeout(when(`started:${ticketB}`), "B's retry to start");
    assert.deepEqual(started(), [`start:${ticketA}`, `retry:${ticketB}`], "the retry starts after A ends");
  }, async (core, _deliveries, when) => {
    assert.deepEqual(await core.retry({ ticketId: ticketB }), { result: "retried", ticketId: ticketB, assignment: 2 });
    await withTimeout(when(`failed:${ticketB}`, 2), "the retry period to be refused");
    assert.equal((await core.read({ kind: "ticket", ticketId: ticketB }))?.status, "failed");
  });
});

test("a thrown start does not keep a session that was only reserved", OPTIONS, async () => {
  const ticketA = ticketIdOf(CONSOLE_SOURCE, "a", 0);
  const ticketB = ticketIdOf(CONSOLE_SOURCE, "b", 0);
  const fake = createFakeExecutor({ maxSessions: 1 });
  const executor: ExecutorExtension = {
    ...fake,
    async start(assignment, context) {
      if (assignment.ticketId === ticketA) throw new Error("could not start A");
      await fake.start(assignment, context);
    },
  };
  await withPivot({ main: mainThatAnswersInText(), executor, messengerless: true }, async ({ core }) => {
    await core.receive(consoleTrigger("a", "first piece of work"));
    const latestReport = async (ticketId: string) => (await core.read({ kind: "ticket", ticketId }))?.latestReport;
    await until(async () => (await latestReport(ticketA))?.state === "failed", "A's start failure");
    await core.receive(consoleTrigger("b", "second piece of work"));
    await until(async () => fake.started.length > 0 || (await latestReport(ticketB))?.state === "failed", "B's start or refusal");
    assert.deepEqual(fake.started.map((assignment) => assignment.ticketId), [ticketB], "B can use the released session");
  });
});

const sessionLimits = fc.integer({ min: 1, max: 4 });

test("bffaed2a: refused Tickets do not take capacity from fresh starts or retries", OPTIONS, async () => {
  const property = fc.asyncProperty(sessionLimits, fc.integer({ min: 2, max: 4 }), fc.nat(), fc.boolean(), async (maxSessions, refusals, choice, retryFirst) => {
    const executor = createFakeExecutor({ maxSessions });
    await withPivot({ main: mainThatAnswersInText(), executor, messengerless: true }, async ({ core }) => {
      async function open(triggerId: string, expected: "started" | "refused") {
        const ticketId = ticketIdOf(CONSOLE_SOURCE, triggerId, 0);
        await core.receive(consoleTrigger(triggerId, triggerId));
        const observed = async () => {
          if (executor.started.some((assignment) => assignment.ticketId === ticketId)) return "started";
          if ((await core.read({ kind: "ticket", ticketId }))?.latestReport?.state === "failed") return "refused";
        };
        await until(async () => (await observed()) !== undefined, `${triggerId} to start or be refused`);
        assert.equal(await observed(), expected, triggerId);
        return ticketId;
      }

      const busy: string[] = [];
      for (let i = 0; i < maxSessions; i++) busy.push(await open(`busy-${i}`, "started"));
      const refused: string[] = [];
      for (let i = 0; i < refusals; i++) refused.push(await open(`refused-${i}`, "refused"));
      const ticketId = refused[choice % refusals]!;
      const retryRefused = async () => {
        assert.deepEqual(await core.retry({ ticketId }), { result: "retried", ticketId, assignment: 2 });
        await until(async () => executor.started.at(-1)?.ticketId === ticketId, "the retry to start");
      };

      assert.equal((await core.stop({ ticketId: busy[choice % maxSessions]! })).result, "stopped");
      if (retryFirst) {
        await retryRefused();
        assert.equal((await core.stop({ ticketId })).result, "stopped");
        await open("fresh", "started");
      } else {
        const fresh = await open("fresh", "started");
        assert.equal((await core.stop({ ticketId: fresh })).result, "stopped");
        await retryRefused();
      }
    });
  });
  await fc.assert(property, { seed: 0x3ffaed2a, numRuns: 16 });
});

test("9fc6ddee: an in-flight start holds its slot until failure; a retry the full Executor refuses starts nothing", OPTIONS, async () => {
  const property = fc.asyncProperty(sessionLimits, fc.integer({ min: 1, max: 4 }), async (maxSessions, retryCount) => {
    const fake = createFakeExecutor({ maxSessions });
    const startingId = ticketIdOf(CONSOLE_SOURCE, "starting", 0);
    const refusedId = ticketIdOf(CONSOLE_SOURCE, "refused", 0);
    const entered = deferred();
    const fail = deferred();
    const executor: ExecutorExtension = {
      ...fake,
      async start(assignment, context) {
        if (assignment.ticketId === startingId) {
          entered.resolve();
          await fail.promise;
          throw new Error("start failed");
        }
        await fake.start(assignment, context);
      },
    };
    let refusals = 0;
    const onEvent = (event: PivotEvent): void => {
      if (event.kind === "ticket-finished" && event.ticketId === refusedId && event.outcome === "failed") refusals += 1;
    };
    await withPivot({ main: mainThatAnswersInText(), executor, messengerless: true, onEvent }, async ({ core }) => {
      const latest = async (ticketId: string) => (await core.read({ kind: "ticket", ticketId }))?.latestReport;
      try {
        for (let i = 1; i < maxSessions; i++) {
          await core.receive(consoleTrigger(`busy-${i}`, "occupy a session"));
          await until(() => fake.started.length === i, `busy-${i} to start`);
        }
        await core.receive(consoleTrigger("starting", "start in the last slot"));
        await withTimeout(entered.promise, "the last start to enter the Executor");
        await core.receive(consoleTrigger("refused", "try the last slot"));
        await until(async () => fake.started.length === maxSessions || (await latest(refusedId))?.state === "failed", "the competing start to decide");
        assert.equal((await latest(refusedId))?.state, "failed");

        for (let i = 0; i < retryCount; i++) {
          assert.equal((await core.retry({ ticketId: refusedId })).result, "retried");
          await until(async () => refusals === i + 2, "the retry period to be refused");
        }
        assert.equal(fake.started.length, maxSessions - 1);
      } finally {
        fail.resolve();
      }

      await until(async () => (await latest(startingId))?.state === "failed", "the in-flight start to fail");
      assert.equal((await core.retry({ ticketId: refusedId })).result, "retried");
      await until(async () => fake.started.at(-1)?.ticketId === refusedId, "the refused Ticket's retry to start");
    });
  });
  await fc.assert(property, { seed: 0x1fc6ddee, numRuns: 16 });
});

test("a pane the dead generation left alive is killed by reconcile on open, and an open Ticket's pane is left alone", OPTIONS, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-reconcile-"));
  try {
    const driver = createFakePaneDriver({ name: "pane", maxSessions: 8 });
    // A pane for a Ticket that no longer exists, left behind by a generation killed before `stop`.
    const goneContext: ExecutorContext = {
      core: { progress: async () => "relayed", report: async () => {} },
      workDir: join(dir, "work", "gone-ticket"),
      ticketId: "gone-ticket",
      claim: createMemoryClaimStore(),
    };
    driver.script("gone-ticket", [{ state: "progress", text: "halfway" }]);
    await driver.start({ ticketId: "gone-ticket", number: 1 } as never, goneContext);
    assert.equal(driver.isPaneAlive("gone-ticket"), true, "the pane is alive before the open");

    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const exec = scripted(() => call("report", { state: "progress", text: "still working" }));
    const config = { main: mainThatAnswersInText(), exec, builtin, env: workDirEnv, messengerless: true, executors: { pane: driver as never }, defaultExecutor: "pane" };
    await withPivot(config, async ({ core }) => {
      await core.receive(consoleTrigger("m1", "long piece of work"));
      await until(() => driver.started.some((started) => started.ticketId !== "gone-ticket"), "the pane to start");
      const openTicket = driver.started.find((started) => started.ticketId !== "gone-ticket")!.ticketId;
      assert.equal(driver.isPaneAlive(openTicket), true, "an open Ticket's pane keeps running");
    });
    assert.deepEqual(driver.reconciledAway, ["gone-ticket"], "the dead generation's pane is gone");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
