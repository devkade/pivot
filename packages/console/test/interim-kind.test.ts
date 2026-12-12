import assert from "node:assert/strict";
import { test } from "node:test";
import { reportKind, reportKindWord } from "../src/state/model.ts";

test("stored progress, heartbeat and note reports share the interim badge, but questions still win", () => {
  for (const facts of [{ state: "progress" }, { state: "progress", note: true }]) {
    assert.equal(reportKind(facts), "progress");
    assert.equal(reportKindWord(reportKind(facts)), "중간 보고");
    assert.equal(reportKind({ ...facts, question: true }), "question");
  }
  assert.equal(reportKindWord(reportKind({ state: "ready" })), "완료");
  assert.equal(reportKindWord(reportKind({ state: "blocked" })), "승인 대기");
});
