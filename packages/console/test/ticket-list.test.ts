// The sidebar's list of Tickets (#149): a word and a tone for every status, the in-flight order (who waits on a person
// first), and reading a list that comes in pages.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { TicketStatus } from "@pivot/core";
import { collectPages, joinReads, lookOf, runningTicketCount, SECTION_STATUSES, sortInFlight, TICKET_LOOK, TICKET_SECTION } from "../src/state/model.ts";

// Every status the core has, as a record, so a status added to the core and not here fails to compile.
const EVERY: Record<TicketStatus, true> = { working: true, attention: true, blocked: true, idle: true, completed: true, dropped: true, stopped: true, faulted: true, failed: true };

test("the Ticket tab counts only Working and non-blocking Attention, not every unfinished Ticket", () => {
  assert.equal(runningTicketCount([]), 0);
  for (const status of [...Object.keys(EVERY), "unknown"]) {
    assert.equal(runningTicketCount([{ status }]), status === "working" || status === "attention" ? 1 : 0, status);
  }
  assert.equal(runningTicketCount([{ status: "working" }, { status: "working" }, { status: "attention" }, { status: "blocked" }, { status: "completed" }]), 3);
});

test("every Ticket status has exactly one section, one glyph, one tone and one word, and no two share a word", () => {
  const statuses = Object.keys(EVERY).sort();
  assert.deepEqual(Object.keys(TICKET_LOOK).sort(), statuses);
  assert.deepEqual(Object.keys(TICKET_SECTION).sort(), statuses);
  assert.deepEqual([...SECTION_STATUSES.inFlight, ...SECTION_STATUSES.finished].sort(), statuses, "the two reads cover every status once");
  const looks = Object.values(TICKET_LOOK) as { icon: string; tone: string; word: string }[];
  for (const look of looks) assert.ok(look.icon !== "" && look.tone !== "" && look.word !== "", JSON.stringify(look));
  assert.equal(new Set(looks.map((look) => look.word)).size, looks.length, "each word names one status");
  assert.notEqual(TICKET_LOOK.blocked.icon, TICKET_LOOK.attention.icon, "Blocked and Attention are told apart without the word");
  assert.notEqual(TICKET_LOOK.blocked.tone, TICKET_LOOK.attention.tone);
  assert.deepEqual(lookOf("someday"), { icon: "\u00b7", tone: "muted", word: "someday" }, "a status the page does not know reads as its name");
});

const ticket = (ticketId: string, status: string, updatedAt: number, asked: number[] = []) => ({
  ticketId,
  status,
  updatedAt,
  questions: asked.map((askedAt, i) => ({ id: `q${i}`, text: "?", blocking: status === "blocked", askedAt })),
});

test("in flight: Blocked first, then Attention, each by its oldest question; then the rest by newest activity", () => {
  const mixed = [
    ticket("working-new", "working", 900),
    ticket("attention-young", "attention", 800, [700]),
    ticket("blocked-young", "blocked", 990, [600]),
    ticket("idle", "idle", 950),
    ticket("blocked-old", "blocked", 100, [50, 400]),
    ticket("attention-old", "attention", 300, [200]),
    ticket("faulted", "faulted", 500),
  ];
  assert.deepEqual(
    sortInFlight(mixed).map((each) => each.ticketId),
    ["blocked-old", "blocked-young", "attention-old", "attention-young", "idle", "working-new", "faulted"],
  );
  assert.equal(mixed[0]!.ticketId, "working-new", "the list given is left as it was");
});

test("a list in pages is read to its end, or until enough, and a cursor that does not move ends it", async () => {
  const pages: Record<string, { items: string[]; next?: string; counts: Record<string, number> }> = {
    start: { items: ["a", "b"], next: "c1", counts: { working: 5 } },
    c1: { items: ["c", "d"], next: "c2", counts: { working: 5 } },
    c2: { items: ["e"], counts: { working: 5 } },
  };
  const asked: (string | undefined)[] = [];
  const read = async (cursor: string | undefined) => {
    asked.push(cursor);
    return pages[cursor ?? "start"]!;
  };
  assert.deepEqual(await collectPages(read), { items: ["a", "b", "c", "d", "e"], next: undefined, counts: { working: 5 } });
  assert.deepEqual(asked, [undefined, "c1", "c2"]);
  assert.deepEqual(await collectPages(read, (items: string[]) => items.length < 3), { items: ["a", "b", "c", "d"], next: "c2", counts: { working: 5 } }, "stops once enough are read, keeping where it stopped");
  const stuck = async () => ({ items: ["x"], next: "same", counts: {} });
  const repeated = await collectPages(async (cursor: string | undefined) => (cursor === undefined ? stuck() : { items: ["y"], next: "same", counts: {} }));
  assert.deepEqual(repeated, { items: ["x", "y"], next: undefined, counts: {} });
});

test("the list's reads join into one Ticket each: the newest activity wins, at its first place; a tie goes to the later read", () => {
  const at = (ticketId: string, status: string, updatedAt: number) => ({ ticketId, status, updatedAt });
  assert.deepEqual(joinReads([at("A", "working", 5), at("B", "working", 4)], [at("A", "completed", 6), at("C", "dropped", 1)]), [at("A", "completed", 6), at("B", "working", 4), at("C", "dropped", 1)]);
  assert.deepEqual(joinReads([at("A", "working", 7)], [at("A", "completed", 6)]), [at("A", "working", 7)], "resumed after the finished read");
  assert.deepEqual(joinReads([at("A", "working", 6)], [at("A", "stopped", 6)]), [at("A", "stopped", 6)]);
  assert.deepEqual(joinReads([at("A", "working", 2), at("A", "working", 3)]), [at("A", "working", 3)], "met twice in one paged read");
});
