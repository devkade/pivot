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
import { uax31ComponentId } from "@pivot/a2ui";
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
  let nextNumber = 0;
  const questions = interview.questions.map((question, index): InterviewQuestion => {
    const text = question.text.trim();
    if (text === "") throw invalid(`question ${index + 1} has no text`);
    if (texts.has(text)) throw invalid(`question ${index + 1} repeats another question's text`);
    texts.add(text);
    const kind = kindOf(question);
    if (kind === "text") {
      if (question.options !== undefined) throw invalid(`question ${index + 1} is text and cannot carry options`);
      nextNumber += 1;
      return { ...question, text, kind, number: nextNumber };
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
      options: options.map((option) => {
        nextNumber += 1;
        return {
          ...option,
          number: nextNumber,
          ...(option.preview === undefined ? {} : { preview: checkReportPicture(option.preview) }),
        };
      }),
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
  let number = 0;

  for (const [index, question] of input.interview.questions.entries()) {
    const open = input.questions[index];
    if (open === undefined) throw invalid("does not match its open questions");
    const { id, blocking } = open;
    const kind = kindOf(question);
    const numberedOptions =
      kind === "choice" && question.options !== undefined
        ? question.options.map((option) => {
            const target = typeof option.number === "number" && Number.isSafeInteger(option.number) && option.number > 0 ? option.number : number + 1;
            number = Math.max(number, target);
            return {
              number: target,
              key: option.key,
              label: option.label,
              result: option.result,
              ...(option.pros === undefined ? {} : { pros: option.pros }),
              ...(option.cons === undefined ? {} : { cons: option.cons }),
              ...(option.recommended === undefined ? {} : { recommended: option.recommended }),
              ...(option.preview === undefined ? {} : { preview: option.preview as unknown as SurfaceValue }),
            };
          })
        : undefined;
    const questionNumber = kind === "choice" ? undefined : typeof question.number === "number" && Number.isSafeInteger(question.number) && question.number > 0 ? question.number : number + 1;
    if (questionNumber !== undefined) number = Math.max(number, questionNumber);
    content.set(id, {
      text: question.text,
      ...(questionNumber === undefined ? {} : { number: questionNumber }),
      ...(numberedOptions === undefined ? {} : { options: numberedOptions }),
      ...(question.input === undefined ? {} : { input: question.input }),
    });
    draft[id] = kind === "choice" ? [] : "";
    state[id] = { state: "open" };
    const recommended = question.options?.find((option) => option.recommended === true)?.key;
    // The component id is the UAX #31 form of the question id (`q12.1` → `q12_1`); the questionId prop and every data
    // path keep the id the Ticket opened the question under.
    const componentId = uax31ComponentId(id);
    children.push(componentId);
    components.push({
      id: componentId,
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


/** One number printed on a chat card: a choice option, or a text question's direct-answer slot. */
export interface InterviewNumberTarget {
  readonly number: number;
  readonly questionId: string;
  readonly key?: string;
  readonly label: string;
  readonly result?: string;
}

/** One numbered chat card and the map from each number back to its question and option key. */
export interface RenderedInterviewText {
  readonly text: string;
  readonly map: ReadonlyMap<number, InterviewNumberTarget>;
  readonly numbers: readonly InterviewNumberTarget[];
  readonly ticketId?: string;
  readonly pv?: number;
}

/** Ticket facts a card renderer may use; all are optional for a stored surface's own facts. */
export interface InterviewTextTicket {
  readonly ticketId?: string;
  readonly seq?: number;
  readonly reportLanguage?: string;
  readonly ko?: boolean;
  /** The open question ids, when the card should show only the ones still waiting. */
  readonly open?: readonly string[];
  /** A Ticket view's open questions; only their ids are read. */
  readonly questions?: readonly { readonly id: string }[];
}

/** The card question shape shared by a stored surface and a Ticket's open question records. */
export interface InterviewCardQuestion {
  readonly id?: string;
  readonly text: string;
  readonly kind?: "choice" | "text";
  readonly number?: number;
  readonly options?: readonly {
    readonly number?: number;
    readonly key?: string;
    readonly label: string;
    readonly result: string;
    readonly recommended?: boolean;
    readonly pros?: string;
    readonly cons?: string;
  }[];
  readonly input?: "short" | "long" | "number" | "date";
}

/**
 * Render numbered chat text from questions: choice options are numbered in their displayed order (across the whole
 * card), and a text question gets one number for a direct `N: answer` reply. Returns the same text and number map a
 * channel card uses, so the two surfaces cannot drift apart.
 */
export function renderInterviewCard(
  questions: readonly InterviewCardQuestion[],
  options: { readonly title?: string; readonly ko?: boolean; readonly ticketId?: string; readonly pv?: number } = {},
): RenderedInterviewText {
  const ko = options.ko ?? /[가-힣]/.test((options.title ?? "") + questions.map((question) => question.text).join(" "));
  const lines: string[] = [];
  const map = new Map<number, InterviewNumberTarget>();
  if (options.title !== undefined && options.title.trim() !== "") lines.push(options.title);
  let number = 0;
  for (const question of questions) {
    const kind = question.kind ?? (question.options === undefined ? "text" : "choice");
    if (kind === "choice" && question.options !== undefined && question.options.length > 0) {
      lines.push(question.text);
      for (const option of question.options) {
        const targetNumber = typeof option.number === "number" && Number.isSafeInteger(option.number) && option.number > 0 ? option.number : number + 1;
        number = Math.max(number, targetNumber);
        const target: InterviewNumberTarget = {
          number: targetNumber,
          questionId: question.id ?? "",
          ...(option.key === undefined ? {} : { key: option.key }),
          label: option.label,
          result: option.result,
        };
        map.set(targetNumber, target);
        lines.push(`${targetNumber}. ${option.label}${option.recommended === true ? " ★" : ""} · ${option.result}`);
        if (option.pros !== undefined) lines.push(`${ko ? "장점" : "Pros"} · ${option.pros}`);
        if (option.cons !== undefined) lines.push(`${ko ? "단점" : "Cons"} · ${option.cons}`);
      }
    } else {
      const targetNumber = typeof question.number === "number" && Number.isSafeInteger(question.number) && question.number > 0 ? question.number : number + 1;
      number = Math.max(number, targetNumber);
      const target: InterviewNumberTarget = { number: targetNumber, questionId: question.id ?? "", label: question.text };
      map.set(targetNumber, target);
      lines.push(`${targetNumber}. ${question.text}`);
    }
  }
  if (map.size > 0) lines.push(ko ? "번호나 의견으로 답해 주세요. 선택 안함도 가능합니다." : "Reply with a number, no selection or a comment.");
  return {
    text: lines.join("\n"),
    map,
    numbers: [...map.values()],
    ...(options.ticketId === undefined ? {} : { ticketId: options.ticketId }),
    ...(options.pv === undefined ? {} : { pv: options.pv }),
  };
}

type SurfaceQuestion = InterviewCardQuestion & { readonly id: string };

function surfaceCard(surface: ReportSurface): { title?: string; questions: SurfaceQuestion[]; ticketId?: string; pv?: number } {
  const messages = Array.isArray((surface as { messages?: unknown }).messages) ? (surface as { messages: unknown[] }).messages : [];
  let surfaceId: string | undefined;
  let title: string | undefined;
  const questions = new Map<string, SurfaceQuestion>();
  let order: string[] = [];
  for (const message of messages) {
    if (!isRecord(message)) continue;
    if (isRecord(message.createSurface)) {
      const created = message.createSurface;
      if (typeof created.surfaceId === "string") surfaceId = created.surfaceId;
      continue;
    }
    if (isRecord(message.updateComponents)) {
      const components = message.updateComponents.components;
      if (!Array.isArray(components)) continue;
      const root = components.find((component) => isRecord(component) && component.component === "Interview");
      if (root !== undefined && isRecord(root) && Array.isArray(root.children)) {
        // A Question's component id is the UAX #31 form of its question id; the questionId prop keeps the id the data
        // model's `content.questions` keys and the Ticket name.
        const questionOf = new Map<string, string>();
        for (const component of components) {
          if (isRecord(component) && component.component === "Question" && typeof component.id === "string" && typeof component.questionId === "string") {
            questionOf.set(component.id, component.questionId);
          }
        }
        order = root.children.filter((child): child is string => typeof child === "string" && child !== "submit").map((child) => questionOf.get(child) ?? child);
      }
      continue;
    }
    if (isRecord(message.updateDataModel)) {
      const value = message.updateDataModel.value;
      if (!isRecord(value) || !isRecord(value.content)) continue;
      if (typeof value.content.title === "string") title = value.content.title;
      const content = value.content.questions;
      if (!isRecord(content)) continue;
      for (const [id, raw] of Object.entries(content)) {
        if (!isRecord(raw) || typeof raw.text !== "string") continue;
        const options = Array.isArray(raw.options)
          ? raw.options.flatMap((option) => {
              if (!isRecord(option) || typeof option.label !== "string" || typeof option.result !== "string") return [];
              return [{
                ...(typeof option.number === "number" && Number.isSafeInteger(option.number) && option.number > 0 ? { number: option.number } : {}),
                ...(typeof option.key === "string" ? { key: option.key } : {}),
                label: option.label,
                result: option.result,
                ...(typeof option.recommended === "boolean" ? { recommended: option.recommended } : {}),
                ...(typeof option.pros === "string" ? { pros: option.pros } : {}),
                ...(typeof option.cons === "string" ? { cons: option.cons } : {}),
              }];
            })
          : undefined;
        questions.set(id, {
          id,
          text: raw.text,
          ...(raw.kind === "choice" || raw.kind === "text" ? { kind: raw.kind } : {}),
          ...(typeof raw.number === "number" && Number.isSafeInteger(raw.number) && raw.number > 0 ? { number: raw.number } : {}),
          ...(options === undefined ? {} : { options }),
          ...(typeof raw.input === "string" ? { input: raw.input as InterviewCardQuestion["input"] } : {}),
        });
      }
    }
  }
  const ids = order.length > 0 ? order : [...questions.keys()];
  let ticketId: string | undefined;
  let pv: number | undefined;
  if (surfaceId !== undefined) {
    const parts = surfaceId.split(":");
    if (parts.length >= 3 && parts[0] === "interview") {
      ticketId = parts.slice(1, -1).join(":");
      const seq = Number(parts.at(-1));
      if (Number.isSafeInteger(seq) && seq > 0) pv = seq;
    }
  }
  return {
    ...(title === undefined ? {} : { title }),
    questions: ids.flatMap((id) => {
      const question = questions.get(id);
      return question === undefined ? [] : [question];
    }),
    ...(ticketId === undefined ? {} : { ticketId }),
    ...(pv === undefined ? {} : { pv }),
  };
}

/**
 * The pure chat-text renderer for one Interview surface: numbered question body and choices plus the map from every
 * number to (question id, option key). A ticket may narrow the card to its still-open questions. The report relay and
 * the console read the same numbering, and the messenger never invents its own.
 */
export function renderInterviewText(surface: ReportSurface, ticket: InterviewTextTicket = {}): RenderedInterviewText {
  const card = surfaceCard(surface);
  const ids = ticket.open !== undefined
    ? new Set(ticket.open)
    : ticket.questions !== undefined ? new Set(ticket.questions.map((question) => question.id)) : undefined;
  const questions = ids === undefined ? card.questions : card.questions.filter((question) => ids.has(question.id));
  const ticketId = ticket.ticketId ?? card.ticketId;
  const pv = ticket.seq ?? card.pv;
  return renderInterviewCard(questions, {
    ...(card.title === undefined ? {} : { title: card.title }),
    ...(ticket.ko === undefined ? (ticket.reportLanguage === undefined ? {} : { ko: ticket.reportLanguage === "ko" }) : { ko: ticket.ko }),
    ...(ticketId === undefined ? {} : { ticketId }),
    ...(pv === undefined ? {} : { pv }),
  });
}

/** The same renderer for a Ticket's open questions (a stale-card notice, or a blocked relay repeating them). */
export function renderOpenQuestionsText(
  questions: readonly InterviewCardQuestion[],
  options: { readonly title?: string; readonly ko?: boolean } = {},
): RenderedInterviewText {
  return renderInterviewCard(questions, options);
}

/** Strict grammar of a numbered chat reply: numbers with spaces/commas, or `number: direct text`. */
export const INTERVIEW_REPLY_NUMBERS = /^(\d+)([ ,]+\d+)*$/;
/** Strict grammar of a numbered direct reply: `number: text`. */
export const INTERVIEW_REPLY_DIRECT = /^(\d+):\s*(.+)$/;

/** What a raw chat message asks for when it matches the strict numbered-reply grammar; otherwise undefined. */
export function parseInterviewReply(text: string): { readonly numbers: readonly number[]; readonly comment?: string } | undefined {
  const value = text.trim();
  if (value === "") return undefined;
  if (INTERVIEW_REPLY_NUMBERS.test(value)) {
    const numbers = [...value.matchAll(/\d+/g)].map((match) => Number(match[0]));
    return { numbers };
  }
  const direct = INTERVIEW_REPLY_DIRECT.exec(value);
  if (direct !== null) {
    const comment = direct[2];
    if (comment !== undefined) return { numbers: [Number(direct[1])], comment };
  }
  return undefined;
}

/** Resolve the numbered reply text against one open question, using the card's numbering. */
export function resolveInterviewReply(
  question: InterviewCardQuestion,
  text: string,
): { readonly questionId: string; readonly answerText: string; readonly keys: readonly string[] } | undefined {
  const id = question.id;
  if (id === undefined || id === "") return undefined;
  const parsed = parseInterviewReply(text);
  if (parsed === undefined) return undefined;
  const kind = question.kind ?? (question.options === undefined ? "text" : "choice");
  const choices = question.options;
  if (kind === "choice" && choices !== undefined && choices.length > 0) {
    const byNumber = new Map<number, (typeof choices)[number]>();
    for (const [index, option] of choices.entries()) {
      const number = typeof option.number === "number" && Number.isSafeInteger(option.number) && option.number > 0 ? option.number : index + 1;
      byNumber.set(number, option);
    }
    const options: NonNullable<InterviewCardQuestion["options"]>[number][] = [];
    for (const number of new Set(parsed.numbers)) {
      const option = byNumber.get(number);
      if (option === undefined) return undefined;
      options.push(option);
    }
    const keys = options.map((option) => option.key).filter((key): key is string => key !== undefined);
    const labels = options.map((option) => `${option.label}${option.key === undefined ? "" : ` (key: ${option.key})`}`).join(", ");
    const answerText = parsed.comment === undefined ? `선택: ${labels}` : `선택: ${labels} / 추가 의견: ${parsed.comment}`;
    return { questionId: id, answerText, keys };
  }
  const targetNumber = typeof question.number === "number" && Number.isSafeInteger(question.number) && question.number > 0 ? question.number : 1;
  if (parsed.comment === undefined || parsed.numbers.length !== 1 || parsed.numbers[0] !== targetNumber) return undefined;
  return { questionId: id, answerText: parsed.comment, keys: [] };
}

/** A stored Interview surface if it still reads as one, else `undefined`. */
export function readInterviewSurface(value: unknown): ReportSurface | undefined {
  return checkSurface(value, "interview");
}
