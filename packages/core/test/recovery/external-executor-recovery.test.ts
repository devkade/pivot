// G6: an external Executor (no `agentProfile`: the core makes it no conversation) whose own `start`/`deliver`/`stop`
// call records its effect, then crashes right after that call returns. The crash is not a core failpoint: it is the
// Durable task engine's own checkpoint commit, right after the extension call, failing because the extension itself
// armed the storage before returning (a bare throw is not this story: the review found it reads as an extension
// error, "could not start", and the Ticket never converges). Verified feasible by the design review
// (.scratch/ci-rules/core-kit-design.md, "What held").
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger, type FakeMessenger } from "@pivot/extension-api/testing";
import type { ExecutorExtension } from "@pivot/extension-api";
import { deferred, observedTelemetry, parseReport, SOURCE, startPivot, withTimeout, type Started } from "../kit.ts";
import { mainThatRelays, RESULT_TEXT, shield, TEST_OPTIONS, TICKET_ID } from "../recovery-kit.ts";

type EffectKind = "start" | "deliver" | "stop";
interface Effect {
  readonly kind: EffectKind;
  readonly ticketId: string;
  readonly key?: string;
}

// The same proxy shape as recovery-kit.ts's `guard`/`crashAt` (every commit rejects once armed, `close` is a no-op so
// MemoryStorage survives the "closed" session), but armed by the extension's own call, not by a failpoint match.
function armedStorage(base: Storage): { readonly storage: Storage; readonly arm: () => void } {
  let armed = false;
  const storage = new Proxy(base, {
    get(target, property) {
      if (property === "close") return async () => {};
      if (property === "commit") {
        return (batches: unknown, receive: unknown, context: unknown) => {
          if (armed) throw new Error("storage lost (injected crash)");
          return (target as { commit: (...args: unknown[]) => unknown }).commit(batches, receive, context);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as Storage;
  return { storage, arm: () => (armed = true) };
}

// As recovery-kit.ts's `fell`, but the crash point is "armed" resolving, not a failpoint hit.
async function fellFromArm(first: Started, armed: Promise<void>): Promise<void> {
  await withTimeout(armed, "the extension to arm the crash", 15_000);
  await first.core
    .receive({ source: SOURCE, triggerId: "poke", threadKeys: ["fake:poke" as never], author: { id: "poke" }, text: "", addressed: false, receivedAt: 0, raw: {} })
    .catch(() => undefined);
  const end = await withTimeout(first.running.closed, "the crashed session to end", 15_000);
  assert.equal(end.kind, "failed", "the injected crash ended the session");
  await first.stop();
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
  const main = mainThatRelays();
  const kit = crashingExternalExecutor(crashOn);
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();
  const { storage, arm } = armedStorage(base);
  kit.setArm(arm);
  const telemetry = observedTelemetry();
  const first = await startPivot({ main, executor: kit.extension, messenger, storage, telemetry });
  await messenger.emit({ text: "please write hello.txt" });
  await telemetry.waitFor(async () => kit.effects.some((effect) => effect.kind === "start"), "the Ticket to start");
  return { main, kit, messenger, base, first };
}

async function reopen(main: ReturnType<typeof mainThatRelays>, kit: ReturnType<typeof crashingExternalExecutor>, messenger: FakeMessenger, base: Storage) {
  const telemetry = observedTelemetry();
  const pivot = await startPivot({ main, executor: kit.extension, messenger: messenger.restart(), storage: shield(base), telemetry });
  await telemetry.waitFor(async () => (await pivot.core.read({ kind: "ticket", ticketId: TICKET_ID }))?.stage !== "open", "the Ticket to converge");
  return pivot;
}

test("EX1: a crash right after extension.start's own effect lands: the Ticket converges, no new Assignment number, Main gets one card and one report", TEST_OPTIONS, async () => {
  const { main, kit, messenger, base, first } = await startStory("start");
  await fellFromArm(first, kit.armedSignal);
  assert.equal(kit.effects.filter((effect) => effect.kind === "start").length, 1, "one start effect before the crash");

  const pivot = await reopen(main, kit, messenger, base);
  const view = await pivot.core.read({ kind: "ticket", ticketId: TICKET_ID });
  assert.equal(view?.stage, "completed");
  assert.equal(view?.outcome?.text, RESULT_TEXT);
  assert.deepEqual([...new Set(kit.effects.filter((effect) => effect.kind === "start").map((effect) => effect.ticketId))], [TICKET_ID], "no new Assignment number appeared; the same Ticket was re-invoked");
  assert.equal(main.calls.filter((call) => call.text.startsWith("[trigger")).length, 1, "Main got one card for the one Trigger");
  assert.equal(main.calls.filter((call) => parseReport(call.text)?.body === RESULT_TEXT).length, 1, "Main got one report of the completed work");
  assert.equal(pivot.execFaux.state.callCount, 0, "the default built-in Executor never ran (no agent-profile conversation was ever used)");
  await pivot.stop();
});

test("EX2: a crash right after extension.deliver's own effect lands: the Ticket converges, one distinct delivery key, Main gets one card and one report", TEST_OPTIONS, async () => {
  const { main, kit, messenger, base, first } = await startStory("deliver");
  const startThread = first.messenger.openedThreads[0]!.threadKey;
  const second = await first.messenger.emit({ inThread: startThread, text: "one more thing", addressed: true });
  void first.core.deliver({ ticketId: TICKET_ID, source: second.source, triggerId: second.triggerId }).catch(() => undefined);
  await fellFromArm(first, kit.armedSignal);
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
  await pivot.stop();
});

test("EX3: a crash right after extension.stop's own effect lands: the Ticket stops once, no new Assignment number, Main gets one card and no report", TEST_OPTIONS, async () => {
  const { main, kit, messenger, base, first } = await startStory("stop");
  void first.core.stop({ ticketId: TICKET_ID }).catch(() => undefined);
  await fellFromArm(first, kit.armedSignal);
  assert.equal(kit.effects.filter((effect) => effect.kind === "stop").length, 1, "one stop effect before the crash");

  const telemetry = observedTelemetry();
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
  await pivot.stop();
});
