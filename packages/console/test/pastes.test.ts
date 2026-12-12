// A paste too long for the field: when it is kept aside, what its chip says, and what the message becomes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PASTE_CHARS_MAX, PASTE_LINES_MAX, pasteLabel, tooLongToPaste, withPastes } from "../src/state/pastes.ts";

const paste = (text: string) => ({ id: `id-${text.length}`, text, chars: text.length });

test("a paste within the field's measure goes into the field as it always did", () => {
  assert.equal(tooLongToPaste("짧은 한 줄"), false);
  assert.equal(tooLongToPaste("a".repeat(PASTE_CHARS_MAX)), false, "exactly the limit still fits");
  assert.equal(tooLongToPaste(Array.from({ length: PASTE_LINES_MAX }, () => "줄").join("\n")), false, "and so do exactly the lines");
});

test("a paste over it is kept aside, by characters or by lines", () => {
  assert.equal(tooLongToPaste("a".repeat(PASTE_CHARS_MAX + 1)), true);
  assert.equal(tooLongToPaste(Array.from({ length: PASTE_LINES_MAX + 1 }, () => "줄").join("\n")), true, "a stack trace is long in lines before it is long in characters");
});

test("the chip says what it holds, in the person's own numbers", () => {
  assert.equal(pasteLabel(paste("x".repeat(1_800))), "붙여넣은 텍스트 \u00b7 1,800자");
  assert.equal(pasteLabel(paste("x")), "붙여넣은 텍스트 \u00b7 1자");
});

test("the message is what the person wrote, then what they pasted, each after a blank line", () => {
  assert.equal(withPastes("로그 봐줘", [paste("line one\nline two")]), "로그 봐줘\n\nline one\nline two");
  assert.equal(withPastes("", [paste("only pasted")]), "only pasted", "a message that is only a paste has no blank line in front of it");
  assert.equal(withPastes("로그 봐줘", []), "로그 봐줘", "no pastes, no change");
  assert.equal(withPastes("", []), "", "and nothing to send is still nothing");
  assert.equal(withPastes("first", [paste("a"), paste("b")]), "first\n\na\n\nb", "two pastes keep their order");
});
