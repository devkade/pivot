import type { Tx } from "@earendil-works/pi-durable";
import type { SourceInstance } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { SourceDoc, type SourceState, type TriggerState } from "./docs.ts";
import { sourceKeyOf } from "./ids.ts";
import type { Runtime } from "./runtime-context.ts";

const CATCH_UP_RETENTION_MS = 14 * 24 * 3600_000;
const CATCH_UP_MAX_THREADS = 50;

type Draft = { entry: string; threads: SourceState["threads"] };

function prune(doc: Draft, now: number): void {
  for (const [key, cursor] of Object.entries(doc.threads)) {
    if (cursor.at < now - CATCH_UP_RETENTION_MS) delete doc.threads[key];
  }
}

async function open(tx: Tx, source: SourceInstance): Promise<Draft> {
  const doc = (await tx.doc(SourceDoc, sourceKeyOf(source), null)) as unknown as Draft;
  if (doc.entry === "") {
    doc.entry = source.entry;
  }
  doc.threads ??= {};
  return doc;
}

// Keep even a first reply discoverable: an empty cursor starts at the beginning of the Thread.
export async function upsertCursor(tx: Tx, source: SourceInstance, threadKey: string, after: string, now: number, deferAnswer = false): Promise<void> {
  const doc = await open(tx, source);
  prune(doc, now);
  doc.threads[threadKey] = deferAnswer ? { after: doc.threads[threadKey]?.after ?? "", at: now, pendingAnswer: after } : { after, at: now };
}

/** Advance with the delivery ledger (or a superseded retry), never past a different message. */
export async function finishAnswerCursor(tx: Tx, trigger: TriggerState, now: number): Promise<void> {
  const doc = await open(tx, trigger.source);
  for (const key of trigger.threadKeys) {
    if (doc.threads[key]?.pendingAnswer === trigger.triggerId) doc.threads[key] = { after: trigger.triggerId, at: now };
  }
}

// Writes only when the Thread has no cursor; never moves one.
export async function seedCursor(rt: Runtime, source: SourceInstance, threadKey: string, after: string): Promise<void> {
  await rt.harness.commit(async (tx) => {
    const doc = await open(tx, source);
    const now = rt.now();
    prune(doc, now);
    if (doc.threads[threadKey] === undefined) doc.threads[threadKey] = { after, at: now };
  }, CTX);
}

// Explicitly watched baselines share the retention cutoff with the most recent Threads.
export async function listCursors(rt: Runtime, source: SourceInstance, watched: readonly string[] = []): Promise<readonly { threadKey: string; after: string }[]> {
  const doc: Readonly<SourceState> | undefined = await rt.harness.snapshot(SourceDoc, sourceKeyOf(source), CTX);
  if (!doc) return [];
  const oldest = rt.now() - CATCH_UP_RETENTION_MS;
  const include = new Set(watched);
  return Object.entries(doc.threads ?? {})
    .filter(([, cursor]) => cursor.at >= oldest)
    .sort(([, a], [, b]) => b.at - a.at)
    .filter(([key], index) => index < CATCH_UP_MAX_THREADS || include.has(key))
    .map(([threadKey, cursor]) => ({ threadKey, after: cursor.after }));
}
