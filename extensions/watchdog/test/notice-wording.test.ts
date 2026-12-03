import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { noticeText } from "../src/notice.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

// The sentence in prompts/notice-action.md tells Main what to do with a notice. A change to it must change
// these pins in the same commit.
test("the notices are exactly the pinned wording", () => {
  const now = 10_000_000;
  const stalled = { kind: "stalled-ticket", ticketId: "abc", base: 1_000_000, messageId: "m", fields: { lastReportState: "progress", lastReportText: "still going" } };
  const connection = { kind: "connection", base: 2_000_000, fields: { entry: "discord", status: "down", detail: "closed" } };
  const silent = { kind: "ticket-silent", ticketId: "abc", base: 3_000_000, fields: { thread: "discord:t-abc", silent: "since open" } };
  assert.equal(sha(noticeText(stalled as never, now)), "56f65752a305d57393cbc919bb4077927cc2e7b5de9a0c942874a91b67de7cb1");
  assert.equal(sha(noticeText(connection as never, now)), "39ddcb977cab697f8fd08e44ccc7f8c36e9188a556a34f533210410c7c3dc04c");
  assert.equal(sha(noticeText(silent as never, now)), "3fe0f724f469cad9dff49b1a3561b6c5a07f512dc5b2a7684a5dca1e24134b5c");
});

test("with a zone configured, only the `since:` line moves to that wall clock; the epoch instant and the sentence stay", () => {
  const finding = { kind: "connection", base: Date.parse("2026-11-10T02:26:47Z"), fields: { entry: "discord", status: "down", detail: "closed" } };
  const utc = noticeText(finding as never, Date.parse("2026-11-10T02:30:00Z"));
  const kst = noticeText(finding as never, Date.parse("2026-11-10T02:30:00Z"), "Asia/Seoul");
  assert.match(utc, /^since: 2026-11-10T02:26:47\.000Z$/m, "the default is the ISO 8601 UTC the pin above fixed");
  assert.match(kst, /^since: 2026-11-10T11:26:47\.000\+09:00$/m);
  assert.equal(kst.replace(/^since: .*$/m, ""), utc.replace(/^since: .*$/m, ""), "every other line is byte for byte the same");
  assert.equal(Date.parse(/^since: (\S+)$/m.exec(kst)![1]!), Date.parse(/^since: (\S+)$/m.exec(utc)![1]!), "one instant, two clocks");
});
