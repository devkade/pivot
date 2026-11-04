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

describe("receipt-pending", () => {
  it("T7 only an old pending acknowledgement raises", async () => {
    const r = rig();
    const pendingMs = 900_000;
    for (const id of ["P", "S", "R"]) addTicket(r, ticket(id));
    const old = r.clock.now() - 2 * HOUR;
    r.reader.receipts.set("ack:P", { messageId: "ack:P", threadKey: "discord:rt-P", status: "pending", attempts: 8, updatedAt: old });
    r.reader.receipts.set("ack:S", { messageId: "ack:S", threadKey: "discord:rt-S", status: "sent", attempts: 1, updatedAt: old });
    r.reader.threads.add("discord:rt-P");
    r.reader.threads.add("discord:rt-S");
    r.reader.threads.add("discord:rt-R");
    const { wd } = await r.start();
    await wd.tick();
    r.clock.advance(pendingMs);
    r.reader.receipts.set("ack:R", { messageId: "ack:R", threadKey: "discord:rt-R", status: "pending", attempts: 2, updatedAt: r.clock.now() - MIN });
    await wd.tick();
    assert.equal(r.rx.accepted.length, 1);
    const t = r.rx.accepted[0]!;
    assert.equal(t.triggerId, `receipt:ack:P:${old}`);
    assert.deepEqual(t.threadKeys, ["discord:rt-P"]);
    const f = noticeFields(t.text);
    assert.equal(f.message, "ack:P");
    assert.equal(f.ticket, "P");
  });
});
