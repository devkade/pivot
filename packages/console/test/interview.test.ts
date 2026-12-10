// The Interview card: the questions and options the core lowered, its draft states (waiting, chosen, typed), the
// disabled submit with its reason, the failed send with retry, the answered question, and the whole-surface fallback.
import assert from "node:assert/strict";
import { createElement } from "react";
import { after, test } from "node:test";
import type { SurfaceComponent, SurfaceMessages, SurfaceValue } from "../src/state/types.ts";
import type * as InterviewModule from "../src/parts/interview.tsx";
import { closeLoader, draw, load, tagged, walk } from "./tree.ts";

const part = await load<typeof InterviewModule>("parts/interview.tsx");
after(closeLoader);

const surface = (components: readonly SurfaceComponent[], content: SurfaceValue): SurfaceMessages => [
  { version: "1.0", createSurface: { surfaceId: "interview:T1:7", catalogId: part.INTERVIEW_CATALOG } },
  { version: "1.0", updateComponents: { surfaceId: "interview:T1:7", components } },
  {
    version: "1.0",
    updateDataModel: {
      surfaceId: "interview:T1:7",
      path: "/",
      value: {
        content,
        records: { ticketId: "T1", state: "blocked", askedAt: 1, readAt: 1 },
        draft: { q7: [], "q7.2": "" },
        state: { q7: { state: "open" }, "q7.2": { state: "open" }, canSubmit: false },
      },
    },
  },
];

const content: SurfaceValue = {
  title: "Merge 전 확인",
  questions: {
    q7: {
      text: "어느 브랜치로 머지할까요?",
      options: [
        { key: "a", label: "main", result: "즉시 배포" },
        { key: "b", label: "release/0.4", result: "안정 버전 유지", recommended: true },
      ],
    },
    "q7.2": { text: "릴리스 노트에 남길 한 줄은?", input: "long" },
  },
};

const full = surface(
  [
    { id: "root", component: "Interview", title: { "@path": "/content/title" }, children: ["q7", "q7.2", "submit"] },
    {
      id: "q7",
      component: "Question",
      questionId: "q7",
      kind: "choice",
      text: { "@path": "/content/questions/q7/text" },
      options: { "@path": "/content/questions/q7/options" },
      selection: { "@path": "/draft/q7" },
      state: { "@path": "/state/q7/state" },
      blocking: true,
      required: true,
      recommended: "b",
    },
    {
      id: "q7.2",
      component: "Question",
      questionId: "q7.2",
      kind: "text",
      text: { "@path": "/content/questions/q7.2/text" },
      value: { "@path": "/draft/q7.2" },
      state: { "@path": "/state/q7.2/state" },
      blocking: false,
      input: "long",
    },
    { id: "submit", component: "Submit", label: "답변 보내기", enabled: { "@path": "/state/canSubmit" } },
  ],
  content,
);

const render = (overrides: Partial<Parameters<typeof part.InterviewForm>[0]> = {}) =>
  draw(
    createElement(part.InterviewForm, {
      messages: full,
      draft: {},
      open: new Set(["q7", "q7.2"]),
      answered: new Set<string>(),
      phase: "editing",
      onChoose: () => undefined,
      onText: () => undefined,
      onSubmit: () => undefined,
      onRetry: () => undefined,
      ...overrides,
    }),
  );

const submitButton = (root: ReturnType<typeof render>) => {
  const button = walk(root).find((node) => node.tagName === "button" && node.props.type === "submit");
  assert.ok(button !== undefined, "the surface draws a submit button");
  return button;
};

test("the card draws the title, every question and option, the recommended mark and the free-text field", () => {
  const root = render();
  for (const text of ["Merge 전 확인", "어느 브랜치로 머지할까요?", "main", "즉시 배포", "release/0.4", "안정 버전 유지", "추천", "필수", "릴리스 노트에 남길 한 줄은?", "선택 안함", "추가 의견", "답변 보내기"]) {
    assert.match(root.textContent, new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `the card draws ${text}`);
  }
  assert.equal(tagged(root, "interview-option").length, 3, "both options plus the automatic decline row");
  assert.equal(walk(root).filter((node) => node.tagName === "textarea").length, 1, "a long text question is a textarea");
  assert.match(root.textContent, /필수 질문에 답해 주세요: 어느 브랜치로 머지할까요\?/, "an empty draft names the required question");
  assert.equal(submitButton(root).props.disabled, true);
});

test("choosing an option marks it and enables submit; the required question decides", () => {
  let chosen: { questionId: string; option: { key: string; label: string } } | undefined;
  const root = render({ onChoose: (questionId, option) => void (chosen = { questionId, option }) });
  const second = walk(root).find((node) => node.props.value === "b" && node.tagName === "input");
  assert.ok(second !== undefined);
  second.fire("change");
  assert.deepEqual(chosen, { questionId: "q7", option: { key: "b", label: "release/0.4" } });

  const picked = render({ draft: { q7: { choice: { key: "b", label: "release/0.4" }, text: "" } } });
  const selected = walk(picked).find((node) => node.props["data-interview-option"] === "b");
  assert.ok(selected !== undefined);
  assert.match(selected.className, /border-brand/, "the chosen row is marked");
  assert.equal(submitButton(picked).props.disabled, false, "a required choice answered is enough");
});

