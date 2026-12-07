// G6: an external Executor (no `agentProfile`: the core makes it no conversation) whose own `start`/`deliver`/`stop`
// call records its effect, then crashes right after that call returns. The crash is not a core failpoint: it is the
// Durable task engine's own checkpoint commit, right after the extension call, failing because the extension itself
// armed the storage before returning (a bare throw is not this story: the review found it reads as an extension
// error, "could not start", and the Ticket never converges). The design review verified this crash setup works.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import type { ExecutorExtension } from "@pivot/extension-api";
import type { PivotProbe } from "../../src/failpoints.ts";
import { ticketIdOf } from "../../src/ids.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, deferred, mainThatAnswersInText, observedTelemetry, openedIn, parseReport, parseTrigger, quiesce, say, scripted, startPivot, type Scripted, type Started, withPivot, withTimeout } from "../kit.ts";
import { armedBy, assertExactPosts, assertQuietReopen, crashAt, fell, fellArmed, MAIN_START, RESULT_TEXT, shield, TEST_OPTIONS, TICKET_ID } from "../recovery-kit.ts";
import { holdAt, hooksOf } from "../stop-kit.ts";

// The brief `mainThatRelays` gives `create_ticket`, and the line Main itself says in the new thread: shared by EX1-EX3
// so each can assert the exact per-thread post list, the same shape X2/X3/X6 expect of a real SIGKILL at the same points.
const BRIEF = "write hello.txt containing hi";
const ACK = MAIN_START;

// `recovery-kit.ts`'s `mainThatRelays` calls `create_ticket` for every Trigger card it sees, which is wrong for EX2's
// second (follow-up) Trigger: it would open a second Ticket instead of letting the explicit `core.deliver` below reach
// the first one. A local Main that creates once and otherwise replies "ok", mirroring the e2e child's own Main script
// (`packages/e2e/test/executors/child.ts`, which only calls `create_ticket` on a Trigger whose text requests the work).
function mainThatCreatesOnce(): Scripted {
  let created = false;
  let answered = false;
  return scripted((last) => {
    // Main answers in the Ticket's new thread itself, once: the core posts nothing there at creation.
    const opened = openedIn(last);
    if (opened !== undefined) {
      if (answered) return say("ok");
      answered = true;
      return call("reply", { threadKey: opened.thread, text: MAIN_START });
    }
    if (last.role === "toolResult") return say("ok");
    const trigger = parseTrigger(last.text);
    if (trigger) {
      if (created) return say("ok");
      created = true;
      return call("create_ticket", { triggerRef: trigger.ref, brief: BRIEF });
    }
    const report = parseReport(last.text);
    if (report) return call("reply", { threadKey: report.thread, text: report.body });
    return say("ok");
  });
}

// Wraps one open plus a way to make the next, so `assertQuietReopen` can drive a further clean open after EX1-EX3's
// own crash-and-recover already proved convergence: nothing in that extra open may post, read or call differently.
interface ExWorld {
  readonly pivot: Started;
  readonly messenger: FakeMessenger;
  reopen(): Promise<ExWorld>;
}
function worldFrom(pivot: Started, again: () => Promise<Started>): ExWorld {
  return { pivot, messenger: pivot.messenger, reopen: async () => worldFrom(await again(), again) };
}

type EffectKind = "start" | "deliver" | "stop";
interface Effect {
  readonly kind: EffectKind;
  readonly ticketId: string;
  readonly key?: string;
}

// An external Executor whose chosen call (`crashOn`) records its effect, arms the shared storage, and returns
// normally on its first invocation; every later invocation (the replay Recovery makes) records the effect and
// completes the work instead, so the story converges. `start` and `deliver` report `ready` once past the crash;
// `stop` never reports (nothing to report for a stopped Ticket).
function crashingExternalExecutor(crashOn: EffectKind) {
  const effects: Effect[] = [];
  const armed = deferred<void>();
  let arm: () => void = () => {};
  let hits = 0;
  // True exactly once, for the crashing call; every later call of the same kind returns false and the extension does its work.
  // The short wait before arming mirrors the gap a real SIGKILL has too: the watcher sends it only after observing the
  // effect, by which time other work already queued (here, Main's own reaction to a tool result) has had its turn.
  const crashesNow = async (kind: EffectKind): Promise<boolean> => {
    if (kind !== crashOn) return false;
    hits += 1;
    if (hits > 1) return false;
    await new Promise((resolve) => setTimeout(resolve, 20));
    arm();
    armed.resolve();
    return true;
  };
  const extension: ExecutorExtension = {
    kind: "executor",
    name: "crash-external",
    description: "An external executor that crashes right after its own effect lands.",
    async start(assignment, context) {
      effects.push({ kind: "start", ticketId: assignment.ticketId });
      if (await crashesNow("start")) return;
      if (crashOn === "start") await context.core.report({ ticketId: assignment.ticketId, state: "ready", text: RESULT_TEXT, evidence: "done" });
    },
    async deliver(ticketId, _input, context, delivery) {
      effects.push({ kind: "deliver", ticketId, key: delivery.key });
      if (await crashesNow("deliver")) return;
      if (crashOn === "deliver") await context.core.report({ ticketId, state: "ready", text: RESULT_TEXT, evidence: "done" });
    },
    async stop(ticketId) {
      effects.push({ kind: "stop", ticketId });
      await crashesNow("stop");
    },
  };
  return { extension, effects, armedSignal: armed.promise, setArm: (fn: () => void) => (arm = fn) };
}

