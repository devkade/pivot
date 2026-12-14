import assert from "node:assert/strict";
import { test } from "node:test";
import { ROOT_CONVERSATION_ID as root, type ConversationId, type EntryId, type EntryRecord, type StorageWrite, type SubmissionId } from "@earendil-works/pi-durable";
import { profileExecutor } from "./recovery-kit.ts";
import { newTicket } from "./follow-kit.ts";
import { ctx, say, scripted, withPivot } from "./kit.ts";

const config = () => ({ main: scripted(() => say("ok")), executor: profileExecutor({ submit: false }).extension });

test("lookupReport follows a queued relay through placement and reads a passive status while Main is busy", { timeout: 30_000 }, async () => {
  const hold = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const main = scripted(async () => { await hold.promise; return say("ok"); });
  await withPivot({ main, executor: {
    kind: "executor", name: "quiet", description: "Reports on demand.",
    async start() { started.resolve(); }, async deliver() {}, async stop() {},
  } }, async (pivot) => {
    const { core } = pivot;
    const { ticketId } = await newTicket(pivot, () => started.promise);
    try {
      await pivot.messenger.emit({ text: "hold", addressed: true });
      await main.whenCalls(1);
      await core.report({ ticketId, state: "progress", text: "first", evidence: "proof" });
      await core.report({ ticketId, state: "idle", text: "second" });
      assert.deepEqual(await core.lookupReport({ ticketId, seq: 1 }), { result: "queued" });
      const passive = await core.lookupReport({ ticketId, seq: 2 });
      assert.ok(passive.result === "found");
      assert.equal(passive.report.text, "second");
    } finally {
      hold.resolve();
    }
    await main.whenCalls(2);
    await pivot.probe.mainIdle();
    const { items } = await core.entries({ conversation: "main" });
    for (const seq of [1, 2]) {
      const row = items.find((item) => item.report?.seq === seq);
      assert.ok(row?.report?.surface);
      assert.deepEqual(await core.lookupReport({ ticketId, seq }), { result: "found", id: row.id, at: row.at, report: row.report });
    }
    assert.deepEqual(await core.lookupReport({ ticketId, seq: 3 }), { result: "missing" });
  });
});

test("lookupReport rejects mismatched records, distinguishes terminal absence and applies history's surface policy", async () => {
  await withPivot(config(), async ({ core, storage }) => {
    const ticketId = "T1";
    const writes: StorageWrite[] = [];
    function seed(seq: number, entry: Partial<EntryRecord> | "absent" | "unplaced") {
      const id = (100 + seq) as EntryId;
      const base = { conversationId: root, id: (200 + seq) as SubmissionId, requestId: `report:${ticketId}:${seq}`, type: "write" } as const;
      writes.push({ type: "submission", value: entry === "unplaced" ? { ...base, status: "unanswered", reason: "closed" } : { ...base, status: "done", entry: id } });
      if (typeof entry === "object") {
        writes.push({ type: "entry", value: { id, conversationId: root, kind: "pivot.status", data: { ...data, seq }, ...entry } });
      }
    }
    const data = { state: "idle", text: "stored", ticketId };
    seed(1, "unplaced");
    seed(2, "absent");
    seed(3, { conversationId: 42 as ConversationId });
    seed(4, { kind: "pivot.trigger" });
    seed(5, { data: { ...data, seq: 5, ticketId: "T2" } });
    seed(6, { data });
    seed(7, { data: { ...data, seq: 1 } });
    seed(8, { data: { ...data, seq: 8, surface: { invalid: true } } });
    seed(9, {});
    assert.equal((await storage.commit([writes], () => {}, ctx)).kind, "stored");
    assert.deepEqual(await core.lookupReport({ ticketId, seq: 1 }), { result: "unplaced" });
    for (const seq of [2, 3, 4, 5, 6, 7]) assert.deepEqual(await core.lookupReport({ ticketId, seq }), { result: "missing" }, `seq ${seq}`);
    const refused = await core.lookupReport({ ticketId, seq: 8 });
    assert.ok(refused.result === "found" && refused.report.surfaceUnreadable);
    assert.equal(refused.report.surface, undefined);
    const legacy = await core.lookupReport({ ticketId, seq: 9 });
    assert.ok(legacy.result === "found" && legacy.report.surface);
  });
});

test("lookupReport requires a Ticket id and a positive safe sequence", async () => {
  await withPivot(config(), async ({ core }) => {
    for (const seq of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(core.lookupReport({ ticketId: "T1", seq }), { code: "invalid_input" });
    }
    await assert.rejects(core.lookupReport({ ticketId: "", seq: 1 }), { code: "invalid_input" });
  });
});
