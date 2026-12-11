import assert from "node:assert/strict";
import { test } from "node:test";
import type { Cursor, Storage, StorageWrite } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createModels } from "@earendil-works/pi-ai/models";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { ctx, scripted, say, SOURCE, startPivot } from "../kit.ts";
import { migrateTicketRecords } from "../../src/migrate-ticket-record.ts";
import { readStatus } from "../../src/status.ts";
import { profileExecutor, shield, TEST_OPTIONS } from "../recovery-kit.ts";
import { migrateLatchWaits } from "../../src/migrate-latch.ts";
import { ticketIdOf } from "../../src/ids.ts";

// An upgrade from a build where a Ticket had no record of its own to one where every read goes through that record — so a
// Ticket written by the old build must be found, read and followed up on after the upgrade. Without the migration such a
// Ticket reads as unknown: the record is the only index, and the old build never wrote one.

type RecordShape = { readonly key?: string; readonly value: { readonly ticketId: string; readonly latestTaskId: number; readonly generations: number; readonly lane: number | null; readonly reportSeq: number } };

async function ticketRecord(storage: Storage, ticketId: string): Promise<RecordShape | undefined> {
  // `scanDocuments` returns identities, and only one page at a time; the value is a second read.
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind: "pivot.ticket-record" }, 50, cursor, ctx);
    const match = page.items.find((record) => record.key === ticketId);
    if (match !== undefined) {
      const stored = await storage.document(match.id, "current", ctx);
      return { key: match.key, value: stored?.value as unknown as RecordShape["value"] };
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return undefined;
}

// The list every aggregate read (a search, the Health board, the open-Tickets read) walks instead of scanning tasks. A
// migration that wrote records but not this list would leave every upgraded Ticket invisible to those reads.
async function ticketIndex(storage: Storage): Promise<string[]> {
  const page = await storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind: "pivot.ticket-index" }, 50, undefined, ctx);
  const stored = page.items.length === 0 ? undefined : await storage.document(page.items[0].id, "current", ctx);
  const value = stored?.value as { readonly ticketIds?: unknown } | undefined;
  return Array.isArray(value?.ticketIds) ? (value.ticketIds as string[]) : [];
}

// A store written before the record existed: the current build creates the Ticket, then every record it wrote for it is
// removed, which is exactly what the old build left behind.
async function withoutRecords(storage: Storage): Promise<void> {
  const writes: StorageWrite[] = [];
  // The list too: the old build wrote no index either, and leaving one behind would let an aggregate read pass without
  // the migration ever writing what it needs.
  for (const kind of ["pivot.ticket-record", "pivot.ticket-index"]) {
    const found = await storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind }, 50, undefined, ctx);
    writes.push(...found.items.map((record) => ({ type: "document.retire" as const, id: record.id })));
  }
  if (writes.length === 0) return;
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

    // And the aggregate reads still find it: they walk the Ticket list, not the tasks.
    assert.deepEqual(await ticketIndex(base), [ticketId], "the upgrade lists the Ticket for the aggregate reads");
    const open = await second.core.read({ kind: "open-tickets" });
    assert.deepEqual(open.map((view) => view.ticketId), [ticketId], "an aggregate read still returns it");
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

// The three cases the review of the first push named. Each writes the store the old build could leave and checks what the
// migration derives, so a regression shows up as a wrong record rather than as a missing one.

type LegacyTask = {
  kind: string;
  version: number;
  id: number;
  input: unknown;
  owner?: number;
  conversationId: number;
  background: boolean;
  state: Record<string, unknown>;
  memos?: unknown;
  restarts?: number;
};

async function ticketTasks(storage: Storage): Promise<LegacyTask[]> {
  const found: LegacyTask[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanTasks({ kind: "pivot.ticket" }, 50, cursor, ctx);
    found.push(...(page.items as unknown as readonly LegacyTask[]));
    cursor = page.next;
  } while (cursor !== undefined);
  return found;
}

// Rewrites a Ticket's single task into two generations: an ended one and a newer active one with the larger id. The
// status-grouped scan returned terminal last, so picking the last match would land on the ended generation.
async function twoGenerations(storage: Storage): Promise<{ readonly ended: number; readonly active: number }> {
  const [task] = await ticketTasks(storage);
  assert.ok(task, "the Ticket's task exists");
  const ended = { ...task, id: task.id, state: { status: "terminal", outcome: { status: "completed", result: { state: "ready", text: "done", evidence: null, endedAt: 1, assignments: 1 } } } } as LegacyTask;
  const active = { ...task, id: (await storage.mintId()) as unknown as number, input: { ...(task.input as object), base: 1, lane: null }, state: { status: "sleeping", signals: [], checkpoint: { phase: "settle", lane: null } } } as LegacyTask;
  const writes: StorageWrite[] = [
    { type: "task", value: ended as never },
    { type: "task", value: active as never },
  ];
  const result = await storage.commit([writes], () => {}, ctx);
  assert.equal(result.kind, "stored");
  return { ended: ended.id, active: active.id };
}

test("the migration selects the newest generation whatever its status (re0 step 4)", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const exec = scripted(() => say("unused"));
  const { extension } = profileExecutor({ submit: false });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();

  const first = await startPivot({ main, exec, executor: extension, messenger, storage: shield(base) });
  const triggerId = (await messenger.emit({ text: "please write hello.txt" })).triggerId;
  await first.core.createTicket({ source: SOURCE, triggerId, brief: "write hello.txt" });
  await first.stop();
  const ticketId = ticketIdOf(SOURCE, triggerId, 0);
  await withoutRecords(base);

  // The active generation is newer, but its status sorts before "terminal": a scan grouped by status ends on the ended one.
  const { active, ended } = await twoGenerations(base);
  await migrateTicketRecords(base);

  const record = await ticketRecord(base, ticketId);
  assert.equal(record?.value.latestTaskId, active, "the record names the active generation, not the ended one");
  assert.notEqual(record?.value.latestTaskId, ended, "and never the older ended generation");
  assert.equal(record?.value.generations, 2, "both generations are counted");
});

