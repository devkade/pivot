// A settings key: lowercase letters, digits and dashes, no colon, so it is safe unescaped in a Trigger ref
// (`${entry}:${triggerId}`), a health key and a URL path. Identity is this id, never the package name or an extension's
// own declared name: two entries of one package get two EntryIds and so two distinct identities (02).
declare const entryBrand: unique symbol;
export type EntryId = string & { readonly [entryBrand]: true };

const ENTRY_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

export function isEntryId(value: string): value is EntryId {
  return ENTRY_ID_PATTERN.test(value);
}

export function entryId(value: string): EntryId {
  if (!isEntryId(value)) throw new TypeError(`entry ids are lowercase letters, digits and dashes: "${value}"`);
  return value;
}
