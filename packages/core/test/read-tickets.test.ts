import assert from "node:assert/strict";
import { test } from "node:test";
import { threadKey } from "@pivot/extension-api";
import { CoreError } from "../src/errors.ts";
import type { TicketPage, TicketStatus } from "../src/index.ts";
import { CARD_TEXT_MAX } from "../src/messages.ts";
import { LIVE_STATUSES } from "../src/search.ts";
import { QUESTION } from "./attention-kit.ts";
import { periodsSettled } from "./follow-kit.ts";
import { SOURCE } from "./kit.ts";
import { OTHER_THREAD, T0, ticketsOf, withReads, type ReadWorld } from "./read-kit.ts";
import { TEST_OPTIONS } from "./recovery-kit.ts";

const LONG = { timeout: 180_000 };
const ZERO: Record<TicketStatus, number> = { approval: 0, working: 0, attention: 0, blocked: 0, idle: 0, completed: 0, dropped: 0, stopped: 0, faulted: 0, failed: 0 };
const invalid = (error: unknown): boolean => error instanceof CoreError && error.code === "invalid_input";
const idsOf = (page: TicketPage): string[] => page.items.map((item) => item.ticketId);
const sorted = (values: readonly string[]): string[] => [...values].sort();
const viewOf = async (world: ReadWorld, ticketId: string) => {
  const view = await world.pivot.core.read({ kind: "ticket", ticketId });
  assert.ok(view, `Ticket ${ticketId} exists`);
  return view;
};

test("RT1: a fresh Pivot has an empty page, zero counts and the core's clock", TEST_OPTIONS, async () => {
  await withReads({}, async ({ pivot, clock }) => {
    clock.set(T0 + 7);
    const page = await ticketsOf(pivot);
    assert.deepEqual(page, { items: [], total: 0, counts: ZERO, asOf: T0 + 7 });
  });
});

test("RT2: seven Tickets in every status: statuses, counts, order, and the live filter", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const { pivot, clock } = world;
    const kinds = ["working", "attention", "blocked", "idle", "completed", "dropped", "stopped"] as const;
    const made: Record<string, string> = {};
    for (const [index, kind] of kinds.entries()) {
      clock.set(T0 + index * 1000);
      made[kind] = (await world.ticket(`${kind} ticket`, kind)).ticketId;
    }

    const page = await ticketsOf(pivot);
    assert.deepEqual(
      idsOf(page),
      [...kinds].reverse().map((kind) => made[kind]),
      "newest activity first",
    );
    assert.equal(page.total, 7);
    assert.deepEqual(page.counts, { ...ZERO, working: 1, attention: 1, blocked: 1, idle: 1, completed: 1, dropped: 1, stopped: 1 });
    for (const item of page.items) {
      const view = await viewOf(world, item.ticketId);
      assert.equal(item.status, view.status);
      assert.equal(item.stage, view.stage);
      assert.equal(item.title, view.title);
      assert.equal(item.updatedAt, view.updatedAt);
    }
    assert.deepEqual(
      page.items.map((item) => item.status),
      ["stopped", "dropped", "completed", "idle", "blocked", "attention", "working"],
    );

    const live = await ticketsOf(pivot, { where: { status: LIVE_STATUSES } });
    assert.deepEqual(
      idsOf(live),
      [made.idle, made.blocked, made.attention, made.working],
    );
    assert.equal(live.total, 4);
    assert.deepEqual(live.counts, page.counts, "the counts ignore the status filter");
    world.release();
  });
});

test("RT2b: equal times order by ticketId ascending", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    world.clock.set(T0);
    const made = [await world.ticket("equal one"), await world.ticket("equal two"), await world.ticket("equal three")].map((ticket) => ticket.ticketId);
    const page = await ticketsOf(world.pivot);
    assert.equal(new Set(page.items.map((item) => item.updatedAt)).size, 1, "the clock did not move");
    assert.deepEqual(idsOf(page), sorted(made));
  });
});

test("RT3: status, thread (Start and Attached) and combined filters; an ended Ticket is found through its Thread", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const done = await world.ticket("alpha work", "completed");
    const open = await world.ticket("beta work", "working");
    const blocked = await world.ticket("gamma work", "blocked");
    await world.attach(open.ticketId, open.startThread);

    const query = async (where: NonNullable<Parameters<typeof ticketsOf>[1]>["where"]) => idsOf(await ticketsOf(world.pivot, { where }));
    assert.deepEqual(await query({ status: ["blocked"] }), [blocked.ticketId]);
    assert.deepEqual(sorted(await query({ status: ["blocked", "completed"] })), sorted([blocked.ticketId, done.ticketId]));
    assert.deepEqual(await query({ threadKey: threadKey(open.startThread) }), [open.ticketId]);
    assert.deepEqual(await query({ threadKey: threadKey(OTHER_THREAD) }), [open.ticketId], "an Attached Thread");
    assert.deepEqual(await query({ threadKey: threadKey(done.startThread) }), [done.ticketId], "an ended Ticket through its Thread");
    assert.deepEqual(await query({ threadKey: threadKey(open.startThread), status: ["completed"] }), []);
    assert.deepEqual(await query({ threadKey: threadKey("fake:thread:nowhere") }), []);
    assert.deepEqual(await query({ status: [] }), idsOf(await ticketsOf(world.pivot)), "an empty status list filters nothing");
    world.release();
  });
});

