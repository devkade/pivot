import assert from "node:assert/strict";
import { test } from "node:test";
import { THREAD_NAME_MAX, threadNameOf } from "../src/thread-name.ts";

test("a title that already fits is the thread name as it was written, in any language", () => {
  assert.equal(threadNameOf("디스코드 스레드 제목"), "디스코드 스레드 제목", "Korean is kept, not translated or transliterated");
  assert.equal(threadNameOf("Café déjà vu"), "Café déjà vu", "accents stay, unlike the ticket slug");
  assert.equal(threadNameOf("  Fix   the   bug  "), "Fix the bug", "whitespace collapses, the words are the same");
  assert.equal(threadNameOf("첫 줄\n둘째 줄"), "첫 줄 둘째 줄", "a break inside a title is one name, not two");
});

test("a title with nothing in it still names the thread", () => {
  assert.equal(threadNameOf(""), "Pivot");
  assert.equal(threadNameOf(" \n\t "), "Pivot");
});

test("a long Korean title is cut to Discord's limit, and the cut keeps whole syllables", () => {
  const name = threadNameOf("스레드 제목 ".repeat(40));
  assert.equal(name.length, THREAD_NAME_MAX);
  assert.ok(name.startsWith("스레드 제목 스레드"));
  assert.equal(name, name.trimEnd(), "the cut does not leave a dangling space");
});

test("a long title of emoji is cut between characters, never inside one: Discord refuses half a surrogate pair", () => {
  const name = threadNameOf("🎫".repeat(80));
  assert.equal(name.length, THREAD_NAME_MAX, "the cut is at the limit");
  assert.equal(name, "🎫".repeat(50), "50 whole emoji, each two UTF-16 units");
  assert.ok(!/\p{Cs}/u.test(name), "no lone surrogate: each pair is whole");
});

test("a title cut from mixed text keeps the last character that fits whole and drops the rest", () => {
  const name = threadNameOf(`${"a".repeat(THREAD_NAME_MAX - 1)}🎫 rest`);
  assert.equal(name.length, THREAD_NAME_MAX - 1, "the emoji would not fit without passing the limit");
  assert.equal(name, "a".repeat(THREAD_NAME_MAX - 1));
});
