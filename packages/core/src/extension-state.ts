// C1: the durable state one extension entry keeps under one key, written by the core's one writer and read back after a
// restart. The value is the extension's own JSON: nothing here reads a field of it, so an extension changes its shape
// without the core changing (its own `version` inside the value carries its migration rules).
import type { JsonObject } from "@earendil-works/pi-durable";
import type { EntryId, ExtensionStateValue } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { ExtensionStateDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { extensionStateKeyOf } from "./ids.ts";
import type { Runtime } from "./runtime-context.ts";

// The most one key may hold. An extension's whole state is a handful of such keys, and the cap is a refusal and never a
// truncation: a silently cut value is state an extension cannot tell from its own.
/** The most bytes one key of one entry may hold; a larger commit is refused, never cut. */
export const EXTENSION_STATE_MAX_BYTES = 1024 * 1024;

// A key names one record of the entry. The cap keeps the seed documents small and catches a caller that passes a value
// where a key belongs (a JSON body), which would otherwise make a document per call.
/** The most characters a store key may have. */
export const EXTENSION_STATE_KEY_MAX = 200;

const invalid = (message: string): CoreError => new CoreError("invalid_input", message);

function checkKey(key: unknown): string {
  if (typeof key !== "string" || key.trim() === "") throw invalid("store: a key must be a non-empty string");
  if (key.length > EXTENSION_STATE_KEY_MAX) throw invalid(`store: a key holds at most ${EXTENSION_STATE_KEY_MAX} characters`);
  return key;
}

// JSON, as `undefined` means "no value here": an array is refused because a record is named by a key, and a primitive has
// nowhere to grow a field. The size is measured on the encoded value, which is what a store holds.
function checkValue(value: unknown): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid("store: the value must be a JSON object");
  let encoded: string;
  try {
    encoded = JSON.stringify(value) ?? "";
  } catch (error) {
    throw new CoreError("invalid_input", "store: the value is not JSON", { cause: error });
  }
  const bytes = Buffer.byteLength(encoded, "utf8");
  if (bytes > EXTENSION_STATE_MAX_BYTES) throw invalid(`store: the value is ${bytes} bytes; one key holds at most ${EXTENSION_STATE_MAX_BYTES} bytes`);
  return value as JsonObject;
}

// A copy, so a caller that changes what it read cannot change a stored document without committing it. A JSON round trip,
// because that is what the value is: the document hands out an in-transaction view of it, not a plain object.
const copyOf = (value: JsonObject): ExtensionStateValue => JSON.parse(JSON.stringify(value)) as ExtensionStateValue;

/** The value stored under one key of one entry, or `undefined` when nothing was ever committed there. */
export async function readExtensionState(rt: Runtime, entry: EntryId, key: string): Promise<ExtensionStateValue | undefined> {
  checkKey(key);
  const doc = await rt.harness.snapshot(ExtensionStateDoc, extensionStateKeyOf(entry, key), CTX);
  return doc?.value === undefined ? undefined : copyOf(doc.value);
}

/**
 * Replaces the value under one key, atomically: the read and the write are one commit, so two commits of a key are
 * ordered and the second sees the first. The commit that stores the extension's own record and the commit that stores
 * this value are separate, which is why the core adds nothing about atomicity across both: an extension that needs them
 * together keeps them in one value.
 */
export function commitExtensionState(
  rt: Runtime,
  entry: EntryId,
  key: string,
  update: (current: ExtensionStateValue | undefined) => ExtensionStateValue,
): Promise<ExtensionStateValue> {
  checkKey(key);
  return rt.harness.commit(async (tx) => {
    const doc = await tx.doc(ExtensionStateDoc, extensionStateKeyOf(entry, key), null);
    if (doc.entry === "") {
      doc.entry = entry;
      doc.key = key;
    }
    const current = doc.value === undefined ? undefined : copyOf(doc.value);
    const next = checkValue(update(current));
    doc.value = next;
    doc.updatedAt = rt.now();
    return copyOf(next);
  }, CTX);
}
