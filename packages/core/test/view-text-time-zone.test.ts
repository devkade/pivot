import assert from "node:assert/strict";
import { test } from "node:test";
import { formatHealth, isoOf } from "../src/view-text.ts";

const INSTANT = Date.UTC(2026, 10, 10, 2, 26, 47);
const entries = [{ key: "chat/connection", status: "ok", updatedAt: INSTANT }] as const;

test("read text with no zone is byte for byte the UTC text it always was", () => {
  assert.equal(isoOf(INSTANT), new Date(INSTANT).toISOString());
  assert.equal(formatHealth(entries, INSTANT), formatHealth(entries, INSTANT, "UTC"));
  assert.match(formatHealth(entries, INSTANT), /asof 2026-11-10T02:26:47\.000Z/);
});

test("read text in a named zone shows that zone's wall clock and offset", () => {
  const text = formatHealth(entries, INSTANT, "Asia/Seoul");
  assert.match(text, /asof 2026-11-10T11:26:47\.000\+09:00/);
  assert.match(text, /updated=2026-11-10T11:26:47\.000\+09:00/);
});
