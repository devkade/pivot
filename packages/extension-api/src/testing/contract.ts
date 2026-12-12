import { describe, it } from "node:test";
import type { ExtensionStateValue, ExtensionStore, SourceCursors, ThreadCursor } from "../context.ts";
import { copyValue, checkStoreFormat, checkStoreKey, commitToStore, STORE_FORMAT } from "../store.ts";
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
    const key = source.entry;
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

/**
 * The core's side of `SourceContext.store` in memory: one entry's values, kept by the same model the core uses, so a
 * write the core refuses is refused here too. `keys` is for a test that checks what an extension kept, not a scan an
 * extension could ask the core for.
 */
export interface MemoryStore extends ExtensionStore {
  readonly keys: readonly string[];
  // The document's format as this store holds it, so a test can stand in for a newer Pivot's state.
  format: number;
}

/** An in-memory `ExtensionStore`, with the keys it holds for a test to inspect. */
export function createMemoryStore(): MemoryStore {
  let values: Record<string, ExtensionStateValue> = {};
  let format = STORE_FORMAT;
  return {
    get keys() {
      return Object.keys(values);
    },
    get format() {
      return format;
    },
    set format(next: number) {
      format = next;
    },
    async read(key) {
      checkStoreKey(key);
      checkStoreFormat(format);
      const value = values[key];
      return value === undefined ? undefined : copyValue(value);
    },
    async commit(key, update) {
      checkStoreFormat(format);
      const { values: next, committed } = commitToStore(values, key, update);
      values = next;
      format = STORE_FORMAT;
      return copyValue(committed);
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
