import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeHostServices, runAgentContract } from "@pivot/extension-api/testing";
import { plainEmphasis, viewRenderer } from "@pivot/extension-api/render";
import { REPORT_EMPHASIS, type EmphasisFact } from "@pivot/extension-api";
import { pivotExtension } from "../src/index.ts";

const create = () => pivotExtension.create({}, createFakeHostServices({ entryId: "emphasis" }));
runAgentContract(() => ({ extension: create().agent!, packageName: "@pivot/extension-emphasis" }), "emphasis guidance");

const core = ["Brainstorm", "Investigate", "Preview", "Implement", "Qualify", "Failed", "Blocked", "Broken", "Unsafe", "Needs you", "Decision", "Unverified", "Partial", "Skipped", "In progress", "Pending", "At risk", "Done", "Passed", "Observed", "Fixed", "Live", "Recommended", "Keep", "Costs money", "Destructive", "Irreversible", "Owned", "Shared", "Foreign", "Inferred", "New", "Changed", "Optional"];
const korean = ["브레인스토밍", "조사", "미리보기", "구현", "검증", "실패", "막힘", "고장", "위험", "확인 필요", "결정 필요", "미검증", "일부", "건너뜀", "진행 중", "보류", "리스크", "완료", "통과", "직접 확인", "고침", "가동 중", "권장", "유지", "비용 발생", "삭제 위험", "복구 불가", "직접 만듦", "공유", "남의 것", "추론", "신규", "변경됨", "선택"];
const leadIns = ["**Do:**/**조치:**", "**Next:**/**다음:**", "**Check:**/**확인:**", "**Left:**/**남은 것:**", "**Guard:**/**주의:**", "**Run:**/**실행:**", "**Unblock:**/**풀기:**", "**Undo:**/**되돌리기:**", "**See:**/**보기:**"];

test("the tool-free entry declares all 57 words and seven levels, each with one Korean word", () => {
  const { view, agent } = create();
  assert.equal(agent?.scope, "both");
  assert.equal(agent?.durable.tools?.length ?? 0, 0);
  assert.equal(view?.version, "view/1");
  const terms = view!.catalogs[0]!.terms;
  assert.equal(terms.length, 57);
  const names = new Set<string>();
  for (const term of terms) {
    assert.equal(term.aliases?.length, 1, term.key);
    const koreanWord = term.aliases![0]!;
    assert.match(koreanWord, /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} -]*$/u, koreanWord);
    for (const name of [term.key.toLowerCase().replaceAll("_", " "), koreanWord.toLowerCase()]) {
      assert.ok(!names.has(name), `duplicate word ${name}`);
      names.add(name);
    }
  }
  assert.deepEqual(terms.map(term => term.aliases![0]), [...new Set(terms.map(term => term.aliases![0]))], "every Korean word is distinct");
  const reader = viewRenderer(view!.catalogs, term => term.level);
  for (const term of terms) {
    for (const word of [term.key.toLowerCase().replaceAll("_", " "), ...(term.aliases ?? [])]) {
      assert.deepEqual(reader.prose(`{{${word}}}`), ["", term.level, ""], word);
      assert.equal(reader.draws(word), true, word);
    }
  }
  assert.equal(reader.draws("없는 말"), false);
  assert.equal(reader.draws("ok:完了"), true);
  assert.equal(reader.draws("조치:"), false);
  assert.deepEqual(reader.prose("{{Done}}{{Failed}}{{Needs you}}{{Costs money}}{{Implement}}{{Owned}}{{Inferred}}").filter(Boolean),
    ["ok", "fail", "attention", "consequence", "work", "ownership", "context"]);
  assert.deepEqual(reader.prose("{{완료}}{{실패}}{{확인 필요}}{{비용 발생}}{{구현}}{{직접 만듦}}{{추론}}").filter(Boolean),
    ["ok", "fail", "attention", "consequence", "work", "ownership", "context"]);
});

