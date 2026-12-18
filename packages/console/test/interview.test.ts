// Interview cards show questions and stage options, never text fields or a submit. The shared composer owns sending.
import assert from "node:assert/strict";
import { createElement } from "react";
import { after, test } from "node:test";
import type { SurfaceComponent, SurfaceMessage, SurfaceValue } from "@pivot/a2ui";
import { renderInterviewText } from "@pivot/core";
import { SURFACE_CATALOGS } from "@pivot/extension-api/surface";
import type * as InterviewModule from "../src/parts/interview.tsx";
import { closeLoader, load, mount, tagged, walk } from "./tree.ts";

const part = await load<typeof InterviewModule>("parts/interview.tsx");
after(closeLoader);

const surface = (components: readonly SurfaceComponent[], content: SurfaceValue): SurfaceMessage[] => [
  { version: "1.0", createSurface: { surfaceId: "interview:T1:7", catalogId: SURFACE_CATALOGS.interview } },
  { version: "1.0", updateComponents: { surfaceId: "interview:T1:7", components: [...components] } },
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
        { number: 1, key: "a", label: "main", result: "즉시 배포" },
        { number: 2, key: "b", label: "release/0.4", result: "안정 버전 유지", recommended: true },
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
  mount(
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

test("cards show questions, options and decline, without a text field or submit", async () => {
  const root = await render();
  for (const text of ["Merge 전 확인", "어느 브랜치로 머지할까요?", "main", "release/0.4", "추천", "릴리스 노트에 남길 한 줄은?", "선택 안함"]) assert.ok(root.textContent.includes(text), text);
  assert.equal(tagged(root, "interview-option").length, 3);
  assert.ok(root.textContent.includes("1. main"), "the console shows the canonical choice number");
  assert.ok(root.textContent.includes("2. release/0.4"));
  assert.equal(walk(root).filter((node) => node.tagName === "textarea" || node.tagName === "button" || node.tagName === "form").length, 0);
  assert.equal(walk(root).filter((node) => node.tagName === "input" && node.props.type !== "radio").length, 0);
});

test("a choice is staged, not submitted, and the selected row is marked", async () => {
  let chosen: unknown;
  let submitted = 0;
  const root = await render({ onChoose: (questionId, option) => { chosen = { questionId, option }; }, onSubmit: () => { submitted += 1; } });
  const radio = walk(root).filter((node) => node.props.type === "radio")[1];
  assert.ok(radio);
  radio.click();
  assert.deepEqual(chosen, { questionId: "q7", option: { key: "b", label: "release/0.4" } });
  assert.equal(submitted, 0);
  const picked = await render({ draft: { q7: { choice: { key: "b", label: "release/0.4" }, text: "" } } });
  assert.equal(walk(picked).find((node) => node.props["data-interview-option"] === "b")?.props["data-selected"], "1");
});

test("answer formatting preserves the choice and comment, decline, or plain text", async () => {
  assert.equal(part.answerText({ choice: { key: "b", label: "release/0.4" }, text: " note " }), "선택: release/0.4 / 추가 의견: note");
  assert.equal(part.answerText({ choice: part.DECLINE_OPTION, text: "other" }), "선택: 선택 안함 / 추가 의견: other");
  assert.equal(part.answerText({ choice: part.DECLINE_OPTION, text: "" }), "선택: 선택 안함");
  assert.equal(part.answerText({ text: " plain " }), "plain");
});

test("closed questions have no controls while open questions remain visible", async () => {
  const closed = await render({ open: new Set() });
  assert.equal(walk(closed).filter((node) => node.props.type === "radio").length, 0);
  assert.equal((closed.textContent.match(/답변함/g) ?? []).length, 3);
  const partial = await render({ answered: new Set(["q7"]) });
  assert.equal(walk(partial).filter((node) => node.props.type === "radio").length, 0);
  assert.ok(partial.textContent.includes("릴리스 노트에 남길 한 줄은?"));
});

test("a surface outside the interview catalog falls back whole with the existing note", async () => {
  const unknown = surface(
    [
      { id: "root", component: "Interview", children: ["q7", "mystery"] },
      { id: "q7", component: "Question", questionId: "q7", kind: "text", text: "Which?" },
      { id: "mystery", component: "Mystery", text: "not in this catalog" },
    ],
    {},
  );
  const root = await render({ messages: unknown });
  assert.match(root.textContent, /구조화된 부분을 표시할 수 없습니다\./);
  assert.doesNotMatch(root.textContent, /Which\?/, "the unreadable surface is not half-drawn");
});

test("the console and the chat card show the same number for the same option key", async () => {
  const rendered = renderInterviewText({ messages: full } as never, { ticketId: "T1", seq: 7, ko: false });
  assert.equal(rendered.map.get(1)?.key, "a");
  assert.equal(rendered.map.get(2)?.key, "b");
  const root = await render();
  assert.ok(root.textContent.includes(`${rendered.map.get(1)!.number}. main`));
  assert.ok(root.textContent.includes(`${rendered.map.get(2)!.number}. release/0.4`));
});
