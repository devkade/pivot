// The core's side of a `SourceContext` for a test, built once here so a new seam on that contract does not have to be
// written into every test that stands a Source up. A test that drives a fake extension gets the recorders below; the
// contract suites (`trigger-contract.ts`, and the Source suite) take the same object.
import type { SourceContext, SourceCursors, SourceDelivery } from "../context.ts";
import type { Report } from "../report.ts";
import type { Trigger } from "../trigger.ts";
import { createMemoryCursors, createMemoryStore, type MemoryStore } from "./contract.ts";

/** One Trigger a Source handed to a Ticket through `deliver`, with what the core answered. */
export type HandedTrigger = { readonly ticketId: string; readonly trigger: Trigger; readonly result: SourceDelivery };

/** A `SourceContext` a test can hand an extension, with what it kept and what it handed to Tickets recorded. */
export interface FakeSourceContext extends SourceContext {
  // What this Source keeps: the memory store, whose `keys` a test may read.
  readonly stored: MemoryStore;
  // The Triggers it handed to Tickets, in call order.
  readonly handed: HandedTrigger[];
  // The answers `deliver` gives, one per call; empty: every hand-over is `delivered`.
  answer(delivery: SourceDelivery): void;
}

/** What a `createFakeSourceContext` starts from: its cursors and what `report` does. */
export interface FakeSourceContextOptions {
  readonly cursors?: SourceCursors;
  // What `report` does. Absent: the Report is accepted and dropped, as a Source with no Main turn would be.
  readonly report?: (report: Report) => Promise<void>;
}

/** A `SourceContext` a test can hand an extension, with its store and its hand-overs recorded. */
export function createFakeSourceContext(options: FakeSourceContextOptions = {}): FakeSourceContext {
  const stored = createMemoryStore();
  const handed: HandedTrigger[] = [];
  const answers: SourceDelivery[] = [];
  return {
    core: { report: options.report ?? (async () => {}) },
    cursors: options.cursors ?? createMemoryCursors(),
    store: stored,
    stored,
    handed,
    answer(delivery) {
      answers.push(delivery);
    },
    async deliver(ticketId, trigger) {
      const result = answers.shift() ?? { kind: "delivered" };
      handed.push({ ticketId, trigger, result });
      return result;
    },
  };
}