async function startStory(crashOn: EffectKind) {
  const main = mainThatCreatesOnce();
  const kit = crashingExternalExecutor(crashOn);
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  const { storage, arm } = armedBy(base);
  kit.setArm(arm);
  const telemetry = observedTelemetry();
  const first = await startPivot({ main, executor: kit.extension, messenger, storage, telemetry });
  await messenger.emit({ text: "please write hello.txt" });
  await telemetry.waitFor(async () => kit.effects.some((effect) => effect.kind === "start"), "the Ticket to start");
  return { main, kit, messenger, base, first };
}

async function reopen(main: Scripted, kit: ReturnType<typeof crashingExternalExecutor>, messenger: FakeMessenger, base: Storage) {
  const telemetry = observedTelemetry();
  const pivot = await startPivot({ main, executor: kit.extension, messenger: messenger.restart(), storage: shield(base), telemetry });
  await telemetry.waitFor(async () => (await pivot.core.read({ kind: "ticket", ticketId: TICKET_ID }))?.stage !== "open", "the Ticket to converge");
  return pivot;
}

test("EX1: a crash right after extension.start's own effect lands: the Ticket converges, no new Assignment number, Main gets one card and one report, exact posts, quiet reopen", TEST_OPTIONS, async () => {
  const { main, kit, messenger, base, first } = await startStory("start");
  const startThread = first.messenger.openedThreads[0]!.threadKey;
  await fellArmed(first, kit.armedSignal);
  assert.equal(kit.effects.filter((effect) => effect.kind === "start").length, 1, "one start effect before the crash");

  const pivot = await reopen(main, kit, messenger, base);
  const view = await pivot.core.read({ kind: "ticket", ticketId: TICKET_ID });
  assert.equal(view?.stage, "completed");
  assert.equal(view?.outcome?.text, RESULT_TEXT);
  assert.deepEqual([...new Set(kit.effects.filter((effect) => effect.kind === "start").map((effect) => effect.ticketId))], [TICKET_ID], "no new Assignment number appeared; the same Ticket was re-invoked");
  assert.equal(main.calls.filter((call) => call.text.startsWith("[trigger")).length, 1, "Main got one card for the one Trigger");
  assert.equal(main.calls.filter((call) => parseReport(call.text)?.body === RESULT_TEXT).length, 1, "Main got one report of the completed work");
  assert.equal(pivot.execFaux.state.callCount, 0, "the default built-in Executor never ran (no agent-profile conversation was ever used)");
  await quiesce(pivot, pivot.messenger);
  assertExactPosts({ pivot, messenger: pivot.messenger }, startThread, [ACK, RESULT_TEXT]);

  const counters = () => ({ mainCalls: main.calls.length, effects: kit.effects.length });
  const reopened = await assertQuietReopen(worldFrom(pivot, () => reopen(main, kit, messenger, base)), counters, TICKET_ID);
  await reopened.pivot.stop();
});

