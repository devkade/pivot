import assert from "node:assert/strict";
import { test } from "node:test";
import { baseLanguageOf, DEFAULT_LANGUAGE } from "../src/index.ts";

test("the person-notice language defaults to English", () => {
  assert.equal(DEFAULT_LANGUAGE, "en");
});

test("a BCP 47 tag resolves to its base language: ko, ko-KR and ko_KR all read Korean", () => {
  assert.equal(baseLanguageOf("ko"), "ko");
  assert.equal(baseLanguageOf("ko-KR"), "ko");
  assert.equal(baseLanguageOf("KO_kr"), "ko");
  assert.equal(baseLanguageOf(" en-US "), "en");
  assert.equal(baseLanguageOf("zh-Hant-TW"), "zh");
});

test("a tag with no subtag is its own base language, so an unknown value misses every line and falls back", () => {
  assert.equal(baseLanguageOf(""), "");
  assert.equal(baseLanguageOf("  "), "");
  assert.equal(baseLanguageOf("Klingon"), "klingon");
});
