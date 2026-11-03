declare const threadKeyBrand: unique symbol;

// Opaque: only the Source plugin that minted a key knows what it encodes; the core compares keys for equality (ADR 0005).
export type ThreadKey = string & { readonly [threadKeyBrand]: true };

export function threadKey(value: string): ThreadKey {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError("ThreadKey must be a non-empty string");
  }
  return value as ThreadKey;
}
