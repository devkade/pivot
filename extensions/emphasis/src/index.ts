// A display vocabulary and its opt-in reporting guidance for Main and Executors.
import { defineExtension, section } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition, type ViewTerm } from "@pivot/extension-api";

// Adapted from pi-emphasis (see NOTICE). Each level lists the words the guidance teaches first, then accepted synonyms.
const core = {
  fail: ["Failed", "Blocked", "Broken", "Unsafe"],
  attention: ["Needs you", "Decision", "Unverified", "Partial", "Skipped", "In progress", "Pending", "At risk"],
  ok: ["Done", "Passed", "Observed", "Fixed", "Live", "Recommended", "Keep"],
  consequence: ["Costs money", "Destructive", "Irreversible"],
  work: ["Brainstorm", "Investigate", "Preview", "Implement", "Qualify"],
  ownership: ["Owned", "Shared", "Foreign"],
  context: ["Inferred", "New", "Changed", "Optional"],
} as const;
const also = {
  fail: ["Fail", "Failing", "Error", "Rejected", "Down"],
  attention: ["Needs review", "Waiting", "Review", "Todo", "Stale", "Draft"],
  ok: ["Pass", "Ready", "Merged", "Safe", "Verified", "Shipped", "Ok", "Approved", "Complete", "Completed", "Finished", "Healthy"],
} as const;

type Level = keyof typeof core;
type CoreWord = (typeof core)[Level][number];
type AlsoWord = (typeof also)[keyof typeof also][number];
type Word = CoreWord | AlsoWord;

// A sentence keeps its meaning in the language the person wrote, so the model writes the reply's own words.
// Every canonical word has one Korean word; another language adds its table and an `aliases` entry below.
const korean: Record<Word, string> = {
  Failed: "실패", Blocked: "막힘", Broken: "고장", Unsafe: "위험",
  Fail: "실패함", Failing: "실패 중", Error: "오류", Rejected: "거부됨", Down: "중단됨",
  "Needs you": "확인 필요", Decision: "결정 필요", Unverified: "미검증", Partial: "일부", Skipped: "건너뜀",
  "In progress": "진행 중", Pending: "보류", "At risk": "리스크",
  "Needs review": "검토 필요", Waiting: "대기 중", Review: "검토", Todo: "할 일", Stale: "오래됨", Draft: "초안",
  Done: "완료", Passed: "통과", Observed: "직접 확인", Fixed: "고침", Live: "가동 중", Recommended: "권장", Keep: "유지",
  Pass: "통과함", Ready: "준비됨", Merged: "병합됨", Safe: "안전", Verified: "검증됨", Shipped: "출시됨", Ok: "좋음",
  Approved: "승인됨", Complete: "완성", Completed: "완성됨", Finished: "끝남", Healthy: "정상",
  "Costs money": "비용 발생", Destructive: "삭제 위험", Irreversible: "복구 불가",
  Brainstorm: "브레인스토밍", Investigate: "조사", Preview: "미리보기", Implement: "구현", Qualify: "검증",
  Owned: "직접 만듦", Shared: "공유", Foreign: "남의 것",
  Inferred: "추론", New: "신규", Changed: "변경됨", Optional: "선택",
};

const levels = Object.keys(core) as Level[];
const synonyms = also as Partial<Record<Level, readonly AlsoWord[]>>;
const wordsOf = (level: Level): readonly Word[] => [...core[level], ...(synonyms[level] ?? [])];
const terms = levels.flatMap(level =>
  wordsOf(level).map((word): ViewTerm => ({
    key: word.replaceAll(" ", "_"), role: "prose", level, aliases: [korean[word]],
  })),
);

// English/Korean pairs keep the guidance one line per level. Lead-ins are bold prose, not vocabulary words.
const pair = (word: Word) => `${word}/${korean[word]}`;
const pairs = (words: readonly Word[]) => words.map(pair).join(", ");
const work = `${pair("Brainstorm")} options, ${pair("Investigate")} evidence, ${pair("Preview")} or ${pair("Implement")} a working result, ${pair("Qualify")} proof`;
const otherAttention = core.attention.filter(word => word !== "Needs you" && word !== "Decision");
const guidance = `Label every reply with a work kind (${work}), then put a marker like {{Done}} ({{완료}}) or {{Needs you}} ({{확인 필요}}) at the start of each sentence's own line, with its sentence after it. Consecutive markers that start a line stay together with single spaces before their sentence ({{Done}} {{Observed}}); only break before a marker group when actual prose comes before it, and never put a bullet or dash or other text before a marker. Write every marker and lead-in in the reply's language: each English/Korean pair below names the same word; in a language without words below write {{level: word}}, level one of fail, attention, ok, consequence, work, ownership, context. Never invent a word. On a Report, Pivot marks its state, observations, limits and decision itself; mark the rest.
- ${pairs(core.fail)}: every failure or blocker. ${pair("Needs you")}: only an action the person must take; ${pair("Decision")}: only their call; ${pairs(otherAttention)}: other attention; every ask and unchecked claim gets one. ${pairs(core.ok)}: settled. ${pairs(core.consequence)}: consequence, beside the action it costs. ${pairs(core.ownership)}: what you changed outside this task is created here, also used by others, or someone else's; say who else is affected. ${pairs(core.context)}: context.
- Evidence: ${pair("Observed")} is witnessed in the real system; ${pair("Inferred")} reasoned from other signals and says what from; ${pair("Unverified")} not checked. Run a check you can run instead.
- Every failure, attention, consequence or Inferred marker gets a bold lead-in ending in a colon with the one fact needed: **Do:**/**조치:** action and unblocks; **Next:**/**다음:** Decision options, pick, meanwhile; **Check:**/**확인:** fastest check and who; **Left:**/**남은 것:** remains; **Guard:**/**주의:** risk and guard; **Run:**/**실행:** how; **Unblock:**/**풀기:** smallest; **Undo:**/**되돌리기:** loss and recovery; **See:**/**보기:** where.
- One marker per sentence or table cell; consecutive markers at the start of a line may share it with single spaces ({{Done}} {{Observed}}), with no bullet, dash or prose before them. A → sequence may label each step, a scoreboard counts on one line. Repeat ${pair("Needs you")} and ${pair("Decision")} in a long report's closing line. Keep markers out of headings, links, paths, commands, code and literal output. The sentence must read without the marker.`;

/** Adds no tools, panels, external reads or persistent state. */
export const pivotExtension = definePivotExtensionDefinition({
  contracts: { view: "view/1", agent: "agent/1" },
  settingsSchema: obj({}),
  create() {
    return {
      view: { version: "view/1", catalogs: [{ id: "pivot.emphasis.v1", terms }] },
      agent: {
        kind: "agent", scope: "both",
        durable: defineExtension({ name: "pivot.emphasis", sections: [section("emphasis", () => guidance)] }),
      },
    };
  },
});
