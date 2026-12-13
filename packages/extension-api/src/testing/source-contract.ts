// What a Source extension owes the core, as cases a package runs in its own `test/contract.test.ts`. A Source that only
// receives (a schedule, a poller) proves the same things a messenger does where the two meet — a start that resolves as
// listening, one Trigger per due, a stable id for one due — without the platform half a messenger's suite drives. A
// messenger runs `runTriggerContract` instead: it has posts to fake, and this suite would say nothing about them.
import assert from "node:assert/strict";
import type { Activity } from "../context.ts";
import type { Clock } from "../clock.ts";
import type { EntryId } from "../entry.ts";
import type { TriggerAPI } from "../trigger-api.ts";
import type { Trigger } from "../trigger.ts";
import { registerContract, type ContractCase } from "./contract.ts";
import { createFakeSourceContext, type FakeSourceContext } from "./fake-source-context.ts";

/** One started Source, the clock it was built with, and what the core took from it. */
export interface SourceHarness {
  // The entry id this Source's Triggers carry as their source.
  readonly entry: EntryId;
  readonly extension: TriggerAPI;
  // The clock the extension was built with: the contract moves it, so a due arrives without waiting.
  readonly clock: Clock;
  // Make the extension's next due arrive (advance the clock) and let its loop look at it.
  advanceToNextDue(): Promise<void>;
  // Look at the world again without moving the clock: the due it already reported is the same due.
  lookAgain(): Promise<void>;
  // Stop what `open` started, as the core does on a reload or a close.
  stop(): Promise<void>;
  // The Triggers the core accepted, oldest first.
  readonly received: readonly Trigger[];
  dispose?(): Promise<void>;
}

// An observer uses a Source's lifetime and store, but must never turn an observed event back into an input.
function observerCases(observer: () => TriggerAPI): ContractCase[] {
  return [{
    name: "an observer subscribes once per start, releases its listener and emits no Triggers",
    async run() {
      const listeners = new Set<(event: Activity) => void>();
      const context = createFakeSourceContext();
      const received: Trigger[] = [];
      for (let generation = 0; generation < 2; generation++) {
        const extension = observer();
        const handle = await extension.start(async (trigger) => { received.push(trigger); }, {
          ...context,
          observe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        });
        try {
          assert.equal(listeners.size, 1);
          for (const listener of listeners) listener({ version: 1, kind: "question", ticketId: "T1", id: "report:T1:1", seq: 1 });
          for (const entry of extension.health?.() ?? []) {
            assert.ok(entry.key);
            assert.ok(["ok", "degraded", "down"].includes(entry.status));
          }
        } finally {
          await handle?.stop();
        }
        assert.equal(listeners.size, 0);
        assert.deepEqual(received, []);
        assert.deepEqual(context.handed, []);
      }
    },
  }];
}

/** A Source either produces Triggers on a due or observes activity without creating new input. */
export function runSourceContract(open: (() => Promise<SourceHarness>) | { observer: () => TriggerAPI }, label = "source"): void {
  if (typeof open !== "function") return registerContract(label, observerCases(open.observer));
  const cases: ContractCase[] = [];
  const add = (name: string, run: (harness: SourceHarness, context: FakeSourceContext) => Promise<void>): void => {
    cases.push({
      name,
      async run() {
        const harness = await open();
        try {
          await run(harness, createFakeSourceContext());
        } finally {
          await harness.dispose?.();
        }
      },
    });
  };

  add("start resolves as listening, and no Trigger comes before a due", async (harness) => {
    if (typeof harness.extension.start !== "function") throw new Error("the Source has no start");
    if (harness.received.length > 0) throw new Error(`the Source handed ${harness.received.length} Trigger(s) before any due`);
  });

  add("a due makes exactly one Trigger, shaped as the core takes it", async (harness) => {
    await harness.advanceToNextDue();
    if (harness.received.length !== 1) throw new Error(`one due handed ${harness.received.length} Triggers`);
    const trigger = harness.received[0] as Trigger;
    if (trigger.source.entry !== harness.entry) throw new Error(`the Trigger's source is "${trigger.source.entry}", not "${harness.entry}"`);
    if (trigger.triggerId === "") throw new Error("the Trigger has no triggerId");
    if (trigger.threadKeys.length === 0 || trigger.threadKeys[0] === "") throw new Error("the Trigger names no Thread");
    if (trigger.author.id === "") throw new Error("the Trigger has no author");
    if (trigger.text.trim() === "") throw new Error("the Trigger carries no text");
    if (trigger.addressed !== true) throw new Error("a Source's own Trigger is addressed to Pivot");
    if (!Number.isFinite(trigger.receivedAt)) throw new Error("the Trigger has no receivedAt");
  });

  add("the same due reported again carries the same triggerId", async (harness) => {
    await harness.advanceToNextDue();
    const first = harness.received[0] as Trigger;
    await harness.lookAgain();
    const again = harness.received.at(-1);
    if (again === undefined) throw new Error("the second look handed nothing");
    if (again.triggerId !== first.triggerId) throw new Error(`the same due was reported as "${first.triggerId}" then "${again.triggerId}"`);
  });

  add("stop ends the loop: no Trigger comes after it", async (harness) => {
    await harness.stop();
    const before = harness.received.length;
    await harness.advanceToNextDue();
    if (harness.received.length !== before) throw new Error("a due after stop handed a Trigger");
  });

  add("health is keyed, so the core shows it per entry", async (harness) => {
    const entries = harness.extension.health?.() ?? [];
    for (const entry of entries) {
      if (typeof entry.key !== "string" || entry.key === "") throw new Error("a health entry has no key");
      if (entry.status !== "ok" && entry.status !== "degraded" && entry.status !== "down") throw new Error("a health entry carries no status");
    }
  });

  registerContract(label, cases);
}
