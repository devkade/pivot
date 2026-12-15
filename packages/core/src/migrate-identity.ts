// Issue 03: a stored row from before 02 holds `{plugin, instance}` (the live home, pre-049067c) or `{extension,
// instance}`/the bare `extension`/`instance` fields (a dev home that opened once on 049067c before 03 shipped)
// (TriggerDoc, ThreadDoc, SourceDoc, a `pivot.ticket` task's input) instead of `{entry}`. Runs once per open, directly
// against the raw Storage the Harness has not wrapped yet (ids.ts's family keys are hashes of the identity, so a
// changed identity is a changed address; nothing short of Storage's own document/task writes can move one). Content
// detection, not a marker: a row still shaped `{plugin}`/`{extension}` is migrated, a row already shaped `{entry}`
// is left alone, so a clean second open finds nothing and writes nothing (`Make Operations Idempotent`).
import type { DocumentCreate, DocumentId, DocumentRecord, JsonObject, Storage, StorageWrite } from "@earendil-works/pi-durable";
import { entryId, type SourceInstance } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { SourceDoc, ThreadDoc, TriggerDoc } from "./docs.ts";
import { sourceKeyOf, threadDocKeyOf, triggerKeyOf } from "./ids.ts";

export class IdentityMigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IdentityMigrationError";
  }
}

// A stored package name resolved to the entry id it is now, or, when two or more currently configured messengers
// declare that name and none of them is named that in the settings file either, the candidates: a real two-entries-
// of-one-package deployment (02) always shares its package's fixed `name`, so this is only consulted when a stored
// row actually names it; a fresh deployment with no such row never reads it (compose.ts).
export type IdentityResolution = string | { readonly ambiguous: readonly string[] };

// The operator socket's synthetic source was never a settings entry, so it is never in the host's resolved map; its
// rename is unconditional (01, answer 3; 02's RESERVED_ENTRY_IDS and host/operator/protocol.ts carry the new spelling).
const LEGACY_OPERATOR_NAME = "operator";
const LEGACY_HOME_THREAD = "operator:home";
const USER_HOME_THREAD = "user:home";

// The settings entry a stored package name now resolves to (02-09's "Data-safety note", decided in the host's
// identity map): the operator's own name first, else the host's map, built from the settings file (compose.ts). A
// name the map does not know, or only knows as ambiguous, resolves to nothing here; `resolveOrThrow` is where the
// migration itself refuses instead of guessing.
export function resolveLegacyExtension(name: string, identity: Readonly<Record<string, IdentityResolution>>): string | undefined {
  if (name === LEGACY_OPERATOR_NAME) return "user";
  const resolved = identity[name];
  return typeof resolved === "string" ? resolved : undefined;
}

function resolveOrThrow(name: string, identity: Readonly<Record<string, IdentityResolution>>): string {
  if (name === LEGACY_OPERATOR_NAME) return "user";
  const resolved = identity[name];
  if (typeof resolved === "string") return resolved;
  if (resolved !== undefined) {
    throw new IdentityMigrationError(
      `a stored row names the extension "${name}", which ${resolved.ambiguous.length} entries (${resolved.ambiguous.join(", ")}) declare with no entry named "${name}" either; give one of them the entry id "${name}" to say which, then open again`,
    );
  }
  throw new IdentityMigrationError(
    `a stored row names the extension "${name}", which matches no configured entry; add an entry whose id or extension name is "${name}", or remove the stored data naming it`,
  );
}

function renameThreadKey(key: string): string {
  return key === LEGACY_HOME_THREAD ? USER_HOME_THREAD : key;
}

async function pagedDocuments(storage: Storage, kind: string): Promise<DocumentRecord[]> {
  const found: DocumentRecord[] = [];
  let cursor: Awaited<ReturnType<Storage["scanDocuments"]>>["next"];
  do {
    const page = await storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind }, 200, cursor, CTX);
    found.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined);
  return found;
}