test("V3: a start that survived a crash still owns the last session", TEST_OPTIONS, async () => {
  const base = new MemoryStorage();
  const { storage, arm } = armedBy(base);
  const armed = deferred();
  const starting = deferred();
  const crash = deferred();
  const second = holdAt("ticket.before-start-commit", 2);
  const ticketA = ticketIdOf(CONSOLE_SOURCE, "a", 0);
  const ticketB = ticketIdOf(CONSOLE_SOURCE, "b", 0);
  const live = new Set<string>();
  let crashed = false;
  const executor: ExecutorExtension & { maxSessions: number } = {
    kind: "executor", name: "external", description: "An external session that survives a crash", maxSessions: 1,
    async start({ ticketId }) {
      live.add(ticketId);
      if (ticketId === ticketA && !crashed) {
        crashed = true;
        starting.resolve();
        await crash.promise;
        arm();
        armed.resolve();
      }
    },
    async deliver() {},
    async stop(ticketId) { live.delete(ticketId); },
  };
  const config = { main: mainThatAnswersInText(), executor, messengerless: true };
  const first = await startPivot({ ...config, storage, testHooks: hooksOf(second) });
  try {
    await first.core.receive(consoleTrigger("a", "first"));
    await withTimeout(starting.promise, "A to start outside the core");
    await first.core.receive(consoleTrigger("b", "second"));
    await withTimeout(second.reached, "B to exist before its start commit");
    crash.resolve();
    await withTimeout(armed.promise, "the storage crash to arm");
  } finally {
    crash.resolve();
    second.release();
  }
  await fellArmed(first, armed.promise);

  const resumed = holdAt("ticket.before-start-commit");
  const recovered = holdAt("recovery.after-assignments");
  const telemetry = observedTelemetry();
  const opening = withPivot({ ...config, storage: shield(base), telemetry, testHooks: hooksOf(resumed, recovered) }, async ({ core }) => {
    await telemetry.waitFor(async () => live.has(ticketB) || (await core.read({ kind: "ticket", ticketId: ticketB }))?.latestReport?.state === "failed", "B to start or be refused");
    assert.deepEqual([...live], [ticketA], "Recovery must not uncount the surviving session and let B start");
  });
  try {
    await withTimeout(resumed.reached, "B's resumed start phase");
    await withTimeout(recovered.reached, "Recovery to handle A while B has no reservation");
  } finally {
    resumed.release();
    recovered.release();
    await opening;
  }
});

test("L2: a restarted Ticket keeps its Executor slot while its ready Report settles", TEST_OPTIONS, async () => {
  const base = new MemoryStorage();
  const crash = crashAt("ticket.before-start-commit");
  const ticketA = ticketIdOf(CONSOLE_SOURCE, "a", 0);
  const ticketB = ticketIdOf(CONSOLE_SOURCE, "b", 0);
  const live = new Set<string>();
  let peak = 0;
  const executor: ExecutorExtension & { maxSessions: number } = {
    kind: "executor", name: "external", description: "An external session", maxSessions: 1,
    async start({ ticketId }, context) {
      live.add(ticketId);
      peak = Math.max(peak, live.size);
      if (ticketId === ticketA) await context.core.report({ ticketId, state: "ready", text: RESULT_TEXT, evidence: "done" });
    },
    async deliver() {},
    async stop(ticketId) { live.delete(ticketId); },
  };
  const config = { main: mainThatAnswersInText(), executor, messengerless: true };
  const first = await startPivot({ ...config, storage: crash.wrap(base), testHooks: crash.hooks });
  await first.core.receive(consoleTrigger("a", "first"));
  await fell(first, crash);

  const admission = holdAt("ticket.after-session-admission");
  const recovery = holdAt("recovery.before-assignments");
  const settling = holdAt("settle.before-seal");
  const telemetry = observedTelemetry();
  const opening = startPivot({ ...config, storage: shield(base), telemetry, testHooks: hooksOf(admission, recovery, settling) });
  let pivot: Started | undefined;
  try {
    await withTimeout(admission.reached, "A's restarted start phase to reserve its slot");
    recovery.release();
    pivot = await opening;
    admission.release();
    await withTimeout(settling.reached, "A's ready Report to reach settle");
    assert.ok(live.has(ticketA), "A is still running while its Report settles");
    const { core } = pivot;
    await core.receive(consoleTrigger("b", "second"));
    await telemetry.waitFor(async () => live.has(ticketB) || (await core.read({ kind: "ticket", ticketId: ticketB }))?.latestReport?.state === "failed", "B to start or be refused");
    assert.equal(peak, executor.maxSessions, "at most executor.sessions Executors run at once");
  } finally {
    admission.release();
    recovery.release();
    settling.release();
    await (pivot ?? await opening).stop();
  }
});

test("V4: Recovery does not start a period that ended after its snapshot", TEST_OPTIONS, async () => {
  const base = new MemoryStorage();
  const crash = crashAt("ticket.after-start-commit");

  const ticketId = ticketIdOf(CONSOLE_SOURCE, "a", 0);
  const starts: string[] = [];
  const executor: ExecutorExtension & { maxSessions: number } = {
    kind: "executor", name: "external", description: "External session", maxSessions: 1,
    async start(assignment) { starts.push(assignment.ticketId); },
    async deliver() {},
    async stop() {},
  };
  const config = { main: mainThatAnswersInText(), messengerless: true, executor };
  const first = await startPivot({ ...config, storage: crash.wrap(base), testHooks: crash.hooks });
  await first.core.receive(consoleTrigger("a", "first"));
  await fell(first, crash);

  const sealed = deferred();
  let probe: PivotProbe;
  await withPivot({ ...config, storage: shield(base), testHooks: {
    onOpen(opened) { probe = opened; },
    async failpoint(name) {
      if (name === "settle.after-seal") sealed.resolve();
      if (name !== "recovery.before-start") return;
      assert.equal((await probe.report({ ticketId, state: "ready", text: RESULT_TEXT, evidence: "done" })).result, "accepted");
      await withTimeout(sealed.promise, "the reported period to end");
    },
  } }, async (pivot) => {
    assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.stage, "completed");
    assert.deepEqual(starts, [], "Recovery must not start an ended period");
  });
});

