import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DocumentCreate, DocumentId, JsonObject, Storage, StorageWrite } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { entryId, threadKey, type Trigger } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { CTX } from "../src/ctx.ts";
import { parseTriggerRef, threadDocKeyOf } from "../src/ids.ts";
import { IdentityMigrationError, migrateIdentity, resolveLegacyExtension } from "../src/migrate-identity.ts";
import { call, say, scripted, SOURCE, startPivot } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

// The pre-02 hash formulas (ids.ts before a07b070): a stored row keyed this way is what the fixture needs to produce,
// and what the migration must find and move.
const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");
const legacyTriggerKey = (extension: string, instance: string, triggerId: string): string => sha256(JSON.stringify([extension, instance, triggerId])).slice(0, 16);
const legacySourceKey = (extension: string, instance: string): string => sha256(JSON.stringify([extension, instance])).slice(0, 16);
// `triggerKeyOf`/`sourceKeyOf` reimplemented against a bare string, so the fixture does not import the production
// hash it is about to downgrade away from (it would prove nothing to use the same function both ways).
const newTriggerKey = (entry: string, triggerId: string): string => sha256(JSON.stringify([entry, triggerId])).slice(0, 16);
const newSourceKey = (entry: string): string => sha256(JSON.stringify([entry])).slice(0, 16);