type TicketTaskRecord = Awaited<ReturnType<Storage["scanTasks"]>>["items"][number];

async function pagedTickets(storage: Storage): Promise<TicketTaskRecord[]> {
  const found: TicketTaskRecord[] = [];
  let cursor: Awaited<ReturnType<Storage["scanTasks"]>>["next"];
  do {
    const page = await storage.scanTasks({ kind: "pivot.ticket" }, 200, cursor, CTX);
    found.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined);
  return found;
}

const sourceOf = (entry: string): SourceInstance => ({ entry: entryId(entry) });

// The one legacy reader: before the plugin->extension rename (049067c) a stored row named its messenger `plugin`,
// after it `extension`, and both carried a now-dropped `instance`. The live home still holds the `plugin` shape
// (049067c renamed the code's field names but never migrated stored rows); a dev home that opened once on the
// renamed code before 03 shipped could hold `extension` instead. Both resolve to the same entry id, so one reader
// checks both instead of two copies of the same resolve-and-rewrite logic.
function legacyNameOf(container: { readonly plugin?: unknown; readonly extension?: unknown } | null | undefined): string | undefined {
  if (!container) return undefined;
  if (typeof container.plugin === "string") return container.plugin;
  if (typeof container.extension === "string") return container.extension;
  return undefined;
}

async function migrateTriggers(storage: Storage, identity: Readonly<Record<string, IdentityResolution>>, writes: StorageWrite[]): Promise<void> {
  for (const record of await pagedDocuments(storage, TriggerDoc.definition.kind)) {
    const stored = await storage.document(record.id, "current", CTX);
    if (!stored) continue;
    const value = stored.value as { source?: { extension?: unknown; plugin?: unknown }; triggerId?: unknown; threadKeys?: unknown; references?: unknown };
    const legacyExtension = legacyNameOf(value.source);
    if (legacyExtension === undefined) continue;
    const entry = resolveOrThrow(legacyExtension, identity);
    const triggerId = typeof value.triggerId === "string" ? value.triggerId : "";
    const threadKeys = Array.isArray(value.threadKeys) ? value.threadKeys.map((key) => renameThreadKey(String(key))) : [];
    const references = Array.isArray(value.references) ? value.references.map((key) => renameThreadKey(String(key))) : [];
    const newValue = { ...stored.value, source: { entry }, threadKeys, references };
    const id = await storage.mintId<DocumentId>();
    const create: DocumentCreate = { id, kind: TriggerDoc.definition.kind, key: triggerKeyOf(sourceOf(entry), triggerId), scope: { kind: "session" } };
    writes.push({ type: "document.create", record: create, content: { kind: "base", version: TriggerDoc.definition.version, value: newValue } });
    writes.push({ type: "document.retire", id: record.id });
  }
}

async function migrateThreads(storage: Storage, identity: Readonly<Record<string, IdentityResolution>>, writes: StorageWrite[]): Promise<void> {
  for (const record of await pagedDocuments(storage, ThreadDoc.definition.kind)) {
    const stored = await storage.document(record.id, "current", CTX);
    if (!stored) continue;
    const value = stored.value as { extension?: unknown; plugin?: unknown; instance?: unknown; threadKey?: unknown };
    const legacyExtension = legacyNameOf(value);
    if (legacyExtension === undefined) continue;
    const entry = resolveOrThrow(legacyExtension, identity);
    const threadKey = renameThreadKey(typeof value.threadKey === "string" ? value.threadKey : "");
    const { extension: _extension, plugin: _plugin, instance: _instance, ...rest } = value as { extension: unknown; plugin: unknown; instance: unknown; [key: string]: unknown };
    const newValue = { ...rest, entry, threadKey };
    const newKey = threadDocKeyOf(threadKey);
    if (newKey === record.key) {
      writes.push({ type: "document.change", id: record.id, content: { kind: "base", version: ThreadDoc.definition.version, value: newValue } });
      continue;
    }
    const id = await storage.mintId<DocumentId>();
    const create: DocumentCreate = { id, kind: ThreadDoc.definition.kind, key: newKey, scope: { kind: "session" } };
    writes.push({ type: "document.create", record: create, content: { kind: "base", version: ThreadDoc.definition.version, value: newValue } });
    writes.push({ type: "document.retire", id: record.id });
  }
}