test("EX2: a crash right after extension.deliver's own effect lands: the Ticket converges, one distinct delivery key, Main gets one card and one report, exact posts, quiet reopen", TEST_OPTIONS, async () => {
  const { main, kit, messenger, base, first } = await startStory("deliver");
  const startThread = first.messenger.openedThreads[0]!.threadKey;
  const second = await first.messenger.emit({ inThread: startThread, text: "one more thing", addressed: true });
  void first.core.deliver({ ticketId: TICKET_ID, source: second.source, triggerId: second.triggerId }).catch(() => undefined);
  await fellArmed(first, kit.armedSignal);
  assert.equal(kit.effects.filter((effect) => effect.kind === "deliver").length, 1, "one deliver effect before the crash");

  const pivot = await reopen(main, kit, messenger, base);
  const view = await pivot.core.read({ kind: "ticket", ticketId: TICKET_ID });
  assert.equal(view?.stage, "completed");
  assert.equal(view?.outcome?.text, RESULT_TEXT);
  const keys = kit.effects.filter((effect) => effect.kind === "deliver").map((effect) => effect.key);
  assert.equal(new Set(keys).size, 1, "no new delivery key appeared; the same key was re-invoked");
  assert.equal(main.calls.filter((call) => call.text.startsWith("[trigger")).length, 2, "Main got one card per Trigger (the create and the follow-up)");
  assert.equal(main.calls.filter((call) => parseReport(call.text)?.body === RESULT_TEXT).length, 1, "Main got one report of the completed work");
  assert.equal(pivot.execFaux.state.callCount, 0, "the default built-in Executor never ran");
  await quiesce(pivot, pivot.messenger);
  assertExactPosts({ pivot, messenger: pivot.messenger }, startThread, [ACK, RESULT_TEXT]);

  const counters = () => ({ mainCalls: main.calls.length, effects: kit.effects.length });
  const reopened = await assertQuietReopen(worldFrom(pivot, () => reopen(main, kit, messenger, base)), counters, TICKET_ID);
  await reopened.pivot.stop();
});

test("EX3: a crash right after extension.stop's own effect lands: the Ticket stops once, no new Assignment number, Main gets one card and no report, exact posts, quiet reopen", TEST_OPTIONS, async () => {
  const { main, kit, messenger, base, first } = await startStory("stop");
  const startThread = first.messenger.openedThreads[0]!.threadKey;
  void first.core.stop({ ticketId: TICKET_ID }).catch(() => undefined);
  await fellArmed(first, kit.armedSignal);
  assert.equal(kit.effects.filter((effect) => effect.kind === "stop").length, 1, "one stop effect before the crash");

  const telemetry = observedTelemetry();
  const again = () => startPivot({ main, executor: kit.extension, messenger: messenger.restart(), storage: shield(base), telemetry: observedTelemetry() });
  const pivot = await startPivot({ main, executor: kit.extension, messenger: messenger.restart(), storage: shield(base), telemetry });
  await telemetry.waitFor(async () => (await pivot.core.read({ kind: "ticket", ticketId: TICKET_ID }))?.status === "stopped", "the Ticket to stop");
  const view = await pivot.core.read({ kind: "ticket", ticketId: TICKET_ID });
  assert.equal(view?.stage, "stopped");
  assert.equal(view?.outcome, undefined, "no result invented for a stopped Ticket");
  assert.equal(kit.effects.filter((effect) => effect.kind === "stop").length, 2, "the stop was re-invoked once on reopen (at-least-once)");
  assert.deepEqual([...new Set(kit.effects.filter((effect) => effect.kind === "start").map((effect) => effect.ticketId))], [TICKET_ID], "no new Assignment number appeared");
  assert.equal(main.calls.filter((call) => call.text.startsWith("[trigger")).length, 1, "Main got one card for the one Trigger");
  assert.equal(main.calls.some((call) => parseReport(call.text) !== undefined), false, "a stopped Ticket never produces a report");
  assert.equal(pivot.execFaux.state.callCount, 0, "the default built-in Executor never ran");
  assertExactPosts({ pivot, messenger: pivot.messenger }, startThread, [ACK]);

  const counters = () => ({ mainCalls: main.calls.length, effects: kit.effects.length });
  const reopened = await assertQuietReopen(worldFrom(pivot, again), counters, TICKET_ID);
  await reopened.pivot.stop();
});