// Wraps a Storage so a test can count the commits its own calls make, same as create-ticket.test.ts's own fixture.
function countingStorage(base: Storage): { readonly storage: Storage; commits: number } {
  const counts = { commits: 0 };
  const storage = new Proxy(base, {
    get(target, property) {
      if (property === "commit") {
        return (batches: unknown, receive: never, context: never) => {
          counts.commits += 1;
          return (target.commit as (...args: unknown[]) => unknown)(batches, receive, context);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as Storage;
  return { storage, get commits() { return counts.commits; } };
}

// Creates a Ticket on today's code, then rewrites its stored rows into the shape 02 replaced: `{extension, instance}`
// in place of `{entry}`, at the hash address that shape produces. The mirror image of migrate-identity.ts, so the
// fixture is exactly what a pre-02 Pivot would have left on this storage.
async function downgradeToLegacyShape(
  storage: Storage,
  params: { readonly entry: string; readonly extension: string; readonly instance: string; readonly triggerId: string; readonly threadKey: string; readonly ticketId: string },
): Promise<void> {
  const { entry, extension, instance, triggerId, threadKey: thread, ticketId } = params;
  const writes: StorageWrite[] = [];

  const triggerRecord = await storage.findDocument({ kind: "pivot.trigger", scope: { kind: "session" }, key: newTriggerKey(entry, triggerId) }, "current", CTX);
  if (triggerRecord) {
    const stored = await storage.document(triggerRecord.id, "current", CTX);
    if (stored) {
      const value = { ...stored.value, source: { extension, instance } } as unknown as JsonObject;
      const id = await storage.mintId<DocumentId>();
      const create: DocumentCreate = { id, kind: "pivot.trigger", key: legacyTriggerKey(extension, instance, triggerId), scope: { kind: "session" } };
      writes.push({ type: "document.create", record: create, content: { kind: "base", version: stored.version, value } });
      writes.push({ type: "document.retire", id: triggerRecord.id });
    }
  }

  const threadRecord = await storage.findDocument({ kind: "pivot.thread", scope: { kind: "session" }, key: threadDocKeyOf(thread) }, "current", CTX);
  if (threadRecord) {
    const stored = await storage.document(threadRecord.id, "current", CTX);
    if (stored) {
      const { entry: _entry, ...rest } = stored.value as { entry: unknown; [key: string]: unknown };
      const value = { ...rest, extension, instance } as unknown as JsonObject;
      writes.push({ type: "document.change", id: threadRecord.id, content: { kind: "base", version: stored.version, value } });
    }
  }

  const sourceRecord = await storage.findDocument({ kind: "pivot.source", scope: { kind: "session" }, key: newSourceKey(entry) }, "current", CTX);
  if (sourceRecord) {
    const stored = await storage.document(sourceRecord.id, "current", CTX);
    if (stored) {
      const { entry: _entry, ...rest } = stored.value as { entry: unknown; [key: string]: unknown };
      const value = { ...rest, extension, instance } as unknown as JsonObject;
      const id = await storage.mintId<DocumentId>();
      const create: DocumentCreate = { id, kind: "pivot.source", key: legacySourceKey(extension, instance), scope: { kind: "session" } };
      writes.push({ type: "document.create", record: create, content: { kind: "base", version: stored.version, value } });
      writes.push({ type: "document.retire", id: sourceRecord.id });
    }
  }

  let cursor: Awaited<ReturnType<Storage["scanTasks"]>>["next"];
  do {
    const page = await storage.scanTasks({ kind: "pivot.ticket" }, 50, cursor, CTX);
    for (const record of page.items) {
      const input = record.input as Record<string, unknown>;
      if (input.ticketId !== ticketId) continue;
      const newInput = { ...input, source: { extension, instance } };
      writes.push({ type: "task", value: { ...record, input: newInput } });
    }
    cursor = page.next;
  } while (cursor !== undefined);

  const result = await storage.commit([writes], () => {}, CTX);
  assert.equal(result.refused, undefined, "the fixture's own writes are never refused");
}

function mainThatCreatesAndReports() {
  return scripted((last) => {
    if (last.role === "toolResult") return say("started");
    const trigger = /^\[trigger (\S+)\]/.exec(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger[1], brief: "write hello.txt" });
    return say("ok");
  });
}

test("a home from before 02 migrates its stored identity once, on open, and a second open writes nothing", OPTIONS, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "pivot-core-migrate-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "pivot.sqlite");

  let ticketId!: string;
  let triggerId!: string;
  let startThread!: string;
  let operatorTicketId!: string;

  // First open, today's code: a real Ticket from a real messenger Trigger, and a second from the operator's own
  // synthetic source in its home thread, so both land in storage in the current shape.
  {
    const run = await startPivot({ main: mainThatCreatesAndReports(), executor: createFakeExecutor(), storage: await openNodeSqliteStorage(file) });
    const trigger = await run.messenger.emit({ text: "write hello.txt" });
    await run.probe.mainIdle();
    const [ticket] = await run.core.read({ kind: "open-tickets" });
    assert.ok(ticket, "the Ticket exists before any downgrade");
    ticketId = ticket.ticketId;
    triggerId = trigger.triggerId;
    startThread = ticket.startThread;

    const operatorTrigger: Trigger = {
      source: { entry: entryId("operator") },
      triggerId: "op-1",
      threadKeys: [threadKey("operator:home")],
      author: { id: "operator" },
      text: "and write bye.txt",
      addressed: true,
      receivedAt: 1_000,
      raw: {},
    };
    await run.core.receive(operatorTrigger);
    await run.probe.mainIdle();
    const open = await run.core.read({ kind: "open-tickets" });
    const operatorTicket = open.find((item) => item.ticketId !== ticketId);
    assert.ok(operatorTicket, "the operator's own Trigger also started a Ticket");
    operatorTicketId = operatorTicket.ticketId;

    await downgradeToLegacyShape(run.storage, { entry: "fake-messenger", extension: "fake-messenger", instance: "inst-1", triggerId, threadKey: startThread, ticketId });
    await downgradeToLegacyShape(run.storage, { entry: "operator", extension: "operator", instance: "inst-1", triggerId: "op-1", threadKey: "operator:home", ticketId: operatorTicketId });

    await run.stop();
  }

  // Run the migration itself in isolation, directly against the file, so the "a second run writes nothing" guarantee
  // is checked on exactly what makes it (content detection in migrateIdentity), not diluted by the Harness's own
  // ordinary bookkeeping commits a full open also makes.
  {
    const identity = { "fake-messenger": "fake-messenger" } as const;
    const counting = countingStorage(await openNodeSqliteStorage(file));
    await migrateIdentity(counting.storage, identity);
    assert.equal(counting.commits, 1, "the first run, right after the downgrade, migrates everything in one commit");
    await migrateIdentity(counting.storage, identity);
    assert.equal(counting.commits, 1, "a second run finds nothing old-shaped left and writes nothing");
    await counting.storage.close(CTX);
  }

  // Reopen for real: the core's own `open()` runs the same migration (already a no-op) and the Ticket keeps working.
  {
    const run = await startPivot({ main: mainThatCreatesAndReports(), executor: createFakeExecutor(), storage: await openNodeSqliteStorage(file), migrateIdentity: { "fake-messenger": "fake-messenger" } });
    try {
      const sorted = [...(await run.core.read({ kind: "open-tickets" }))].sort((a, b) => (a.ticketId === ticketId ? -1 : 1));
      const [ticket, operatorTicket] = sorted;
      assert.equal(ticket!.ticketId, ticketId, "the Ticket id is unchanged (ids.ts never recomputes it)");
      assert.equal(operatorTicket!.ticketId, operatorTicketId);
      assert.equal(operatorTicket!.start.source.entry, "user", 'the operator-sourced row reads back as "user" (01, answer 3)');

      // A send into the migrated Thread lands in the same Thread: ThreadDoc's subscriptions survived the re-key, so a
      // new Trigger addressed there shows the existing Ticket as a candidate, not a stray.
      const follow = await run.core.receive({
        source: SOURCE,
        triggerId: "follow-1",
        threadKeys: [threadKey(startThread)],
        author: { id: "person-1" },
        text: "any news?",
        addressed: true,
        receivedAt: 2_000,
        raw: {},
      });
      assert.equal(follow.disposition.kind, "main-session");
      assert.ok(follow.disposition.kind === "main-session" && follow.disposition.candidates.includes(ticketId));

      // The home thread's own rename: "operator:home" -> "user:home" (01, answer 3). The ThreadDoc the Trigger
      // touched on arrival (receive.ts, independent of any Ticket's own start thread) is reachable at the new key.
      const homeThread = await run.core.read({ kind: "thread", threadKey: threadKey("user:home") });
      assert.ok(homeThread, 'the home thread\'s ThreadDoc moved from "operator:home" to "user:home"');
      const userHomeFollow = await run.core.receive({
        source: { entry: entryId("user") },
        triggerId: "follow-2",
        threadKeys: [threadKey("user:home")],
        author: { id: "user" },
        text: "any news?",
        addressed: true,
        receivedAt: 2_000,
        raw: {},
      });
      assert.equal(userHomeFollow.result, "accepted");

      // A replayed old Trigger is deduped: the same identity, the same triggerId, hashes to the address the migration
      // moved the row to.
      const replay = await run.core.receive({
        source: SOURCE,
        triggerId,
        threadKeys: [threadKey(startThread)],
        author: { id: "person-1" },
        text: "write hello.txt",
        addressed: true,
        receivedAt: 1_000,
        raw: {},
      });
      assert.equal(replay.result, "duplicate", "the migrated TriggerDoc is found at the new key, so the replay is a duplicate, not a new Ticket");
    } finally {
      await run.stop();
    }
  }
});

test("a stored row naming an extension two entries share, with neither named for it, refuses to open", OPTIONS, async () => {
  const storage = new MemoryStorage();
  const writes: StorageWrite[] = [];
  const id = await storage.mintId<DocumentId>();
  const create: DocumentCreate = { id, kind: "pivot.trigger", key: legacyTriggerKey("shared-name", "inst-1", "t1"), scope: { kind: "session" } };
  writes.push({
    type: "document.create",
    record: create,
    content: {
      kind: "base",
      version: 2,
      value: { received: true, source: { extension: "shared-name", instance: "inst-1" }, triggerId: "t1", threadKeys: ["t:1"], author: { id: "a", name: null }, text: "hi", receivedAt: 1, addressed: true, raw: {}, disposition: null, references: [], delivered: [] },
    },
  });
  await storage.commit([writes], () => {}, CTX);

  await assert.rejects(
    migrateIdentity(storage, { "entry-a": "entry-a", "entry-b": "entry-b", "shared-name": { ambiguous: ["entry-a", "entry-b"] } }),
    (error: unknown) => error instanceof IdentityMigrationError && error.message.includes("shared-name") && error.message.includes("entry-a") && error.message.includes("entry-b"),
  );
});

test("a stored row naming an extension no configured entry knows refuses to open", OPTIONS, async () => {
  const storage = new MemoryStorage();
  const id = await storage.mintId<DocumentId>();
  const create: DocumentCreate = { id, kind: "pivot.source", key: legacySourceKey("gone", "inst-1"), scope: { kind: "session" } };
  await storage.commit([[{ type: "document.create", record: create, content: { kind: "base", version: 1, value: { extension: "gone", instance: "inst-1", threads: {} } } }]], () => {}, CTX);

  await assert.rejects(migrateIdentity(storage, {}), (error: unknown) => error instanceof IdentityMigrationError && error.message.includes("gone"));
});

// The live home's real shape (049067c renamed the code's field names but never migrated stored rows, so every row
// the live Pivot holds today still says `plugin`, not `extension`): TriggerDoc.source as `{plugin, instance}`,
// ThreadDoc's bare `plugin` with no `instance` at all, SourceDoc's bare `{plugin, instance}`.
test("a stored row shaped {plugin, instance} (the live pre-049067c shape) migrates the same as {extension, instance}", OPTIONS, async () => {
  const storage = new MemoryStorage();
  const writes: StorageWrite[] = [];

  const triggerId = "1567462355573542925";
  const threadKey = "discord:1567251965082210424";

  const triggerCreate: DocumentCreate = { id: await storage.mintId<DocumentId>(), kind: "pivot.trigger", key: legacyTriggerKey("discord", "pivot", triggerId), scope: { kind: "session" } };
  writes.push({
    type: "document.create",
    record: triggerCreate,
    content: {
      kind: "base",
      version: 2,
      value: {
        received: true,
        source: { plugin: "discord", instance: "pivot" },
        triggerId,
        threadKeys: [threadKey],
        author: { id: "a", name: null },
        text: "hi",
        receivedAt: 1,
        addressed: true,
        raw: {},
        disposition: null,
        references: [],
        delivered: [],
      },
    },
  });

  const threadCreate: DocumentCreate = { id: await storage.mintId<DocumentId>(), kind: "pivot.thread", key: threadDocKeyOf(threadKey), scope: { kind: "session" } };
  writes.push({
    type: "document.create",
    record: threadCreate,
    content: { kind: "base", version: 1, value: { threadKey, plugin: "discord", subscriptions: [], lastTriggerId: triggerId } },
  });

  const sourceCreate: DocumentCreate = { id: await storage.mintId<DocumentId>(), kind: "pivot.source", key: legacySourceKey("discord", "pivot"), scope: { kind: "session" } };
  writes.push({
    type: "document.create",
    record: sourceCreate,
    content: { kind: "base", version: 1, value: { plugin: "discord", instance: "pivot", threads: { [threadKey]: { after: triggerId, at: 1 } } } },
  });

  await storage.commit([writes], () => {}, CTX);

  const counting = countingStorage(storage);
  const identity = { discord: "discord" } as const;
  await migrateIdentity(counting.storage, identity);
  assert.equal(counting.commits, 1, "the plugin shape is migrated in one commit, same as the extension shape");

  const movedTrigger = await storage.findDocument({ kind: "pivot.trigger", scope: { kind: "session" }, key: newTriggerKey("discord", triggerId) }, "current", CTX);
  assert.ok(movedTrigger, "the Trigger moved to the entry-keyed address");
  const triggerValue = (await storage.document(movedTrigger!.id, "current", CTX))!.value as { source: { entry: string } };
  assert.equal(triggerValue.source.entry, "discord");

  const movedThread = await storage.findDocument({ kind: "pivot.thread", scope: { kind: "session" }, key: threadDocKeyOf(threadKey) }, "current", CTX);
  const threadValue = (await storage.document(movedThread!.id, "current", CTX))!.value as { entry: string; plugin?: unknown };
  assert.equal(threadValue.entry, "discord");
  assert.equal(threadValue.plugin, undefined, "the bare `plugin` field is dropped, not merely shadowed by `entry`");

  const movedSource = await storage.findDocument({ kind: "pivot.source", scope: { kind: "session" }, key: newSourceKey("discord") }, "current", CTX);
  const sourceValue = (await storage.document(movedSource!.id, "current", CTX))!.value as { entry: string };
  assert.equal(sourceValue.entry, "discord");

  await migrateIdentity(counting.storage, identity);
  assert.equal(counting.commits, 1, "a second run finds the already-migrated rows and writes nothing");
});

test("parseTriggerRef accepts a pre-03 triggerRef a model may still quote from conversation history", () => {
  const identity = { discord: "discord" } as const;
  const resolveLegacy = (name: string) => resolveLegacyExtension(name, identity);
  const parsed = parseTriggerRef("discord:pivot:1567462355573542925", resolveLegacy);
  assert.deepEqual(parsed, { source: { entry: "discord" }, triggerId: "1567462355573542925" });

  const operatorParsed = parseTriggerRef("operator:pivot:op-1", resolveLegacy);
  assert.deepEqual(operatorParsed, { source: { entry: "user" }, triggerId: "op-1" }, '"operator" resolves to "user" even with no entry named that');
});