test("RT4: text search over title, brief, latest Report, outcome, question and id; case; AND; Korean; no match", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    world.clock.set(T0);
    const invoices = (await world.ticket("Collect Q3 invoices from Acme", "completed")).ticketId;
    const wiki = (await world.ticket("Archive the old wiki", "dropped")).ticketId;
    const backlog = (await world.ticket("Summarise the support backlog", "attention")).ticketId;
    const plan = (await world.ticket("Plan the migration", "blocked")).ticketId;
    const korean = (await world.ticket("3분기 청구서 모으기", "completed")).ticketId;

    const find = async (text: string) => sorted(idsOf(await ticketsOf(world.pivot, { where: { text } })));
    assert.deepEqual(await find("invoices"), [invoices], "title and brief");
    assert.deepEqual(await find("INVOICES AcMe"), [invoices], "case-insensitive, two terms");
    assert.deepEqual(await find("wiki"), [wiki]);
    assert.deepEqual(await find("nothing to do"), [wiki], "the outcome text");
    assert.deepEqual(await find("easy part"), [backlog], "the latest Report text");
    assert.deepEqual(await find("after 2020"), [backlog], "an open question");
    assert.deepEqual(await find("range"), [plan], "a blocking question");
    assert.deepEqual(await find("청구서 모으기"), [korean], "Korean, two terms");
    assert.deepEqual(await find(invoices.toUpperCase()), [invoices], "the ticket id");
    assert.deepEqual(await find("invoices wiki"), [], "every term must match");

    const none = await ticketsOf(world.pivot, { where: { text: "zzzz" } });
    assert.deepEqual(none.items, []);
    assert.equal(none.total, 0);
    assert.deepEqual(none.counts, ZERO);
    world.release();
  });
});

test("RT5: paging visits every Ticket once; a Ticket created between pages does not disturb the old ones", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const { pivot, clock } = world;
    for (let index = 0; index < 12; index++) {
      clock.set(T0 + index * 1000);
      await world.ticket(`paged ${index}`, "completed");
    }
    const everything = idsOf(await ticketsOf(pivot, { limit: 25 }));
    assert.equal(everything.length, 12);

    const walk = async (first: TicketPage, between?: () => Promise<void>) => {
      const seen = [...idsOf(first)];
      let page = first;
      while (page.next !== undefined) {
        await between?.();
        between = undefined;
        page = await ticketsOf(pivot, { limit: 5, cursor: page.next });
        seen.push(...idsOf(page));
        assert.equal(page.items.length <= 5, true);
      }
      return { seen, last: page };
    };

    const plain = await walk(await ticketsOf(pivot, { limit: 5 }));
    assert.deepEqual(plain.seen, everything, "every Ticket exactly once, in order");
    assert.equal(plain.last.next, undefined);
    assert.equal(plain.last.total, 12, "total is stable");

    const first = await ticketsOf(pivot, { limit: 5 });
    assert.equal(first.items.length, 5);
    assert.equal(first.total, 12);
    const created = { id: "" };
    const interleaved = await walk(first, async () => {
      clock.set(T0 + 99_000);
      created.id = (await world.ticket("created between pages", "completed")).ticketId;
    });
    assert.deepEqual(interleaved.seen, everything, "the old Tickets are neither repeated nor skipped");
    assert.equal(interleaved.seen.includes(created.id), false);
    assert.equal(interleaved.last.total, 13);
  });
});

