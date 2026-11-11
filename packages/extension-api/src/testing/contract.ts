import { describe, it } from "node:test";
import type { SourceCursors, ThreadCursor } from "../context.ts";
import type { ThreadKey } from "../thread.ts";
import type { SourceInstance, Trigger } from "../trigger.ts";

export interface ContractCase {
  readonly name: string;
  // Resolves when the case holds, rejects (an assertion error) when it does not, or returns `{ skip }` when the adapter
  // does not offer what the case checks (an optional method).
  run(): Promise<void | { readonly skip: string }>;
}

export function registerContract(name: string, cases: readonly ContractCase[]): void {
  describe(name, () => {
    for (const contractCase of cases) {
      it(contractCase.name, async (t) => {
        const outcome = await contractCase.run();
        if (outcome) t.skip(outcome.skip);
      });
    }
  });
}

// The core's side of `SourceContext.cursors` in memory. `record` does what the core's `receive` commit does for a Trigger it
// took: every Thread of the Trigger moves to its triggerId. A test calls it only after `receive` succeeded.
export interface MemoryCursors extends SourceCursors {
  record(trigger: Trigger): void;
  get(source: SourceInstance, threadKey: ThreadKey): string | undefined;
}

export function createMemoryCursors(): MemoryCursors {
  // Insertion order is activity order: a moved cursor is re-inserted, so the newest activity is last.
  const bySource = new Map<string, Map<ThreadKey, string>>();
  const threadsOf = (source: SourceInstance): Map<ThreadKey, string> => {
    const key = JSON.stringify([source.extension, source.instance]);
    let threads = bySource.get(key);
    if (!threads) bySource.set(key, (threads = new Map()));
    return threads;
  };
  return {
    async list(source) {
      const cursors: ThreadCursor[] = [...threadsOf(source)].map(([threadKey, after]) => ({ threadKey, after }));
      return cursors.reverse();
    },
    async seed(source, threadKey, after) {
      const threads = threadsOf(source);
      if (!threads.has(threadKey)) threads.set(threadKey, after);
    },
    record(trigger) {
      const threads = threadsOf(trigger.source);
      for (const key of trigger.threadKeys) {
        threads.delete(key);
        threads.set(key, trigger.triggerId);
      }
    },
    get(source, threadKey) {
      return threadsOf(source).get(threadKey);
    },
  };
}

export interface Deferred<T = void> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

export function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
