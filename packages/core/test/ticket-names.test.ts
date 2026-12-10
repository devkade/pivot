import assert from "node:assert/strict";
import { test } from "node:test";
import type { StorageWrite } from "@earendil-works/pi-durable";
import { shortTitle, TITLE_MAX } from "../src/ticket-names.ts";
import { ctx, SOURCE } from "./kit.ts";
import { sharedParts, withReads } from "./read-kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

test("short work titles retain noun phrases and never fall back to a raw brief", () => {
  assert.equal(shortTitle("Main 알림 사이드바 표시"), "Main 알림 사이드바 표시");
  assert.equal(shortTitle("footer 복원"), "footer 복원");
  assert.equal(shortTitle("  Main   sidebar display "), "Main sidebar display");
  for (const title of [undefined, "", "one", "a b c d e f", `${"a".repeat(TITLE_MAX)} b`, "Work in /private/repository", "two\nlines"]) {
    assert.equal(shortTitle(title, "Work directly in the existing worktree /private/repository"), "Ticket work report");
  }
  assert.equal(shortTitle(undefined, "이 경로에서 작업하세요"), "티켓 작업 보고");
});

test("sequential aliases are atomic, idempotent, accepted by tools and stable on reopen", TEST_OPTIONS, async () => {
  const parts = sharedParts();
  let ids: string[] = [];
  await withReads({ parts }, async (world) => {
    const trigger = await world.pivot.messenger.emit({ text: "short titles", addressed: false });
    const input = { source: SOURCE, triggerId: trigger.triggerId, brief: "Work directly in /private/repository", title: "Main 알림 사이드바 표시" };
    const created = await Promise.all(Array.from({ length: 11 }, (_, index) => world.pivot.core.createTicket({ ...input, index })));
    ids = created.map((item) => item.ticketId);
    const views = await Promise.all(ids.map((ticketId) => world.pivot.core.read({ kind: "ticket", ticketId })));
    assert.deepEqual(new Set(views.map((view) => view?.displayId)), new Set(Array.from({ length: 11 }, (_, index) => `T-${index + 1}`)));
    assert.ok(views.every((view) => view?.title === input.title));
    const repeat = await world.pivot.core.createTicket({ ...input, index: 0 });
    assert.equal(repeat.created, false);
    const eleventh = views.find((view) => view?.displayId === "T-11")!;
    assert.equal((await world.pivot.core.read({ kind: "ticket", ticketId: "T-11" }))?.ticketId, eleventh.ticketId);
    const detail = await world.call("read_tickets", { ticketId: "T-11" });
    assert.ok(detail.includes("T-11"), detail);
    const follow = await world.pivot.messenger.emit({ text: "additional work", addressed: false, inThread: eleventh.startThread });
    const delivered = await world.pivot.core.deliver({ source: SOURCE, triggerId: follow.triggerId, ticketId: "T-11" });
    assert.equal(delivered.ticketId, eleventh.ticketId, "deliver accepts the same alias without changing its canonical key");
    assert.ok((await world.call("stop_ticket", { ticketId: "T-11" })).includes("T-11"));
    const legacy = `old-name-${eleventh.ticketId}`;
    assert.equal((await world.pivot.core.read({ kind: "ticket", ticketId: legacy }))?.ticketId, eleventh.ticketId);
    world.release();
  });
  await withReads({ parts: { ...parts, messenger: parts.messenger.restart() } }, async (world) => {
    const views = await Promise.all(ids.map((ticketId) => world.pivot.core.read({ kind: "ticket", ticketId })));
    assert.equal(new Set(views.map((view) => view?.displayId)).size, 11);
    const next = await world.ticket("next work", "completed");
    assert.equal((await world.pivot.core.read({ kind: "ticket", ticketId: next.ticketId }))?.displayId, "T-12");
  });
});

test("legacy numbers backfill in original creation order and remain stable after another reopen", TEST_OPTIONS, async () => {
  const parts = sharedParts();
  let ids: string[] = [];
  await withReads({ parts }, async (world) => {
    ids = [(await world.ticket("first work")).ticketId, (await world.ticket("second work")).ticketId];
  });
  // Recreate an old store: no numbers or counter, and an index whose scan order is reversed.
  const writes: StorageWrite[] = [];
  for (const kind of ["pivot.ticket-record", "pivot.ticket-index"]) {
    const page = await parts.storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind }, 100, undefined, ctx);
    for (const document of page.items) {
      const stored = await parts.storage.document(document.id, "current", ctx);
      const value = { ...stored!.value };
      delete value.number;
      delete value.nextNumber;
      if (kind === "pivot.ticket-index") value.ticketIds = [...ids].reverse();
      writes.push({ type: "document.change", id: document.id, content: { version: 1, kind: "base", value } });
    }
  }
  assert.equal((await parts.storage.commit([writes], () => {}, ctx)).kind, "stored");
  for (let reopen = 0; reopen < 2; reopen++) {
    await withReads({ parts: { ...parts, messenger: parts.messenger.restart() } }, async (world) => {
      for (const [index, id] of ids.entries()) {
        const view = await world.pivot.core.read({ kind: "ticket", ticketId: id });
        assert.equal(view?.displayId, `T-${index + 1}`);
        assert.equal(view?.title, "Ticket work report", "no legacy brief excerpts");
      }
    });
  }
});
