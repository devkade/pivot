// The rules of an extension's durable state (C1), written once as a pure model so the core's store and the test double
// refuse the same writes. A test that passes against the double therefore says something about the core: the two differ
// in where the bytes go, never in what a key is, what a value may be, or when the store is full.
import type { ExtensionStateValue } from "./context.ts";

/**
 * The format of a store document, written with every commit. A document holding a larger number was written by a newer
 * Pivot: this one refuses to read or replace it and leaves it alone, so an older release never guesses at newer state.
 */
export const STORE_FORMAT = 1;

/** The most bytes one entry's store may hold, counted over all of its keys' values together. */
export const STORE_MAX_BYTES = 1024 * 1024;

/** The most characters one store key may have. */
export const STORE_KEY_MAX = 200;

/** Why the store refused a read or a commit. */
export type StoreRefusalReason =
  // Not a non-empty string, or longer than `STORE_KEY_MAX`.
  | "bad-key"
  // Not a JSON object: an array, a class instance, `undefined`, a function, a non-finite number, a cycle.
  | "not-json"
  // The entry's keys together would exceed `STORE_MAX_BYTES`.
  | "too-large"
  // The stored document was written by a newer Pivot (`STORE_FORMAT`).
  | "newer-format";

/** A store refusal, thrown by the model below and by both implementations of the store. */
export class StoreRefusal extends Error {
  readonly reason: StoreRefusalReason;

  constructor(reason: StoreRefusalReason, message: string) {
    super(message);
    this.name = "StoreRefusal";
    this.reason = reason;
  }
}

/** The key as the store takes it, or a refusal for anything a key cannot be. */
export function checkStoreKey(key: unknown): string {
  if (typeof key !== "string" || key.trim() === "") throw new StoreRefusal("bad-key", "store: a key must be a non-empty string");
  if (key.length > STORE_KEY_MAX) throw new StoreRefusal("bad-key", `store: a key holds at most ${STORE_KEY_MAX} characters`);
  return key;
}

// A value the JSON encoder keeps whole. Anything it would drop or coerce is refused instead, so nothing an extension
// commits reads back as something else: `undefined` and a function are not JSON, Object.keys has no undefined slot in
// the encoding, and NaN and Infinity come back as null.
function checkJsonValue(value: unknown, where: string, seen: Set<object>): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new StoreRefusal("not-json", `store: ${where} is ${String(value)}, which JSON cannot carry`);
    return;
  }
  if (typeof value !== "object") throw new StoreRefusal("not-json", `store: ${where} is a ${typeof value}, which JSON cannot carry`);
  if (seen.has(value)) throw new StoreRefusal("not-json", `store: ${where} refers back to itself`);
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
    throw new StoreRefusal("not-json", `store: ${where} is not a plain object or array, which JSON cannot carry`);
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) checkJsonValue(item, `${where}[${index}]`, seen);
  } else {
    for (const [name, item] of Object.entries(value)) {
      if (item === undefined) throw new StoreRefusal("not-json", `store: ${where}.${name} is undefined, which JSON cannot carry`);
      checkJsonValue(item, `${where}.${name}`, seen);
    }
  }
  seen.delete(value);
}

/** The value as the store takes it, or a refusal for anything JSON cannot carry unchanged. */
export function checkStoreValue(value: unknown): ExtensionStateValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new StoreRefusal("not-json", "store: the value must be a JSON object");
  checkJsonValue(value, "the value", new Set());
  return value as ExtensionStateValue;
}

/** The bytes an entry's values take together, as the store counts its limit. */
export function storeBytes(values: Readonly<Record<string, ExtensionStateValue>>): number {
  return new TextEncoder().encode(JSON.stringify(values)).length;
}

/** Whether a stored document's format is one this Pivot can read, or a refusal when a newer Pivot wrote it. */
export function checkStoreFormat(format: unknown): number {
  const found = typeof format === "number" ? format : 0;
  if (found > STORE_FORMAT) {
    throw new StoreRefusal("newer-format", `store: the stored state is format ${found} and this Pivot reads format ${STORE_FORMAT}; upgrade Pivot`);
  }
  return STORE_FORMAT;
}

/**
 * The entry's values after one commit, and the value that commit stored: `update` is given the current value (a copy, so a
 * change it does not commit is not stored). The whole entry is copied and measured, so one key cannot grow past the limit
 * while its neighbours stay inside it.
 */
export function commitToStore(
  values: Readonly<Record<string, ExtensionStateValue>>,
  key: unknown,
  update: (current: ExtensionStateValue | undefined) => ExtensionStateValue,
): { readonly values: Record<string, ExtensionStateValue>; readonly committed: ExtensionStateValue } {
  const checked = checkStoreKey(key);
  const current = values[checked];
  const next = checkStoreValue(update(current === undefined ? undefined : copyValue(current)));
  const committed = { ...values, [checked]: next };
  const bytes = storeBytes(committed);
  if (bytes > STORE_MAX_BYTES) {
    throw new StoreRefusal("too-large", `store: this entry keeps ${bytes} bytes with that key; the limit is ${STORE_MAX_BYTES}`);
  }
  return { values: committed, committed: next };
}

/** A copy of a stored value: what an `update` may change without the change landing before its commit. */
export function copyValue(value: ExtensionStateValue): ExtensionStateValue {
  return JSON.parse(JSON.stringify(value)) as ExtensionStateValue;
}