test("the migration keeps the report sequence a generation had reached (re0 step 4)", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const exec = scripted(() => say("unused"));
  const { extension } = profileExecutor({ submit: false });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();

  const first = await startPivot({ main, exec, executor: extension, messenger, storage: shield(base) });
  const triggerId = (await messenger.emit({ text: "please write hello.txt" })).triggerId;
  await first.core.createTicket({ source: SOURCE, triggerId, brief: "write hello.txt" });
  await first.stop();
  const ticketId = ticketIdOf(SOURCE, triggerId, 0);
  await withoutRecords(base);

  // Three Reports were already relayed in this generation: a counter reset to the range's start would reuse those keys.
  const [task] = await ticketTasks(base);
  const sent = 3;
  const result = await base.commit(
    [[{ type: "task", value: { ...task, input: { ...(task.input as object), base: 0 }, state: { ...task.state } } as never }]],
    () => {},
    ctx,
  );
  assert.equal(result.kind, "stored");
  const state = (await base.scanDocuments({ scope: { kind: "task", taskId: task.id as never }, at: "current", kind: "pivot.ticket-state" }, 1, undefined, ctx)).items[0];
  assert.ok(state, "the generation has a state document");
  const stored = (await base.document(state.id, "current", ctx))!;
  await base.commit([[{ type: "document.change", id: state.id, content: { version: 1, kind: "base", value: { ...stored.value, reportSeq: sent } } }]], () => {}, ctx);

  await migrateTicketRecords(base);
  const record = await ticketRecord(base, ticketId);
  assert.equal(record?.value.reportSeq, sent, "the count the generation reached is kept, not rounded down");
});

test("the migration checks every record page before creating one (re0 step 4)", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const exec = scripted(() => say("unused"));
  const { extension } = profileExecutor({ submit: false });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();

  const first = await startPivot({ main, exec, executor: extension, messenger, storage: shield(base) });
  const created: string[] = [];
  for (let i = 0; i < 205; i++) {
    const triggerId = (await messenger.emit({ text: `ticket ${i}` })).triggerId;
    await first.core.createTicket({ source: SOURCE, triggerId, brief: `work ${i}` });
    created.push(ticketIdOf(SOURCE, triggerId, 0));
  }
  await first.stop();
  await withoutRecords(base);

  // The migration writes one record per Ticket in a single commit; a second run must find the later ones as well.
  await migrateTicketRecords(base);
  const later = created.at(-1) as string;
  assert.ok(await ticketRecord(base, later), "a Ticket past the first page has its record");
  // Re-making the record would collide with the incumbent at the same address, which the storage refuses.
  await migrateTicketRecords(base);
  assert.ok(await ticketRecord(base, later), "and a second run leaves it in place");
});

test("the migration updates an index that already exists instead of colliding with it (re0 step 4)", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const exec = scripted(() => say("unused"));
  const { extension } = profileExecutor({ submit: false });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();

  const first = await startPivot({ main, exec, executor: extension, messenger, storage: shield(base) });
  await first.core.createTicket({ source: SOURCE, triggerId: (await messenger.emit({ text: "one" })).triggerId, brief: "one" });
  await first.stop();
  // A store that ran this build, went back to one without the list, created a Ticket, and came forward again: the list is
  // there but does not name the second Ticket. Creating a second list at the same address is refused, so the migration has
  // to change the one it found.
  await withoutRecords(base);
  const writes: StorageWrite[] = [];
  const existing = (await base.scanDocuments({ scope: { kind: "session" }, at: "current", kind: "pivot.ticket-index" }, 10, undefined, ctx)).items;
  assert.equal(existing.length, 0, "the fixture removed the list too");
  const stale = await base.mintId();
  const created = await base.commit([[{
    type: "document.create",
    record: { id: stale as never, kind: "pivot.ticket-index", scope: { kind: "session" } },
    content: { version: 1, kind: "base", value: { ticketIds: [] } },
  }]], () => {}, ctx);
  assert.equal(created.kind, "stored");

  const probe = new Proxy(base, {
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
  await migrateTicketRecords(probe);

  assert.ok(writes.some((write) => write.type === "document.change"), "the existing list was changed, not duplicated");
  assert.ok(!writes.some((write) => write.type === "document.create" && write.record.kind === "pivot.ticket-index"), "and no second list was created");
  assert.ok((await ticketIndex(base)).length >= 1, "the list names the Ticket again");
});

test("the status read sees Tickets in a store the migration has not touched (re0 step 4)", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const exec = scripted(() => say("unused"));
  const { extension } = profileExecutor({ submit: false });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();

  const first = await startPivot({ main, exec, executor: extension, messenger, storage: shield(base) });
  await first.core.createTicket({ source: SOURCE, triggerId: (await messenger.emit({ text: "status" })).triggerId, brief: "status" });
  await first.stop();
  await withoutRecords(base);

  // The host hands `readStatus` a copy of the store, so it can upgrade that copy; without doing so every aggregate read
  // would be empty and a working Pivot would report no Tickets.
  const status = await readStatus(base, createModels({ credentials: new InMemoryCredentialStore() }));
  assert.ok(status.open.length + status.recent.length > 0, "the status read still lists the Ticket");
});
