// C1: the durable state one extension entry keeps, written by the core's one writer and read back after a restart. The
// rules a write must meet, and the refusal an extension sees, live in the contract (`@pivot/extension-api` `store.ts`) so
// the test double refuses the same writes; this file is where those bytes go: one document per entry, holding all of its
// keys, because the limit is the entry's.
import type { JsonObject } from "@earendil-works/pi-durable";
import { copyValue, commitToStore, checkStoreFormat, STORE_FORMAT, type ExtensionStateValue } from "@pivot/extension-api";
import type { EntryId } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { ExtensionStateDoc } from "./docs.ts";
import { extensionStateKeyOf } from "./ids.ts";
import type { Runtime } from "./runtime-context.ts";

// The stored format is checked on both paths, so a document a newer Pivot wrote is neither read as this one's nor
// overwritten by it: the refusal keeps the newer state for the Pivot that understands it.
const formatOf = (doc: { readonly format: number }): number => checkStoreFormat(doc.format);

/** The value stored under one key of one entry, or `undefined` when nothing was ever committed there. */
export async function readExtensionState(rt: Runtime, entry: EntryId, key: string): Promise<ExtensionStateValue | undefined> {
  const doc = await rt.harness.snapshot(ExtensionStateDoc, extensionStateKeyOf(entry), CTX);
  if (doc === undefined || doc.entry === "") return undefined;
  formatOf(doc);
  const value = doc.values?.[key];
  return value === undefined ? undefined : copyValue(value as ExtensionStateValue);
}

/**
 * Replaces the value under one key, atomically: the entry's document is read and written in one commit, so two commits are
 * ordered and the second sees the first. The commit that stores an extension's own record and the commit that stores this
 * value are separate, which is why the core says nothing about atomicity across both: an extension that needs them
 * together keeps them in one value.
 */
export function commitExtensionState(
  rt: Runtime,
  entry: EntryId,
  key: string,
  update: (current: ExtensionStateValue | undefined) => ExtensionStateValue,
): Promise<ExtensionStateValue> {
  return rt.harness.commit(async (tx) => {
    const doc = await tx.doc(ExtensionStateDoc, extensionStateKeyOf(entry), null);
    if (doc.entry === "") {
      doc.entry = entry;
      doc.format = STORE_FORMAT;
    }
    formatOf(doc);
    const { values, committed } = commitToStore((doc.values ?? {}) as Record<string, ExtensionStateValue>, key, update);
    doc.values = values as Record<string, JsonObject>;
    doc.format = STORE_FORMAT;
    return copyValue(committed);
  }, CTX);
}
