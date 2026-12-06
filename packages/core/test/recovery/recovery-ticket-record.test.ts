import assert from "node:assert/strict";
import { test } from "node:test";
import type { Storage, StorageWrite } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { ctx, scripted, say, SOURCE, startPivot } from "../kit.ts";
import { migrateTicketRecords } from "../../src/migrate-ticket-record.ts";
import { profileExecutor, shield, TEST_OPTIONS } from "../recovery-kit.ts";
import { migrateLatchWaits } from "../../src/migrate-latch.ts";
import { ticketIdOf } from "../../src/ids.ts";

// An upgrade from a build where a Ticket had no record of its own to one where every read goes through that record — so a
// Ticket written by the old build must be found, read and followed up on after the upgrade. Without the migration such a
// Ticket reads as unknown: the record is the only index, and the old build never wrote one.

type RecordShape = { readonly key?: string; readonly value: { readonly ticketId: string; readonly latestTaskId: number; readonly generations: number; readonly lane: number | null; readonly reportSeq: number } };

async function ticketRecord(storage: Storage, ticketId: string): Promise<RecordShape | undefined> {
  // `scanDocuments` returns identities; the value is a second read.
  const found = await storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind: "pivot.ticket-record" }, 50, undefined, ctx);
  const match = found.items.find((record) => record.key === ticketId);
  if (match === undefined) return undefined;
  const stored = await storage.document(match.id, "current", ctx);
  return { key: match.key, value: stored?.value as unknown as RecordShape["value"] };
}

// A store written before the record existed: the current build creates the Ticket, then every record it wrote for it is
// removed, which is exactly what the old build left behind.
async function withoutRecords(storage: Storage): Promise<void> {
  const found = await storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind: "pivot.ticket-record" }, 50, undefined, ctx);
  if (found.items.length === 0) return;
  const writes: StorageWrite[] = found.items.map((record) => ({ type: "document.retire", id: record.id }));
  const result = await storage.commit([writes], () => {}, ctx);
  assert.equal(result.kind, "stored", "the records were removed");
}

test("an upgraded store: every Ticket gets a record, so it is still found and still takes a follow-up (re0 step 4)", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const exec = scripted(() => say("unused"));
  const { extension } = profileExecutor({ submit: false });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();

  const first = await startPivot({ main, exec, executor: extension, messenger, storage: shield(base) });
  const triggerId = (await messenger.emit({ text: "please write hello.txt" })).triggerId;
  await first.core.createTicket({ source: SOURCE, triggerId, brief: "write hello.txt" });
  await first.stop();
  // The id is derived from the source, the trigger and the index, so a test can name the Ticket without the call's result.
  const ticketId = ticketIdOf(SOURCE, triggerId, 0);

  await withoutRecords(base);
  assert.equal(await ticketRecord(base, ticketId), undefined, "the old build left no record");

  // Opening the upgraded store is what migrates it: the record is derived from the tasks themselves, before anything
  // reads a Ticket. Reading first would prove nothing, because a read goes through the record the migration writes.
  const second = await startPivot({ main, exec, executor: extension, messenger: messenger.restart(), storage: shield(base) });
  try {
    const record = await ticketRecord(base, ticketId);
    assert.ok(record, "the Ticket now has a record");
    assert.equal(record?.value.ticketId, ticketId, "named for the Ticket");
    assert.ok((record?.value.latestTaskId ?? 0) > 0, "and it names the newest task");
    assert.equal(record?.value.generations, 1, "one Assignment started");

    // The read still resolves the Ticket written before the upgrade.
    const read = await second.core.read({ kind: "ticket", ticketId: ticketId });
    assert.ok(read !== undefined, "the Ticket written before the upgrade is still readable");
  } finally {
    await second.stop();
  }
});

test("the record migration writes nothing on a second open (re0 step 4)", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const exec = scripted(() => say("unused"));
  const { extension } = profileExecutor({ submit: false });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();

  const first = await startPivot({ main, exec, executor: extension, messenger, storage: shield(base) });
  await first.core.createTicket({ source: SOURCE, triggerId: (await messenger.emit({ text: "hello" })).triggerId, brief: "hello" });
  await first.stop();
  await withoutRecords(base);

  await migrateTicketRecords(base);
  const writes: StorageWrite[] = [];
  const counting = new Proxy(base, {
    get(target, property) {
      if (property === "commit") {
        return (batches: readonly (readonly StorageWrite[])[], receive: never, context: never) => {
          writes.push(...batches.flat());
          return target.commit(batches as never, receive, context);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as Storage;

  await migrateTicketRecords(counting);
  await migrateLatchWaits(counting);
  assert.deepEqual(writes, [], "a second open writes nothing");
});
