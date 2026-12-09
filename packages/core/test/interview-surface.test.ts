import assert from "node:assert/strict";
import { test } from "node:test";
import { SURFACE_CATALOGS } from "@pivot/extension-api";
import { CoreError } from "../src/errors.ts";
import { checkInterviewInput, interviewCanSubmit, lowerInterviewSurface, readInterviewSurface } from "../src/interview-surface.ts";

const interview = {
  title: "Merge 전 확인",
  questions: [
    {
      text: "어느 브랜치로 머지할까요?",
      kind: "choice" as const,
      blocking: true,
      required: true,
      options: [
        { key: "a", label: "main", result: "즉시 배포" },
        { key: "b", label: "release/0.4", result: "안정 버전 유지", recommended: true, preview: { type: "tree" as const, lines: ["preview line"] } },
      ],
    },
    { text: "릴리스 노트에 남길 한 줄은?", kind: "text" as const, input: "long" as const },
  ],
};

const invalid = (error: unknown): boolean => error instanceof CoreError && error.code === "invalid_input";

const lower = () =>
  lowerInterviewSurface({
    ticketId: "T1",
    seq: 7,
    state: "blocked",
    at: 1_790_000_000_000,
    interview: checkInterviewInput(interview),
    questions: [
      { id: "q7", blocking: true },
      { id: "q7.2", blocking: false },
    ],
  });

test("an interview lowers to one v1.0 surface with a question per item and one submit", () => {
  const surface = lower();
  assert.equal(surface.messages.length, 3);
  const create = surface.messages.find((message) => "createSurface" in message);
  const update = surface.messages.find((message) => "updateComponents" in message);
  const data = surface.messages.find((message) => "updateDataModel" in message);
  assert.ok(create !== undefined && "createSurface" in create);
  assert.ok(update !== undefined && "updateComponents" in update);
  assert.ok(data !== undefined && "updateDataModel" in data);
  assert.equal(create.createSurface.surfaceId, "interview:T1:7");
  assert.equal(create.createSurface.catalogId, SURFACE_CATALOGS.interview);

  const components = update.updateComponents.components;
  assert.deepEqual(components[0], { id: "root", component: "Interview", title: { "@path": "/content/title" }, children: ["q7", "q7.2", "submit"] });
  const first = components.find((component) => component.id === "q7");
  assert.ok(first !== undefined);
  assert.equal(first.component, "Question");
  assert.equal(first.questionId, "q7");
  assert.equal(first.kind, "choice");
  assert.equal(first.blocking, true);
  assert.equal(first.required, true);
  assert.equal(first.recommended, "b");
  assert.deepEqual(first.selection, { "@path": "/draft/q7" });
  assert.deepEqual(first.options, { "@path": "/content/questions/q7/options" });
  assert.deepEqual(first.state, { "@path": "/state/q7/state" });
  const second = components.find((component) => component.id === "q7.2");
  assert.ok(second !== undefined);
  assert.equal(second.kind, "text");
  assert.deepEqual(second.value, { "@path": "/draft/q7.2" });
  assert.equal(second.input, "long");
  const submit = components.find((component) => component.component === "Submit");
  assert.deepEqual(submit, { id: "submit", component: "Submit", label: "답변 보내기", enabled: { "@path": "/state/canSubmit" } });

  const value = data.updateDataModel.value as Record<string, unknown>;
  assert.deepEqual(value.content, {
    title: "Merge 전 확인",
    questions: {
      q7: {
        text: "어느 브랜치로 머지할까요?",
        options: [
          { key: "a", label: "main", result: "즉시 배포" },
          { key: "b", label: "release/0.4", result: "안정 버전 유지", recommended: true, preview: { type: "tree", lines: ["preview line"] } },
        ],
      },
      "q7.2": { text: "릴리스 노트에 남길 한 줄은?", input: "long" },
    },
  });
  assert.deepEqual(value.draft, { q7: [], "q7.2": "" });
  assert.deepEqual(value.state, { q7: { state: "open" }, "q7.2": { state: "open" }, canSubmit: false });
  assert.deepEqual(value.records, { ticketId: "T1", state: "blocked", askedAt: 1_790_000_000_000, readAt: 1_790_000_000_000 });
  assert.deepEqual(readInterviewSurface(surface), surface, "a lowered interview reads back whole");
});

test("an interview's submit turns true only for a valid draft", () => {
  const questions = [
    { id: "q7", required: true },
    { id: "q7.2", required: false },
  ];
  assert.equal(interviewCanSubmit(questions, { q7: [], "q7.2": "" }), false, "the empty draft a surface is lowered with");
  assert.equal(interviewCanSubmit(questions, { q7: ["b"], "q7.2": "" }), true, "a required choice answered");
  assert.equal(interviewCanSubmit(questions, { q7: ["b"], "q7.2": "note" }), true, "both answered");
  assert.equal(interviewCanSubmit(questions, { "q7.2": "note" }), false, "a required question is still open");
  assert.equal(interviewCanSubmit([{ id: "q7.2", required: false }], { "q7.2": "  " }), false, "whitespace is no answer");
  assert.equal(interviewCanSubmit([{ id: "q7.2", required: false }], {}), false, "nothing answered");
});

test("the same interview lowers to byte-identical messages", () => {
  assert.equal(JSON.stringify(lower()), JSON.stringify(lower()));
});

test("an interview refuses a missing choice, too many or duplicate options, and two recommendations", () => {
  const choice = (options: unknown) => ({ questions: [{ text: "Which?", kind: "choice", options }] });
  const option = (key: string, recommended = false) => ({ key, label: key, result: key, ...(recommended ? { recommended: true } : {}) });
  assert.throws(() => checkInterviewInput({ questions: [{ text: "Which?", kind: "choice" }] }), invalid);
  assert.throws(() => checkInterviewInput(choice([option("a")])), invalid);
  assert.throws(() => checkInterviewInput(choice([option("a"), option("b"), option("c"), option("d"), option("e"), option("f")])), invalid);
  assert.throws(() => checkInterviewInput(choice([option("a"), option("a")])), invalid);
  assert.throws(() => checkInterviewInput(choice([option("a", true), option("b", true)])), invalid);
  assert.throws(() => checkInterviewInput(choice([{ key: "a", label: "", result: "a" }, option("b")])), invalid);
  assert.throws(() => checkInterviewInput({ questions: [{ text: "Text?", kind: "text", options: [option("a"), option("b")] }] }), invalid);
});

test("an interview refuses duplicate or blank questions and a broken option preview", () => {
  assert.throws(() => checkInterviewInput({ questions: [{ text: "  " }] }), invalid);
  assert.throws(() => checkInterviewInput({ questions: [{ text: "Same?" }, { text: " Same? " }] }), invalid);
  const preview = { type: "sequence", actors: ["a"], messages: [{ from: "a", to: "b", label: "x" }] };
  assert.throws(
    () => checkInterviewInput({ questions: [{ text: "Which?", kind: "choice", options: [{ key: "a", label: "A", result: "a", preview }, { key: "b", label: "B", result: "b" }] }] }),
    invalid,
  );
});

test("a lowered interview with mismatched open questions is refused", () => {
  assert.throws(
    () =>
      lowerInterviewSurface({
        ticketId: "T1",
        seq: 7,
        state: "progress",
        at: 1,
        interview: checkInterviewInput({ questions: [{ text: "One?" }] }),
        questions: [{ id: "q7", blocking: false }, { id: "q7.2", blocking: false }],
      }),
    invalid,
  );
});
