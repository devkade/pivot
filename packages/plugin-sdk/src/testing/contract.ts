import { describe, it } from "node:test";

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
