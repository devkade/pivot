// The ack regex and id-extraction snippet documented in SKILL.md's "Drive" recipe, run offline against real ack
// text, so a future slug format change is caught here instead of burning a live Discord run's timeout.
import assert from "node:assert/strict";
import { test } from "node:test";

const ACK_REGEX = /^On it: .+ \(ticket (?:[a-z0-9-]+-)?[0-9a-f]{16}\)$/;
const ID_REGEX = /\(ticket (?:[a-z0-9-]+-)?([0-9a-f]{16})\)/;

test("ack regex matches a slugged id", () => {
  const ack = "On it: Write hello.txt containing hi and tell me when done. (ticket write-hello-625c2f9330818bfc)";
  assert.equal(ACK_REGEX.test(ack), true);
  assert.equal(ack.match(ID_REGEX)?.[1], "625c2f9330818bfc");
});

test("ack regex matches a bare id", () => {
  const ack = "On it: Do the thing (ticket 0123456789abcdef)";
  assert.equal(ACK_REGEX.test(ack), true);
  assert.equal(ack.match(ID_REGEX)?.[1], "0123456789abcdef");
});

test("ack regex rejects a title without a ticket id", () => {
  assert.equal(ACK_REGEX.test("On it: Write hello.txt containing hi"), false);
});