test("choice answers preserve the pick and additional comment, including decline", () => {
  assert.equal(part.answerText({ choice: { key: "c", label: "C" }, text: "  note  " }), "선택: C / 추가 의견: note");
  assert.equal(part.answerText({ choice: part.DECLINE_OPTION, text: "alternative" }), "선택: 선택 안함 / 추가 의견: alternative");
  assert.equal(part.answerText({ choice: part.DECLINE_OPTION, text: "" }), "선택: 선택 안함");
  assert.equal(part.answerText({ text: " direct " }), "direct", "free-text-only answers still work");
  const root = render({ draft: { q7: { choice: part.DECLINE_OPTION, text: "" } } });
  assert.equal(submitButton(root).props.disabled, false, "declining satisfies a required choice");
});

test("a required question left open keeps submit disabled and names it", () => {
  const root = render({ draft: { "q7.2": { text: "a note" } } });
  assert.match(root.textContent, /필수 질문에 답해 주세요: 어느 브랜치로 머지할까요\?/);
  assert.equal(submitButton(root).props.disabled, true);
});

test("a failed send keeps the answer, says so and offers retry", () => {
  let retried = 0;
  let submitted = 0;
  const root = render({
    phase: { failed: "the core is not answering" },
    draft: { q7: { choice: { key: "b", label: "release/0.4" }, text: "" } },
    onRetry: () => void (retried += 1),
    onSubmit: () => void (submitted += 1),
  });
  assert.match(root.textContent, /보내지 못했습니다: the core is not answering/);
  const retry = walk(root).find((node) => node.tagName === "button" && node.textContent === "다시 보내기");
  assert.ok(retry !== undefined);
  retry.click();
  assert.equal(retried, 1, "retry resends the failed request");
  assert.equal(submitted, 0, "retry is not a fresh submit of the draft");
  assert.equal(walk(root).find((node) => node.tagName === "input" && node.props.value === "b")?.props.checked, true, "the choice is still shown");
});

test("a sent card says answered and closes every control", () => {
  const root = render({ phase: "sent", draft: { q7: { choice: { key: "b", label: "release/0.4" }, text: "" } } });
  assert.match(root.textContent, /답변함/);
  assert.equal(submitButton(root).props.disabled, true);
  assert.equal(walk(root).filter((node) => node.tagName === "input" && node.props.type === "radio").every((node) => node.props.disabled === true), true);
});

test("a question the Ticket no longer lists draws as answered, not as a control", () => {
  const root = render({ open: new Set() });
  assert.equal(walk(root).filter((node) => node.props.type === "radio").length, 0, "no option control once answered");
  assert.equal(tagged(root, "interview-chip").filter((node) => node.textContent === "답변함").length, 3, "the header and both questions read answered");
});

test("only the questions still open decide submit and the answers, so a closed required one never blocks", () => {
  // q7 is required but was answered elsewhere; only the optional text question is open.
  const onlyOpenText = render({ open: new Set(["q7.2"]) });
  assert.match(onlyOpenText.textContent, /답을 고르거나 입력해 주세요/, "the open question still needs an answer");
  assert.doesNotMatch(onlyOpenText.textContent, /필수 질문에 답해 주세요: 어느 브랜치로/, "the closed required question does not block");
  assert.equal(submitButton(onlyOpenText).props.disabled, true);

  const ready = render({ open: new Set(["q7.2"]), draft: { "q7.2": { text: "a note" } } });
  assert.equal(submitButton(ready).props.disabled, false, "the open question answered is enough");
  assert.match(ready.textContent, /답변함/, "the closed required question reads answered");
});

test("a question this card already sent is answered, and the rest stay editable", () => {
  const root = render({ open: new Set(["q7", "q7.2"]), answered: new Set(["q7"]), draft: { q7: { choice: { key: "b", label: "release/0.4" }, text: "" } } });
  assert.equal(walk(root).filter((node) => node.props.type === "radio").length, 0, "the sent question has no control");
  assert.equal(walk(root).filter((node) => node.tagName === "textarea").length, 1, "the remaining question is still editable");
  assert.equal(walk(root).filter((node) => node.tagName === "button" && node.props.type === "submit").length, 1, "submit stays available for the rest");
});

test("a surface outside the interview catalog falls back whole with the existing note", () => {
  const unknown = surface(
    [
      { id: "root", component: "Interview", children: ["q7", "mystery"] },
      { id: "q7", component: "Question", questionId: "q7", kind: "text", text: "Which?" },
      { id: "mystery", component: "Mystery", text: "not in this catalog" },
    ],
    {},
  );
  const root = render({ messages: unknown });
  assert.match(root.textContent, /구조화된 부분을 표시할 수 없습니다\./);
  assert.doesNotMatch(root.textContent, /Which\?/, "the unreadable surface is not half-drawn");
});
