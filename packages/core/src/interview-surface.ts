import { compile } from "@earendil-works/pi-schema";
import { arr, bool, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import {
  SURFACE_CATALOGS,
  type InterviewInput,
  type InterviewQuestion,
  type ReportSurface,
  type SurfaceComponent,
  type SurfaceMessage,
  type SurfaceValue,
} from "@pivot/extension-api";
import { CoreError } from "./errors.ts";
import { checkReportPicture, refuseOldPicturePreviews } from "./report-picture.ts";
import { interviewOptionSchema } from "./report-parts-schema.ts";
import { checkSurface, SURFACE_ID, SURFACE_LIMITS } from "./surface-schema.ts";
import { isRecord } from "./type-guards.ts";

// One Interview: a few questions asked together, lowered into one A2UI surface beside the Report. The questions stay
// display data; the Ticket's attention holds the ids and the open/closed state, and answering is a later phase.

const questionSchema = obj({
  text: str({ minLength: 1, maxLength: 2_000, description: "One short ask. Use the Report context for background." }),
  kind: opt(oneOf(["choice", "text"])),
  options: opt(arr(interviewOptionSchema, { minItems: 2, maxItems: 5 })),
  input: opt(oneOf(["short", "long", "number", "date"])),
  blocking: opt(bool()),
  required: opt(bool()),
});

/** One question of an Interview (or of a batch Main asks, #306): text with an optional input hint or 2–5 rated options. */
export const interviewQuestionSchema = questionSchema;

export const interviewInputSchema = obj(
  {
    title: opt(str({ minLength: 1, maxLength: 2_000 })),
    questions: arr(questionSchema, { minItems: 1, maxItems: 8 }),
  },
  {
    description:
      "Questions for a person, lowered into one Interview surface. Each question is text with an optional input hint, or a choice of 2–5 options (key, label, predicted result, at most one recommended, optional preview). The UI always adds a none-of-these choice (선택 안함) and an additional comment field (추가 의견) that can accompany any pick; do not add a decline option yourself. Free text without a pick is also accepted. Answers identify the chosen option or decline plus any comment. Send an interview instead of question; never both.",
  },
);

const validator = compile(interviewInputSchema);
const invalid = (message: string): CoreError => new CoreError("invalid_input", `report: interview ${message}`);

const kindOf = (question: InterviewQuestion): "choice" | "text" => question.kind ?? (question.options === undefined ? "text" : "choice");

/** The interview as a model wrote it, or a thrown `invalid_input`: distinct question texts, choices of 2–5 options. */
export function checkInterviewInput(value: unknown): InterviewInput {
  const parsed = validator.validate(value);
  if (!parsed.ok) {
    if (isRecord(value) && Array.isArray(value.questions)) {
      for (const question of value.questions) if (isRecord(question)) refuseOldPicturePreviews(question.options);
    }
    const first = parsed.errors[0];
    throw invalid(first === undefined ? "is not an interview" : `${first.path === "" ? "value" : first.path} ${first.message}`);
  }
  const interview = parsed.value as InterviewInput;
  if (Buffer.byteLength(JSON.stringify(interview), "utf8") > SURFACE_LIMITS.bytes) throw invalid("is larger than 64 KiB");
  const title = interview.title?.trim();
  if (interview.title !== undefined && title === "") throw invalid("has an empty title");
  const texts = new Set<string>();
  const questions = interview.questions.map((question, index): InterviewQuestion => {
    const text = question.text.trim();
    if (text === "") throw invalid(`question ${index + 1} has no text`);
    if (texts.has(text)) throw invalid(`question ${index + 1} repeats another question's text`);
    texts.add(text);
    const kind = kindOf(question);
    if (kind === "text") {
      if (question.options !== undefined) throw invalid(`question ${index + 1} is text and cannot carry options`);
      return { ...question, text, kind };
    }
    const options = question.options;
    if (options === undefined) throw invalid(`question ${index + 1} is a choice and needs options`);
    const keys = options.map((option) => option.key);
    if (new Set(keys).size !== keys.length) throw invalid(`question ${index + 1} has duplicate option keys`);
    if (options.filter((option) => option.recommended === true).length > 1) throw invalid(`question ${index + 1} may recommend at most one option`);
    if (options.some((option) => option.label.trim() === "" || option.result.trim() === "")) throw invalid(`question ${index + 1} has an option without a label or result`);
    return {
      ...question,
      text,
      kind,
      options: options.map((option) => ({
        ...option,
        ...(option.preview === undefined ? {} : { preview: checkReportPicture(option.preview) }),
      })),
    };
  });
  return { ...(title === undefined ? {} : { title }), questions };
}

/**
 * Whether a draft is a valid answer to an interview, and so whether its Submit should be enabled: at least one question
 * answered, and every required one. The draft is the surface's `/draft` data model (a choice as `[key]`, a text answer
 * as a string); the card mirrors this rule, because the page cannot import the core. The stored surface keeps the answer
 * it was lowered with, so this is the writer a renderer needs, not a mutable binding.
 */
export function interviewCanSubmit(questions: readonly { readonly id: string; readonly required: boolean }[], draft: Readonly<Record<string, unknown>>): boolean {
  let answered = false;
  for (const { id, required } of questions) {
    const value = draft[id];
    const filled = Array.isArray(value) ? value.some((item) => typeof item === "string" && item !== "") : typeof value === "string" && value.trim() !== "";
    if (filled) answered = true;
    else if (required) return false;
  }
  return answered;
}

/**
 * One Report's Interview surface. `questions` are the Ticket's open items, one per input question and in the same
 * order: the core opened them in the same commit, so their ids are the surface's question ids.
 */
export function lowerInterviewSurface(input: {
  readonly ticketId: string;
  readonly seq: number;
  readonly interview: InterviewInput;
  readonly questions: readonly { readonly id: string; readonly blocking: boolean }[];
}): ReportSurface {
  if (input.interview.questions.length !== input.questions.length) throw invalid("does not match its open questions");
  const surfaceId = `interview:${input.ticketId}:${input.seq}`;
  if (!SURFACE_ID.test(surfaceId)) throw invalid("cannot name a surface for this ticket");
  if (new Set(input.questions.map((question) => question.id)).size !== input.questions.length) throw invalid("repeats a question id");

  const content = new Map<string, SurfaceValue>();
  const draft: Record<string, SurfaceValue> = {};
  const state: Record<string, SurfaceValue> = {};
  const components: SurfaceComponent[] = [];
  const children: string[] = [];

  for (const [index, question] of input.interview.questions.entries()) {
    const open = input.questions[index];
    if (open === undefined) throw invalid("does not match its open questions");
    const { id, blocking } = open;
    const kind = kindOf(question);
    content.set(id, {
      text: question.text,
      ...(question.options === undefined
        ? {}
        : {
            options: question.options.map((option) => ({
              key: option.key,
              label: option.label,
              result: option.result,
              ...(option.pros === undefined ? {} : { pros: option.pros }),
              ...(option.cons === undefined ? {} : { cons: option.cons }),
              ...(option.recommended === undefined ? {} : { recommended: option.recommended }),
              ...(option.preview === undefined ? {} : { preview: option.preview as unknown as SurfaceValue }),
            })),
          }),
      ...(question.input === undefined ? {} : { input: question.input }),
    });
    draft[id] = kind === "choice" ? [] : "";
    state[id] = { state: "open" };
    const recommended = question.options?.find((option) => option.recommended === true)?.key;
    children.push(id);
    components.push({
      id,
      component: "Question",
      questionId: id,
      kind,
      text: { "@path": `/content/questions/${id}/text` },
      ...(kind === "choice"
        ? {
            options: { "@path": `/content/questions/${id}/options` },
            selection: { "@path": `/draft/${id}` },
            ...(recommended === undefined ? {} : { recommended }),
          }
        : { value: { "@path": `/draft/${id}` } }),
      state: { "@path": `/state/${id}/state` },
      blocking,
      ...(question.required === true ? { required: true } : {}),
      ...(question.input === undefined ? {} : { input: question.input }),
    });
  }
  children.push("submit");

  const messages: SurfaceMessage[] = [
    { version: "1.0", createSurface: { surfaceId, catalogId: SURFACE_CATALOGS.interview } },
    {
      version: "1.0",
      updateComponents: {
        surfaceId,
        components: [
          { id: "root", component: "Interview", ...(input.interview.title === undefined ? {} : { title: { "@path": "/content/title" } }), children },
          ...components,
          { id: "submit", component: "Submit", label: "답변 보내기", enabled: { "@path": "/state/canSubmit" } },
        ],
      },
    },
    {
      version: "1.0",
      updateDataModel: {
        surfaceId,
        path: "/",
        value: {
          content: {
            ...(input.interview.title === undefined ? {} : { title: input.interview.title }),
            questions: Object.fromEntries(content),
          },
          draft,
          state: {
            ...state,
            // The empty draft a lowered interview starts with: false until a person answers, and a renderer takes over
            // from here with the same rule (`interviewCanSubmit`).
            canSubmit: interviewCanSubmit(
              input.questions.map((open, index) => ({ id: open.id, required: input.interview.questions[index]?.required === true })),
              draft,
            ),
          },
        },
      },
    },
  ];
  const surface = checkSurface({ messages }, "interview");
  if (surface === undefined) throw invalid("cannot be stored in the interview catalog");
  return surface;
}

/** A stored Interview surface if it still reads as one, else `undefined`. */
export function readInterviewSurface(value: unknown): ReportSurface | undefined {
  return checkSurface(value, "interview");
}
