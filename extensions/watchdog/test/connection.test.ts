import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HOUR, MIN, noticeFields, rig } from "./helpers.ts";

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