test("RT6: bounded pages: titles, texts and the serialised size stay small however large the Tickets are", LONG, async () => {
  await withReads({}, async (world) => {
    const { pivot, clock } = world;
    for (let index = 0; index < 40; index++) {
      clock.set(T0 + index * 1000);
      await world.ticket(`Ticket ${index} ${"b".repeat(5000)}`, "verbose");
    }
    const page = await ticketsOf(pivot, { limit: 25 });
    assert.equal(page.items.length, 25);
    assert.equal(page.total, 40);
    assert.ok(page.next !== undefined);
    for (const item of page.items) {
      assert.ok(item.title.length <= 80, "title");
      assert.ok(item.latest !== undefined && item.latest.length <= CARD_TEXT_MAX, "latest");
      assert.ok(item.latestReport !== undefined && item.latestReport.text.length <= CARD_TEXT_MAX, "latestReport");
      assert.equal(item.questions.length, 8);
      for (const question of item.questions) assert.ok(question.text.length <= CARD_TEXT_MAX, "question");
    }
    assert.ok(JSON.stringify(page).length <= 90_000, "the page is bounded");

    for (const limit of [100, 0, 1.5, -1, 26]) await assert.rejects(ticketsOf(pivot, { limit }), invalid, `limit ${limit}`);
    assert.equal((await ticketsOf(pivot, { limit: 1 })).items.length, 1);
    world.release();
  });
});

test("RT7: malformed queries are invalid_input; extra terms are ignored", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const made = (await world.ticket("collect q3 invoices from acme", "completed")).ticketId;
    await assert.rejects(ticketsOf(world.pivot, { where: { status: ["bogus" as TicketStatus] } }), invalid, "unknown status");
    await assert.rejects(ticketsOf(world.pivot, { where: { threadKey: "" as never } }), invalid, "empty threadKey");
    await assert.rejects(ticketsOf(world.pivot, { cursor: "nope" }), invalid, "malformed cursor");
    const nine = await ticketsOf(world.pivot, { where: { text: "collect q3 invoices from acme collect q3 invoices zzzz" } });
    assert.deepEqual(idsOf(nine), [made], "the ninth term is not looked at");
  });
});

test("RT8: title, startedAt and updatedAt follow every kind of activity, with exact times from the clock", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const { pivot, clock } = world;
    clock.set(T0);
    const { ticketId, startThread } = await world.ticket("Fields check", "working");
    let view = await viewOf(world, ticketId);
    assert.equal(view.title, "Fields check");
    assert.equal(view.startedAt, T0, "the start Trigger's receivedAt");
    assert.equal(view.updatedAt, T0);

    // The Main entry and the Ticket summary must name one accepted Report: text, accept time and place together.
    const reportEntry = async () => {
      const items = (await pivot.core.entries({ conversation: "main", limit: 200 })).items;
      // Entries come newest first: the first report for the Ticket is its newest.
      return items.find((entry) => entry.kind === "report" && entry.report?.ticketId === ticketId);
    };

    clock.set(T0 + 500);
    await pivot.core.report({ ticketId, state: "progress", text: "halfway" });
    view = await viewOf(world, ticketId);
    assert.equal(view.latestReport?.receivedAt, T0 + 500);
    assert.equal(view.updatedAt, T0 + 500, "a Report");
    const openSummary = (await ticketsOf(pivot)).items[0]?.latestReport;
    assert.deepEqual(openSummary, { state: "progress", text: "halfway", receivedAt: T0 + 500, seq: 1 }, "the summary carries the newest Report itself");
    const openEntry = await reportEntry();
    assert.deepEqual({ seq: openEntry?.report?.seq, receivedAt: openEntry?.report?.receivedAt }, { seq: openSummary?.seq, receivedAt: openSummary?.receivedAt }, "the summary and the Main entry pair one accepted Report's place with its own time");

    clock.set(T0 + 1000);
    await world.deliver(ticketId, startThread, "a follow-up");
    assert.equal((await viewOf(world, ticketId)).updatedAt, T0 + 1000, "a delivery");

    clock.set(T0 + 2000);
    await world.attach(ticketId, startThread);
    assert.equal((await viewOf(world, ticketId)).updatedAt, T0 + 2000, "an Attached Thread");

    clock.set(T0 + 3000);
    await pivot.core.report({ ticketId, state: "ready", text: "all done" });
    world.release();
    await world.telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the Ticket to end and seal");
    view = await viewOf(world, ticketId);
    assert.equal(view.stage, "completed");
    assert.equal(view.outcome?.endedAt, T0 + 3000);
    assert.equal(view.updatedAt, T0 + 3000, "the outcome");
    assert.equal(view.startedAt, T0);
    const endedSummary = (await ticketsOf(pivot)).items[0]?.latestReport;
    assert.deepEqual(endedSummary, { state: "ready", text: "all done", receivedAt: T0 + 3000, seq: 2 }, "an ended Ticket's outcome is its newest Report");
    // The ending Report's entry may still be queued for Main when the period seals: wait for it, as a reader of both must.
    await world.telemetry.waitFor(async () => (await reportEntry())?.report?.seq === endedSummary?.seq, "the ending Report's Main entry");
    assert.equal((await reportEntry())?.report?.receivedAt, endedSummary?.receivedAt, "the ended view keeps the time the Report was accepted, not the period's seal time");
  });
});