async function migrateSources(storage: Storage, identity: Readonly<Record<string, IdentityResolution>>, writes: StorageWrite[]): Promise<void> {
  for (const record of await pagedDocuments(storage, SourceDoc.definition.kind)) {
    const stored = await storage.document(record.id, "current", CTX);
    if (!stored) continue;
    const value = stored.value as { extension?: unknown; plugin?: unknown; threads?: unknown };
    const legacyExtension = legacyNameOf(value);
    if (legacyExtension === undefined) continue;
    const entry = resolveOrThrow(legacyExtension, identity);
    const threads = typeof value.threads === "object" && value.threads !== null ? (value.threads as Record<string, unknown>) : {};
    const renamedThreads = Object.fromEntries(Object.entries(threads).map(([key, cursor]) => [renameThreadKey(key), cursor]));
    const newValue = { entry, threads: renamedThreads } as unknown as JsonObject;
    const id = await storage.mintId<DocumentId>();
    const create: DocumentCreate = { id, kind: SourceDoc.definition.kind, key: sourceKeyOf(sourceOf(entry)), scope: { kind: "session" } };
    writes.push({ type: "document.create", record: create, content: { kind: "base", version: SourceDoc.definition.version, value: newValue } });
    writes.push({ type: "document.retire", id: record.id });
  }
}

async function migrateTickets(storage: Storage, identity: Readonly<Record<string, IdentityResolution>>, writes: StorageWrite[]): Promise<void> {
  for (const record of await pagedTickets(storage)) {
    const input = record.input as Record<string, unknown>;
    const source = input.source as { extension?: unknown; plugin?: unknown } | undefined;
    const resume = input.resume as unknown as { source?: { extension?: unknown; plugin?: unknown }; threadKey?: unknown } | null | undefined;
    const legacySource = legacyNameOf(source);
    const legacyResume = legacyNameOf(resume?.source);
    if (legacySource === undefined && legacyResume === undefined) continue;
    const newInput: Record<string, unknown> = { ...input };
    if (legacySource !== undefined) {
      newInput.source = { entry: resolveOrThrow(legacySource, identity) };
      if (typeof input.startThread === "string") newInput.startThread = renameThreadKey(input.startThread);
    }
    if (legacyResume !== undefined && resume) {
      newInput.resume = {
        ...resume,
        source: { entry: resolveOrThrow(legacyResume, identity) },
        threadKey: typeof resume.threadKey === "string" ? renameThreadKey(resume.threadKey) : resume.threadKey,
      };
    }
    writes.push({ type: "task", value: { ...record, input: newInput as unknown as TicketTaskRecord["input"] } });
  }
}

// Run once at the start of every open, before `Harness.open` wraps this storage: the only point the core holds the raw
// Storage, which a document family's typed access (`Tx.doc`) cannot enumerate by itself (there is no "every member of
// this family" read once the Harness takes over). `identity` is the host's resolved map (compose.ts), read and
// validated at that boundary; a name it does not know fails this open with `IdentityMigrationError` rather than
// silently dropping the row's identity.
export async function migrateIdentity(storage: Storage, identity: Readonly<Record<string, IdentityResolution>>): Promise<void> {
  const writes: StorageWrite[] = [];
  await migrateTriggers(storage, identity, writes);
  await migrateThreads(storage, identity, writes);
  await migrateSources(storage, identity, writes);
  await migrateTickets(storage, identity, writes);
  if (writes.length === 0) return;
  const result = await storage.commit([writes], () => {}, CTX);
  if (result.kind === "refused") throw new IdentityMigrationError(`the identity migration was refused: ${String(result.refused)}`);
}
