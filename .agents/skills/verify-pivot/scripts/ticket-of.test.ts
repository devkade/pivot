// The Ticket id comes from `status` by the thread it started in, never from words Pivot posts. Synthetic status text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ticketOf } from "./ticket-of.ts";

const STATUS = [
  "open tickets (2):",
  '  write-hello-abcdef0123456789  open/working  "Write hello.txt containing hi"',
  "    start discord:111; attached none; assignments 1; updated 2026-01-01T00:00:00.000Z",
  '  0123456789abcdef  open/working  "한국어 제목"',
  "    start discord:222; attached none; assignments 1; updated 2026-01-01T00:00:00.000Z",
].join("\n");

test("a slugged id is read from the line above its start thread", () => {
  assert.equal(ticketOf(STATUS, "111"), "abcdef0123456789");
});

test("a bare id (a title with no English slug) is read the same way", () => {
  assert.equal(ticketOf(STATUS, "222"), "0123456789abcdef");
});

test("a thread no Ticket started in has no id, and a prefix of a thread id does not match", () => {
  assert.equal(ticketOf(STATUS, "333"), undefined);
  assert.equal(ticketOf(STATUS, "11"), undefined);
});