test("the guidance teaches every level, evidence, ownership and action lead-ins in both languages with declared markers only", async () => {
  const { view, agent } = create();
  const text = String(await agent!.durable.sections![0]!.render({} as never, {} as never));
  const terms = view!.catalogs[0]!.terms;
  const names = new Set(terms.flatMap(term => [term.key.replaceAll("_", " "), ...(term.aliases ?? [])]));
  for (const name of [...core, ...korean]) assert.ok(names.has(name) && text.includes(name), name);
  for (const lead of leadIns) assert.ok(text.includes(lead), lead);
  assert.match(text, /Write every marker and lead-in in the reply's language/);
  assert.match(text, /in a language without words below write \{\{level: word\}\}/);
  assert.match(text, /Pivot marks its state, observations, limits and decision itself/);
  assert.match(text, /at the start of each sentence's own line/);
  assert.match(text, /Consecutive markers that start a line stay together with single spaces before their sentence \(\{\{Done\}\} \{\{Observed\}\}\)/);
  assert.match(text, /only break before a marker group when actual prose comes before it, and never put a bullet or dash or other text before a marker/);
  for (const marker of text.matchAll(/\{\{([^}]+)\}\}/g)) assert.ok(names.has(marker[1]!) || marker[1] === "level: word", marker[1]);
});

test("Pivot's own structured Report facts read the vocabulary's level and words", () => {
  const { view } = create();
  const terms = view!.catalogs[0]!.terms;
  const facts: EmphasisFact[] = [...Object.values(REPORT_EMPHASIS.status), REPORT_EMPHASIS.observation, REPORT_EMPHASIS.verification, REPORT_EMPHASIS.limits, REPORT_EMPHASIS.decision];
  for (const fact of facts) {
    const term = terms.find((item) => item.level === fact.level && item.aliases?.[0] === fact.word.ko);
    assert.ok(term, `${fact.word.ko} at ${fact.level}`);
    assert.equal(term.key.replaceAll("_", " ").toLowerCase(), fact.word.en.toLowerCase(), fact.word.en);
  }
});

test("a leveled marker writes any language's word, and falls back to the plain label without a catalog", () => {
  const { view } = create();
  const reader = viewRenderer(view!.catalogs, term => term.level);
  assert.deepEqual(reader.prose("{{ok:完了}}{{attention:未検証}}{{work:実装}}").filter(Boolean), ["ok", "attention", "work"]);
  assert.deepEqual(reader.prose("{{attention:미검증|검증 범위}}"), ["", "attention", ""]);
  const lead = plainEmphasis("{{ok:완료|}} 오늘의 보고");
  assert.equal(lead, "오늘의 보고");
  assert.equal(plainEmphasis("**{{attention:미검증|검증 범위}}** · 남은 것은 서버 확인"), "**검증 범위** · 남은 것은 서버 확인");
  const off = viewRenderer([], term => term.level);
  assert.deepEqual(off.prose("{{attention:미검증|검증 범위}} {{ok:完了}} {{Done}}"), ["", "검증 범위", " {{ok:完了}} {{Done}}"]);
  assert.equal(off.draws("attention:미검증|검증 범위"), false, "a plain fallback label is not a drawn marker");
  assert.equal(off.draws("완료"), false);
  assert.deepEqual(reader.prose("{{attention:미검증|}} 남은 일").filter(Boolean), ["attention", " 남은 일"]);
});

test("an unknown word, a collided word and a decomposed spelling fall back or fold to the canonical meaning", () => {
  const { view } = create();
  const reader = viewRenderer(view!.catalogs, term => term.level);
  assert.deepEqual(reader.prose("{{완료}} {{없는 말}}"), ["", "ok", " {{없는 말}}"]);
  assert.deepEqual(reader.prose(`{{${"완료".normalize("NFD")}}}`), ["", "ok", ""]);
  const collided = viewRenderer([{ id: "sample", terms: [
    { key: "Done", role: "prose", level: "ok", aliases: ["완료"] },
    { key: "Keep", role: "prose", level: "ok", aliases: ["완료"] },
  ] }], term => term.level);
  assert.deepEqual(collided.prose("{{완료}}"), ["{{완료}}"]);
  assert.deepEqual(collided.prose("{{해도}}"), ["{{해도}}"]);
  const mixed = viewRenderer([{ id: "sample", terms: [
    { key: "Done", role: "prose", level: "ok", aliases: ["Keep"] },
    { key: "Keep", role: "prose", level: "ok" },
  ] }], term => term.level);
  assert.deepEqual(mixed.prose("{{Keep}} {{Done}}"), ["{{Keep}} ", "ok", ""]);
});
