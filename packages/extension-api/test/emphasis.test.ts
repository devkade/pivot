import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EMPHASIS_LEVEL_LABELS, EMPHASIS_LEVELS,
  emphasisMarker, leadingEmphasisMarker, parseEmphasisMarker, REPORT_EMPHASIS, reportEmphasisLanguage, statusEmphasis, statusEmphasisPrefix,
} from "../src/emphasis.ts";

test("a marker body names a declared word, a leveled word in any language, or the same with its plain label", () => {
  assert.deepEqual(parseEmphasisMarker("Needs you"), { kind: "word", word: "Needs you" });
  assert.deepEqual(parseEmphasisMarker("완료"), { kind: "word", word: "완료" });
  assert.deepEqual(parseEmphasisMarker("ok:完了"), { kind: "level", level: "ok", label: "完了" });
  assert.deepEqual(parseEmphasisMarker("attention:미검증|검증 범위"), { kind: "level", level: "attention", label: "미검증", plain: "검증 범위" });
  assert.deepEqual(parseEmphasisMarker("ok:完了|"), { kind: "level", level: "ok", label: "完了", plain: "" });
  for (const bad of ["", "unknown:完了", "ok:", "ok: 完了", "ok:完了 ", "attention:미검증| 검증", "attention:미검증|두  칸", "attention:미검증|검증 범위|x"]) {
    assert.equal(parseEmphasisMarker(bad), undefined, bad);
  }
});

test("every emphasis level has one plain Korean label", () => {
  assert.deepEqual(Object.keys(EMPHASIS_LEVEL_LABELS).sort(), [...EMPHASIS_LEVELS].sort());
  assert.deepEqual(EMPHASIS_LEVEL_LABELS, { fail: "실패", attention: "주의", ok: "성공", consequence: "영향", work: "작업", ownership: "소유", context: "맥락" });
});

test("Pivot's structured facts name their level and both listed words", () => {
  assert.equal(emphasisMarker(REPORT_EMPHASIS.limits, "ko", "검증 범위"), "{{attention:미검증|검증 범위}}");
  assert.equal(emphasisMarker(REPORT_EMPHASIS.decision, "en", "Decision"), "{{attention:Decision|Decision}}");
  assert.equal(emphasisMarker(REPORT_EMPHASIS.observation, "ko", ""), "{{ok:직접 확인|}}");
  assert.equal(emphasisMarker(REPORT_EMPHASIS.verification, "en", "확인되지 않음"), "{{attention:Unverified|확인되지 않음}}");
  assert.deepEqual(statusEmphasis("ready"), { level: "ok", word: { ko: "완료", en: "Done" } });
  assert.equal(statusEmphasis("unknown-state"), undefined);
});

test("a status marker leads only a lead that does not already emphasize its own state", () => {
  assert.equal(statusEmphasisPrefix("ready", "이제 보고 내용을 바로 읽을 수 있습니다."), "{{ok:완료|}} ");
  assert.equal(statusEmphasisPrefix("ready", "The report can be read now."), "{{ok:Done|}} ");
  assert.equal(statusEmphasisPrefix("ready", "{{완료}} 보고를 바로 읽을 수 있습니다."), "");
  assert.equal(statusEmphasisPrefix("ready", "{{Done}} The report can be read now."), "");
  assert.equal(statusEmphasisPrefix("ready", "{{ok:完了}} ビルドが通りました。"), "");
  assert.equal(statusEmphasisPrefix("ready", "{{attention:미검증}} 다음 판단"), "{{ok:완료|}} ", "another fact's marker is not the status");
  assert.equal(statusEmphasisPrefix("ready", "{{구현}} 보고를 읽을 수 있습니다."), "{{ok:완료|}} ", "a work kind does not replace the status");
  assert.equal(statusEmphasisPrefix("idle", "no work"), "{{attention:Waiting|}} ");
  assert.equal(statusEmphasisPrefix("ready", "text", "ko"), "{{ok:완료|}} ");
  assert.equal(statusEmphasisPrefix("dropped", "그만둠"), "{{attention:건너뜀|}} ");
  assert.equal(statusEmphasisPrefix("unknown-state", "text"), "");
  assert.equal(statusEmphasisPrefix("ready", "이제 보고 {{완료}} 입니다."), "{{ok:완료|}} ", "a mid-line marker moves to its own line, so the status leads the Report");
  assert.equal(statusEmphasisPrefix("ready", "{{구현}} {{완료}} 보고"), "", "a leading marker group that names the state carries it");
  assert.equal(statusEmphasisPrefix("ready", "{{구현}} {{직접 확인}} 보고"), "{{ok:완료|}} ", "a leading group without the state still gets its status marker");
  assert.deepEqual(leadingEmphasisMarker("  {{ok:完了}} text"), { raw: "{{ok:完了}}", body: "ok:完了" });
  assert.deepEqual(leadingEmphasisMarker("text {{ok:完了}}"), undefined);
  assert.equal(reportEmphasisLanguage("한국어 보고"), "ko");
  assert.equal(reportEmphasisLanguage("English report"), "en");
});