test("RT8b: a Stopped Ticket keeps the newest time it still knows (its Attached Thread), not a time of its own", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const { pivot, clock } = world;
    clock.set(T0);
    const { ticketId, startThread } = await world.ticket("To be stopped", "working");
    clock.set(T0 + 1000);
    await world.attach(ticketId, startThread);
    clock.set(T0 + 2000);
    await pivot.core.stop({ ticketId });
    const view = await viewOf(world, ticketId);
    assert.equal(view.status, "stopped");
    assert.equal(view.startedAt, T0);
    assert.equal(view.updatedAt, T0 + 1000);
  });
});

test("RT9: a Resume keeps the id, brings the status back and advances updatedAt and assignments", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const { pivot, clock, telemetry } = world;
    clock.set(T0);
    const { ticketId, startThread } = await world.ticket("Resume me", "resumable");
    const before = await viewOf(world, ticketId);
    assert.equal(before.status, "completed");
    assert.equal(before.assignments, 1);

    clock.set(T0 + 5000);
    const trigger = await world.pivot.messenger.emit({ text: "one more thing", inThread: threadKey(startThread), addressed: true });
    const resumed = await pivot.core.deliver({ ticketId, source: SOURCE, triggerId: trigger.triggerId });
    assert.deepEqual(resumed, { result: "resumed", ticketId, attached: false });
    await telemetry.waitFor(async () => (await viewOf(world, ticketId)).assignments === 2, "the second Assignment");

    const after = await viewOf(world, ticketId);
    assert.equal(after.ticketId, ticketId);
    assert.equal(after.status, "working");
    assert.equal(after.stage, "open");
    assert.ok(after.updatedAt > before.updatedAt, "updatedAt advanced");
    assert.equal(after.updatedAt, T0 + 5000);
    assert.equal(after.startedAt, before.startedAt);
    const page = await ticketsOf(pivot);
    assert.equal(page.total, 1, "still one Ticket");
    world.release();
  });
});

test("RT10: reading has no side effect", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const { pivot, main } = world;
    await world.ticket("quiet one", "completed");
    await world.ticket("quiet two", "attention");
    const receipts = await pivot.probe.pendingReceipts();
    const transcript = main.calls.length;

    const first = await ticketsOf(pivot, { where: { text: "quiet" } });
    const second = await ticketsOf(pivot, { where: { text: "quiet" } });
    assert.deepEqual(second, first);
    assert.deepEqual(await pivot.core.read({ kind: "health" }), await pivot.core.read({ kind: "health" }));

    await pivot.probe.mainIdle();
    assert.deepEqual(await pivot.probe.pendingReceipts(), receipts);
    assert.equal(main.calls.length, transcript, "Main received nothing");
  });
});

test("RT11: 120 Tickets: a text search and a thread search return the right ids", LONG, async () => {
  await withReads({}, async (world) => {
    const { pivot } = world;
    const wanted = new Map<string, { ticketId: string; startThread: string }>();
    for (let index = 0; index < 120; index++) {
      const brief = index % 40 === 7 ? `bulk ${index} needle${index}` : `bulk ${index}`;
      world.kinds.set(brief, "working");
      const trigger = await pivot.messenger.emit({ text: `start ${brief}`, addressed: false });
      const { ticketId, startThread } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief });
      if (index % 40 === 7) wanted.set(brief, { ticketId, startThread });
    }
    const all = await ticketsOf(pivot, { limit: 25 });
    assert.equal(all.total, 120);
    assert.equal(all.counts.working, 120);

    const needles = await ticketsOf(pivot, { where: { text: "needle" } });
    assert.deepEqual(sorted(idsOf(needles)), sorted([...wanted.values()].map((entry) => entry.ticketId)));
    const one = [...wanted.values()][1]!;
    assert.deepEqual(idsOf(await ticketsOf(pivot, { where: { threadKey: threadKey(one.startThread) } })), [one.ticketId]);
    world.release();
  });
});

test("RT3b: a question text is searchable only while it is open", TEST_OPTIONS, async () => {
  await withReads({}, async (world) => {
    const asking = (await world.ticket("Asking ticket", "attention")).ticketId;
    assert.deepEqual(idsOf(await ticketsOf(world.pivot, { where: { text: QUESTION.slice(0, 8) } })), [asking]);
    await world.pivot.core.report({ ticketId: asking, state: "progress", text: "never mind", withdraw: [(await viewOf(world, asking)).questions[0]!.id] });
    assert.deepEqual(idsOf(await ticketsOf(world.pivot, { where: { text: "limit to after" } })), []);
  });
});
