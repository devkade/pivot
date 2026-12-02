import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addTicket, HOUR, MIN, noticeFields, rig, ticket } from "./helpers.ts";

const DOWN = 120_000;
const NOTIFY = "discord:chan";

describe("connection", () => {
  it("T6 one notice per outage on notifyThread; catch-up never raises", async () => {
    const r = rig();
    r.reader.threads.add(NOTIFY);
    const t0 = r.clock.now();
    r.reader.board = [
      { key: "discord/connection", status: "down", detail: "gateway closed", updatedAt: t0 },
      { key: "discord/catch-up", status: "degraded", updatedAt: t0 - HOUR },
    ];
    const { wd } = await r.start({ notifyThread: NOTIFY });
    r.clock.advance(DOWN - 1);
    await wd.tick();
    assert.equal(r.rx.accepted.length, 0);
    r.clock.advance(1);
    await wd.tick();
    assert.equal(r.rx.accepted.length, 1);
    const first = r.rx.accepted[0]!;
    assert.equal(first.triggerId, `health:discord/connection:down:${t0}`);
    assert.deepEqual(first.threadKeys, [NOTIFY]);
    assert.equal(noticeFields(first.text).entry, "discord/connection down gateway closed");

    r.reader.board[0] = { key: "discord/connection", status: "ok", updatedAt: r.clock.now() };
    r.clock.advance(10 * MIN);
    await wd.tick();
    assert.equal(r.rx.accepted.length, 1);

    const t2 = r.clock.now();
    r.reader.board[0] = { key: "discord/connection", status: "down", updatedAt: t2 };
    r.clock.advance(DOWN);
    await wd.tick();
    assert.deepEqual(r.rx.accepted.map((t) => t.triggerId), [first.triggerId, `health:discord/connection:down:${t2}`]);
    assert.ok(r.rx.accepted.every((t) => !t.triggerId.includes("catch-up")));
  });

  it("T6 without notifyThread it skips and raises nothing", async () => {
    const r = rig();
    r.reader.board = [{ key: "discord/connection", status: "down", updatedAt: r.clock.now() }];
    const { wd } = await r.start();
    r.clock.advance(DOWN);
    await wd.tick();
    assert.equal(r.receiveCalls(), 0);
    assert.ok(r.events.some((e) => e.type === "skipped-no-notify-thread"));
  });
});

describe("ticket-silent", () => {
  // A `blocked` Report is in quietReportStates, so these Tickets never also count as stalled: this suite is only about
  // whether the person ever heard that the work started.
  const quiet = { state: "blocked", text: "waiting for the person", receivedAt: 1 };

  it("T7 only a Ticket whose thread never heard anything raises, once", async () => {
    const r = rig();
    const silentMs = 900_000;
    // Q opened long ago with nothing in its thread; H opened long ago and its thread has a message; N opened just now.
    const old = r.clock.now() - 2 * HOUR;
    for (const id of ["Q", "H", "N"]) addTicket(r, ticket(id, { startedAt: old, latestReport: quiet }), { silent: id !== "H" });
    const { wd } = await r.start();
    await wd.tick();
    r.clock.advance(silentMs);
    // N is created inside the window, so it has not been silent long enough yet.
    const fresh = r.reader.tickets.find((t) => t.ticketId === "N")!;
    r.reader.tickets[r.reader.tickets.indexOf(fresh)] = { ...fresh, openingAt: r.clock.now() };
    await wd.tick();
    assert.deepEqual(r.rx.accepted.map((t) => t.raw.kind), ["ticket-silent"], "only the Ticket whose thread is empty and old raises");
    const t = r.rx.accepted[0]!;
    assert.equal(t.triggerId, `silent:Q:${old}`);
    assert.deepEqual(t.threadKeys, ["discord:t-Q"]);
    const f = noticeFields(t.text);
    assert.equal(f.kind, "ticket-silent");
    assert.equal(f.ticket, "Q");
    assert.equal(f.thread, "discord:t-Q since open");

    // The same silence does not raise a second time.
    await wd.tick();
    assert.equal(r.rx.accepted.filter((x) => x.raw.kind === "ticket-silent").length, 1);
  });

  it("T7b a Ticket whose thread gets its first message stops raising", async () => {
    const r = rig();
    const old = r.clock.now() - 2 * HOUR;
    addTicket(r, ticket("S", { startedAt: old, latestReport: quiet }), { silent: true });
    const { wd } = await r.start();
    r.clock.advance(900_000);
    // Main's own reply landed: the Thread has heard from someone, so nothing is missing.
    r.reader.lastPost.set("discord:t-S", { order: "1", postedAt: r.clock.now() - MIN });
    await wd.tick();
    assert.equal(r.rx.accepted.length, 0);
  });

  it("only a post ordered after opening counts when both share a timestamp", async () => {
    const r = rig();
    const at = r.clock.now();
    for (const [id, order] of [["A", "9"], ["B", "10"]] as const) {
      const t = addTicket(r, ticket(id, { startedAt: at, openingAfter: "9", latestReport: quiet }), { silent: true });
      r.reader.lastPost.set(t.startThread, { order, postedAt: at });
    }
    const { wd } = await r.start();
    r.clock.advance(900_000);
    await wd.tick();
    assert.deepEqual(r.rx.accepted.map((trigger) => trigger.triggerId), [`silent:A:${at}`]);
  });

  it("a confirmed fallback settles only its own Ticket when post order is unknown", async () => {
    const r = rig();
    const at = r.clock.now();
    const { openingAfter: _unknown, ...pending } = ticket("P", { startedAt: at, latestReport: quiet });
    addTicket(r, pending, { silent: true });
    r.reader.tickets.push({ ...pending, ticketId: "S", openingFallbackSent: true });
    const { wd } = await r.start();
    r.clock.advance(900_000);
    await wd.tick();
    assert.deepEqual(r.rx.accepted.map((trigger) => trigger.triggerId), [`silent:P:${at}`]);
  });

  it("T7c a Ticket without a tracked messenger opening never raises silence", async () => {
    const r = rig();
    const old = r.clock.now() - 2 * HOUR;
    const { openingAt: _untracked, ...untracked } = ticket("U", { startedAt: old, latestReport: quiet });
    addTicket(r, untracked, { silent: true });
    const { wd } = await r.start();
    r.clock.advance(900_000);
    await wd.tick();
    assert.deepEqual(r.rx.accepted, []);
  });
});
