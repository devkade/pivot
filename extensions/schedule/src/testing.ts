// What a test of this extension needs to drive it: a clock it can move, a store it can fill, and the two doors a fire
// goes through, recorded. Not shipped code paths: the package's `./testing` export is for tests of this extension and of
// anything that runs it.
import type { Clock, HealthEntry, Receive, SourceContext, SourceDelivery, ThreadKey, Trigger } from "@pivot/extension-api";
import { createMemoryStore, type MemoryStore } from "@pivot/extension-api/testing";

/** A clock a test moves by hand: every `every` callback whose slot falls inside an advance runs. */
export interface ManualClock extends Clock {
  advance(ms: number): void;
  pending(): number;
}

/** A clock no real timer reaches, so a test owns time. */
export function createManualClock(startMs: number): ManualClock {
  let now = startMs;
  const timers = new Set<{ next: number; ms: number; fn: () => void }>();
  return {
    now: () => now,
    every(ms, fn) {
      const timer = { next: now + ms, ms, fn };
      timers.add(timer);
      return { cancel: () => void timers.delete(timer) };
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let due: { next: number; ms: number; fn: () => void } | undefined;
        for (const timer of timers) if (timer.next <= target && (due === undefined || timer.next < due.next)) due = timer;
        if (due === undefined) break;
        now = due.next;
        due.next += due.ms;
        due.fn();
      }
      now = target;
    },
    pending: () => timers.size,
  };
}

/** The home Thread a test's notify messenger answers in. */
export const NOTIFY_THREAD = "fake:home" as ThreadKey;

/** What the core took from a Source, as a test reads it: the Triggers, and the deliveries by Ticket. */
export interface SourceRecorder {
  readonly received: Trigger[];
  readonly delivered: { readonly ticketId: string; readonly trigger: Trigger; readonly result: SourceDelivery }[];
  // What `deliver` answers next; empty: `delivered`.
  answer(delivery: SourceDelivery): void;
  readonly receive: Receive;
  readonly context: SourceContext;
  readonly store: MemoryStore;
  readonly health: () => readonly HealthEntry[];
}

/** The core's two doors and its store, in memory, for a Source test. */
export function sourceRecorder(messenger: Receive = async () => {}): SourceRecorder {
  const received: Trigger[] = [];
  const delivered: SourceRecorder["delivered"] = [];
  const answers: SourceDelivery[] = [];
  const store = createMemoryStore();
  return {
    received,
    delivered,
    answer: (delivery) => void answers.push(delivery),
    receive: async (trigger) => {
      received.push(trigger);
      await messenger(trigger);
    },
    context: {
      core: { report: async () => {} },
      cursors: {
        list: async () => [],
        seed: async () => {},
      },
      store,
      async deliver(ticketId, trigger) {
        const result = answers.shift() ?? { kind: "delivered" };
        delivered.push({ ticketId, trigger, result });
        return result;
      },
    },
    store,
    health: () => [],
  };
}

/** Every {@link Trigger} `receive` was handed, as ids, for a test that only cares which slots fired. */
export const idsOf = (triggers: readonly Trigger[]): string[] => triggers.map((trigger) => trigger.triggerId);
