import assert from "node:assert/strict";
import { test } from "node:test";
import { displayIdOf, SLUG_MAX, SLUG_WORDS_MAX, slugFor, slugOf, slugOfTicket, ticketIdFrom } from "../src/slug.ts";

const ID = "f672de30a9f95887";

test("the slug is lowercase ASCII kebab-case: punctuation becomes a dash, dashes collapse, ends are trimmed", () => {
  assert.equal(slugOf("Ideate operations watchdog"), "ideate-operations");
  assert.equal(slugOf("NEW: Draft the annual plan"), "new-draft");
  assert.equal(slugOf("Fix  the --  double   spaces"), "fix-double");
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

test("a title with no Latin letters gives an empty slug: Hangul, Chinese, emoji, or nothing at all", () => {
  assert.equal(slugOf("스레드 제목 정리"), "");
  assert.equal(slugOf("中文标题"), "");
  assert.equal(slugOf("🎫🚀"), "");
  assert.equal(slugOf(""), "");
  // The fallback is the bare id, never a guess at a transliteration: `displayIdOf` below shows it.
  assert.equal(displayIdOf(ID, slugOf("🎫🚀")), ID);
});

test("a slug is never longer than SLUG_MAX and never ends in a dash, so a display id stays short", () => {
  const long = `${"a".repeat(SLUG_MAX)}-tail`;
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

test("the slug is the words that name the work, not the first two words as typed", () => {
  // Articles, prepositions and politeness name nothing, so they never spend one of the two words.
  assert.equal(slugOf("Fix the bug in the login form"), "fix-bug");
  assert.equal(slugOf("Please can you add an export button"), "add-export");
  assert.equal(slugOf("NEW: Draft the annual plan"), "new-draft", "what a title keeps, it keeps");
  assert.equal(SLUG_WORDS_MAX, 2, "the cap is what keeps a display id short");
});

test("a Hangul title is not romanized: an id says nothing rather than `seuredeu-jemok`", () => {
  assert.equal(slugOf("스레드 제목 정리"), "");
  assert.equal(slugOf("정리해줘"), "");
  assert.equal(slugOf("Fix 로그인 버그"), "fix", "the Latin word is kept, the Hangul beside it is dropped");
  assert.equal(displayIdOf(ID, slugOf("스레드 제목 정리")), ID);
});

test("the slug comes from the English name Main passes, so a Korean title gets an English id", () => {
  const title = "스레드 제목 정리";
  assert.equal(slugFor(title, "thread title tidy"), "thread-title", "two keywords, the rest dropped");
  assert.equal(slugFor(title, "Tidy the thread titles!"), "tidy-thread", "filler words do not spend a word of the slug");
  assert.equal(displayIdOf(ID, slugFor(title, "thread title")), `thread-title-${ID}`);
  assert.equal(slugFor("Fix the checkout", "fix checkout"), "fix-checkout");
});

test("no English name keeps today's behaviour: the title's own words, or nothing at all", () => {
  assert.equal(slugFor("Fix the checkout", undefined), "fix-checkout");
  assert.equal(slugFor("스레드 제목 정리", undefined), "", "a Korean title alone leaves the bare id");
  assert.equal(slugFor("스레드 제목 정리", ""), "");
  assert.equal(slugFor("스레드 제목 정리", "한국어"), "", "an untranslated slug is not parsed for Latin letters to keep");
  assert.equal(slugFor("Fix the checkout", "한국어"), "fix-checkout", "and it never costs the id the title would have given");
});

test("a long slug is still capped, so a display id never outgrows its shape", () => {
  const slug = slugOf("가".repeat(60));
  assert.ok(slug.length <= SLUG_MAX, slug);
  assert.ok(!slug.endsWith("-"));
  assert.ok(displayIdOf(ID, slugOf("가 나 다 라 마 바 사")).length <= SLUG_MAX + 1 + ID.length);
});

test("a record written before slugs were stored keeps the id it was shown then, even for a Korean brief", () => {
  // The rules changed after those records were written; their derived slug must not.
  assert.equal(slugOfTicket({ brief: "스레드 제목 정리\n\nmore" }), "");
  assert.equal(displayIdOf(ID, slugOfTicket({ brief: "스레드 제목 정리" })), ID);
  assert.equal(slugOfTicket({ brief: "Fix the login" }), "fix-the", "the old two-words-as-typed rule");
  assert.equal(slugOf("Fix the login"), "fix-login", "a Ticket created now uses the new rule");
});
