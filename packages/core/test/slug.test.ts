import assert from "node:assert/strict";
import { test } from "node:test";
import { displayIdOf, SLUG_MAX, SLUG_WORDS_MAX, slugOf, slugOfTicket, ticketIdFrom } from "../src/slug.ts";

const ID = "f672de30a9f95887";

test("the slug is lowercase ASCII kebab-case: punctuation becomes a dash, dashes collapse, ends are trimmed", () => {
  assert.equal(slugOf("Ideate operations watchdog"), "ideate-operations");
  assert.equal(slugOf("NEW: Draft the annual plan"), "new-draft");
  assert.equal(slugOf("Fix  the --  double   spaces"), "fix-the");
  assert.equal(slugOf("read_ticket / find_tickets"), "read-ticket");
  assert.equal(slugOf("  padded  "), "padded");
  assert.equal(slugOf("Phase 2: ship it (v1.2)"), "phase-2");
});

test("a slug keeps at most two words: the rest of a long title is dropped, not cut mid-word", () => {
  assert.equal(SLUG_WORDS_MAX, 2);
  assert.equal(slugOf("ideate operations watchdog on the dev instance today"), "ideate-operations");
  assert.ok(slugOf("word ".repeat(40)).split("-").length <= SLUG_WORDS_MAX);
  // Two words that are each long still fit the cap; a single very long word is cut to it.
  assert.equal(slugOf("deploy production"), "deploy-production");
  assert.equal(slugOf("a".repeat(SLUG_MAX + 20)), "a".repeat(SLUG_MAX));
});

test("accents are folded, so a Latin title with diacritics keeps a readable slug", () => {
  assert.equal(slugOf("Café déjà vu naïve"), "cafe-deja");
  assert.equal(slugOf("Straße"), "strasse");
});

test("a title with no ASCII letter or digit gives an empty slug: Korean, emoji, or nothing at all", () => {
  assert.equal(slugOf("운영 감시자 티켓"), "");
  assert.equal(slugOf("🎫🚀"), "");
  assert.equal(slugOf(""), "");
  // The fallback is the bare id, never a transliteration: `displayIdOf` below shows it.
  assert.equal(displayIdOf(ID, slugOf("운영 감시자 티켓")), ID);
});

test("a slug is never longer than SLUG_MAX and never ends in a dash, so a display id stays short", () => {
  const long = "a".repeat(SLUG_MAX) + "-tail";
  assert.equal(slugOf(long), "a".repeat(SLUG_MAX));
  const words = slugOf("word ".repeat(40));
  assert.ok(words.length <= SLUG_MAX);
  assert.ok(!words.endsWith("-"));
  assert.equal(words, "word-word");
  assert.ok(displayIdOf(ID, slugOf("x ".repeat(200))).length <= SLUG_MAX + 1 + ID.length);
});

test("the display id is the slug then the id: one shape that always ends in the key", () => {
  assert.equal(displayIdOf(ID, "ideate-operations"), `ideate-operations-${ID}`);
  assert.equal(displayIdOf(ID, ""), ID, "an empty slug leaves the id alone");
  assert.equal(displayIdOf(ID, undefined), ID);
});

test("the id parses back out of what was shown: the bare id, a slug-id, or the last id in a longer slug", () => {
  assert.equal(ticketIdFrom(ID), ID);
  assert.equal(ticketIdFrom(`ideate-operations-${ID}`), ID);
  assert.equal(ticketIdFrom(`fix-${ID}-${ID}`), ID, "the last 16-hex group wins, so a title that looks like an id cannot fool it");
  assert.equal(ticketIdFrom(` ${ID} `), ID, "surrounding whitespace is not part of an id");
  assert.equal(ticketIdFrom("not-a-ticket"), "not-a-ticket", "garbage comes back unchanged, so an error can name what was given");
  assert.equal(ticketIdFrom("f672de30"), "f672de30");
  assert.equal(displayIdOf(ID, slugOf("Ideate operations watchdog")), `ideate-operations-${ID}`);
  for (const title of ["Ideate operations watchdog", "운영 감시자", "Fix: a--b!", "x ".repeat(100)]) {
    assert.equal(ticketIdFrom(displayIdOf(ID, slugOf(title))), ID, `round trip for ${JSON.stringify(title.slice(0, 20))}`);
  }
});

test("a stored slug wins over the brief; a record written before slugs existed derives one from its brief", () => {
  // `slug` is what create-ticket.ts writes once, from the title the Ticket was created with (an explicit title included).
  assert.equal(slugOfTicket({ brief: "the brief that no longer matches", slug: "the-original-name" }), "the-original-name");
  assert.equal(slugOfTicket({ brief: "the brief", slug: "" }), "", "an empty stored slug is a decision, not a gap: no title to slugify");
  // An old record has no `slug`: its own brief never changes, so the derived slug is stable too.
  const old = { brief: "Legacy ticket title\n\nmore detail" };
  assert.equal(slugOfTicket(old), "legacy-ticket");
  assert.equal(displayIdOf(ID, slugOfTicket(old)), `legacy-ticket-${ID}`);
  assert.equal(displayIdOf(ID, slugOfTicket({ brief: "제목" })), ID, "an old Korean-titled Ticket keeps the hex-only form");
});
