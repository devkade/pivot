// What the page says about its link to Pivot, the Health board and the Ticket list (#148): a word for each state, the
// time it rests on, and the raw error only as a detail.

import assert from "node:assert/strict";
import { test } from "node:test";
import { answerWords, connectionWords, healthSummary, listWords, UNREACHABLE_AFTER } from "../src/server/static/state/status.js";

// A fixed afternoon, and an event a few minutes before it, on the machine's own clock.
const NOW = new Date(2026, 11, 2, 15, 30).getTime();
const AT = new Date(2026, 11, 2, 15, 27).getTime();

test("the connection is live, then reconnecting, then cannot reach Pivot with a Retry, each down state naming the last event", () => {
  const down = { connected: false, lastEventAt: AT, detail: "Failed to fetch" };
  assert.deepEqual(connectionWords({ connected: true, failures: 0, lastEventAt: AT, detail: undefined }, NOW), { state: "live", label: "연결됨", detail: undefined, retry: false });
  assert.deepEqual(connectionWords({ ...down, failures: 1 }, NOW), { state: "reconnecting", label: "다시 연결하는 중 \u00b7 마지막 수신 15:27", detail: "Failed to fetch", retry: false });
  assert.deepEqual(connectionWords({ ...down, failures: UNREACHABLE_AFTER - 1 }, NOW).state, "reconnecting");
  assert.deepEqual(connectionWords({ ...down, failures: UNREACHABLE_AFTER }, NOW), { state: "unreachable", label: "Pivot에 연결할 수 없습니다 \u00b7 마지막 수신 15:27", detail: "Failed to fetch", retry: true });
  assert.equal(connectionWords({ ...down, failures: 1, lastEventAt: undefined }, NOW).label, "다시 연결하는 중", "never heard from: no time to name");
});

test("the raw error never reaches the label", () => {
  for (const failures of [1, UNREACHABLE_AFTER]) {
    assert.doesNotMatch(connectionWords({ connected: false, failures, lastEventAt: AT, detail: "TypeError: Failed to fetch" }, NOW).label, /Failed to fetch/);
  }
});

const entry = (key: string, status: string, detail = "") => ({ key, status, detail, updatedAt: AT });

test("the Health board is one line: all ok, how many need attention, or no entries; the entries not ok come first", () => {
  const ok = [entry("core/a", "ok"), entry("core/b", "ok"), entry("core/c", "ok")];
  assert.deepEqual(healthSummary({ entries: ok, failed: false, readAt: AT }, NOW), { label: "점검 3개 모두 정상", attention: false, entries: ok });
  const mixed = [entry("core/a", "ok"), entry("receipt/r-1234", "degraded", "pending for 2h"), entry("core/b", "ok"), entry("core/c", "down")];
  const summary = healthSummary({ entries: mixed, failed: false, readAt: AT }, NOW);
  assert.equal(summary.label, "점검 4개 중 2개 주의 필요");
  assert.equal(summary.attention, true);
  assert.deepEqual(summary.entries.map((each) => each.key), ["receipt/r-1234", "core/c", "core/a", "core/b"]);
  assert.deepEqual(healthSummary({ entries: [], failed: false, readAt: AT }, NOW), { label: "점검 항목 없음", attention: false, entries: [] });
});

test("a failed read after a good one keeps the last state and says when it was read; before any, it says the read failed", () => {
  const ok = [entry("core/a", "ok")];
  const stale = healthSummary({ entries: ok, failed: true, readAt: AT }, NOW);
  assert.equal(stale.label, "점검 1개 모두 정상 \u00b7 15:27에 읽은 상태");
  assert.deepEqual(stale.entries, ok, "the entries stay");
  assert.equal(healthSummary({ entries: undefined, failed: true, readAt: undefined }, NOW).label, "Health board를 불러오지 못했습니다");
  assert.equal(healthSummary({ entries: undefined, failed: false, readAt: undefined }, NOW).label, "", "nothing read yet: nothing to say");
});

test("the Ticket list says it is stale only when its latest read failed, with the time of the list it shows", () => {
  assert.equal(listWords({ failed: false, readAt: AT }, NOW), undefined);
  assert.equal(listWords({ failed: true, readAt: AT }, NOW), "목록을 새로 읽지 못했습니다 \u00b7 15:27에 읽은 목록");
  assert.equal(listWords({ failed: true, readAt: undefined }, NOW), "목록을 읽지 못했습니다");
});

test("finished answers are said by whose they are and each one's first line, cut at whole characters, one line a batch", () => {
  assert.equal(answerWords("Main", ["\n  The build passes now.\nDetails follow."]), "Main 답변: The build passes now.");
  assert.equal(answerWords("Fix the build", ["가".repeat(150)]), `Fix the build 답변: ${"가".repeat(139)}\u2026`);
  assert.equal(answerWords("Main", ["First answer.", "  ", "Second answer.\nMore."]), "Main 답변 2개: First answer. \u00b7 Second answer.", "an empty step is not an answer");
  assert.equal(answerWords("Main", ["", " \n "]), undefined);
});
