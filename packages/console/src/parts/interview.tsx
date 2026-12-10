// The Interview catalog's screen: the questions a Report asked, the options it offered, and the one submit that answers
// them without a chat message. The frame (read, resolve, whole-surface fallback) is parts/surface.tsx; this file is only
// the six components the interview catalog declares and the state a person writes into them. `InterviewForm` is the pure
// view and `InterviewCard` owns the draft and the send, so the states are testable without a browser.

import { useId, useRef, useState, type Ref } from "react";
import { cx } from "../lib/cx.ts";
import { message } from "../state/actions/context.ts";
import type { InterviewAnswer } from "../state/actions/answer.ts";
import { ReportPicture, type ReadFile } from "./picture.tsx";
import { asText, isRecord, readSurface, resolve, SurfaceFrame, type ComponentProps, type Surface, type SurfaceRegistry } from "./surface.tsx";
import type { Picture, SurfaceComponent, SurfaceMessages } from "../state/types.ts";

export const INTERVIEW_CATALOG = "https://example.org/pivot/catalogs/interview/v1";

const CHIP = "interview-chip rounded-sm border border-current bg-paper px-1.5 font-mono text-xs leading-5";
const OPTION_ROW = "interview-option flex items-start gap-2 rounded-sm border px-2 py-1 text-sm phone:min-h-(--target)";
const FIELD = "interview-text w-full rounded-sm border border-hair bg-page px-2 py-1 text-sm text-ink placeholder:text-faint";

/** One question's local answer: a picked option (its label is what the Executor reads) or the person's own words. */
export interface InterviewDraftEntry {
  readonly choice?: { readonly key: string; readonly label: string };
  readonly text: string;
}

export type InterviewDraft = Readonly<Record<string, InterviewDraftEntry>>;
export type InterviewPhase = "editing" | "sending" | "sent" | { readonly failed: string };

interface InterviewContext {
  readonly draft: InterviewDraft;
  /** The Ticket's open question ids; a question missing here was answered elsewhere, and draws as answered. */
  readonly open: ReadonlySet<string> | undefined;
  /** The questions this card's own successful sends closed. */
  readonly answered: ReadonlySet<string>;
  readonly phase: InterviewPhase;
  readonly ticketId: string | undefined;
  readonly readFile: ReadFile | undefined;
  readonly onChoose: (questionId: string, option: { readonly key: string; readonly label: string }) => void;
  readonly onText: (questionId: string, text: string) => void;
  readonly onSubmit: () => void;
  /** Resends the exact request that failed, never the draft as it stands now. */
  readonly onRetry: () => void;
}

function textOf(surface: Surface, component: SurfaceComponent, prop: string): string {
  return asText(resolve(surface, component[prop]));
}

/** The empty key cannot collide with the model's nonempty option keys. */
export const DECLINE_OPTION = { key: "", label: "선택 안함", result: "" };

/** Preserve a deliberate pick and its comment, while accepting free-text-only answers. */
export const answerText = (entry: InterviewDraftEntry | undefined): string => {
  if (entry === undefined) return "";
  const text = entry.text.trim();
  if (entry.choice === undefined) return text;
  return `선택: ${entry.choice.label}${text === "" ? "" : ` / 추가 의견: ${text}`}`;
};

/**
 * The questions this card can still answer: open in the Ticket and not closed by an answer it already sent. A question
 * closed elsewhere stays closed here, whether or not this card holds a draft for it.
 */
export function openQuestions(surface: Surface, open: ReadonlySet<string> | undefined, answered: ReadonlySet<string>): SurfaceComponent[] {
  return [...surface.components.values()].filter((component) => {
    if (component.component !== "Question") return false;
    const id = asText(component.questionId);
    return !answered.has(id) && (open === undefined || open.has(id));
  });
}

/**
 * The interview's rule, mirrored from the core's `interviewCanSubmit` (the page cannot import the core): at least one
 * answer, and every required question still open answered. The reason is what the disabled Submit says.
 */
function missingReason(questions: readonly SurfaceComponent[], surface: Surface, draft: InterviewDraft): string | undefined {
  let answered = false;
  for (const component of questions) {
    const id = asText(component.questionId);
    if (answerText(draft[id]) !== "") {
      answered = true;
      continue;
    }
    if (component.required === true) return `필수 질문에 답해 주세요: ${textOf(surface, component, "text")}`;
  }
  return answered ? undefined : "답을 고르거나 입력해 주세요";
}

/** The option rows of one question: native radios, so arrows move and select and Enter submits the form. */
function Options({ surface, component, context }: { readonly surface: Surface; readonly component: SurfaceComponent; readonly context: InterviewContext }) {
  const id = asText(component.questionId);
  const name = useId();
  const options = resolve(surface, component.options);
  if (!Array.isArray(options)) return null;
  const entry = context.draft[id];
  const disabled = context.phase === "sending" || context.phase === "sent";
  return (
    <div className="interview-options flex flex-col gap-1" role="radiogroup" aria-label={textOf(surface, component, "text")}>
      {[...options, DECLINE_OPTION].map((option, index) => {
        if (!isRecord(option)) return null;
        const key = asText(option.key);
        const label = asText(option.label);
        const result = asText(option.result);
        const recommended = option.recommended === true;
        const checked = entry?.choice?.key === key;
        const preview = isRecord(option.preview) && typeof option.preview.type === "string" ? (option.preview as unknown as Picture) : undefined;
        const control = `${name}-${index}`;
        return (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: options are positional in the source.
            key={index}
            data-interview-option={key}
            data-selected={checked ? "1" : undefined}
            className={cx(OPTION_ROW, checked ? "border-brand bg-page" : "border-hair bg-paper", disabled ? "opacity-70" : "cursor-pointer")}
          >
            <input
              id={control}
              type="radio"
              className="mt-1 size-3 flex-none accent-[var(--brand)]"
              name={name}
              value={key}
              checked={checked}
              disabled={disabled}
              onChange={() => context.onChoose(id, { key, label })}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <label htmlFor={control} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="font-semibold text-ink">{label}</span>
                <span className="min-w-0 text-mute">{result}</span>
                {recommended ? <span className="rounded-full bg-brand px-1.5 font-mono text-xs text-on-brand">추천</span> : null}
              </label>
              {preview === undefined ? null : <ReportPicture picture={preview} ticketId={context.ticketId} readFile={context.readFile} />}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** The typed half of one question, always available beside a choice. */
function Input({ component, context, questionId, label }: { readonly component: SurfaceComponent; readonly context: InterviewContext; readonly questionId: string; readonly label?: string }) {
  const prefix = useId();
  const hint = label === "추가 의견" ? "short" : asText(component.input);
  const value = context.draft[questionId]?.text ?? "";
  const disabled = context.phase === "sending" || context.phase === "sent";
  const common = {
    id: `${prefix}-text`,
    className: FIELD,
    value,
    disabled,
    placeholder: label ?? "직접 입력",
    onChange: (event: { readonly currentTarget: { readonly value: string } }) => context.onText(questionId, event.currentTarget.value),
  };
  return (
    <div className="interview-input flex flex-col gap-1">
      {label === undefined ? null : <label className="text-xs text-mute" htmlFor={common.id}>{label}</label>}
      {hint === "long" ? <textarea {...common} rows={3} /> : <input {...common} type={hint === "number" ? "number" : hint === "date" ? "date" : "text"} />}
    </div>
  );
}

function Question({ surface, component, context }: ComponentProps<InterviewContext>) {
  const id = asText(component.questionId);
  const kind = asText(component.kind) === "choice" ? "choice" : "text";
  const text = textOf(surface, component, "text");
  const required = component.required === true;
  const closed = context.answered.has(id) || (context.open !== undefined && !context.open.has(id));
  return (
    <section className="interview-question flex flex-col gap-1" data-interview-question={id}>
      <p className="m-0 flex flex-wrap items-baseline gap-2 text-sm text-ink">
        <span className="min-w-0">{text}</span>
        {required ? <span className={cx(CHIP, "text-mute")}>필수</span> : null}
      </p>
      {closed ? (
        <span className={cx(CHIP, "self-start text-ok")}>답변함</span>
      ) : kind === "choice" ? (
        <>
          <Options surface={surface} component={component} context={context} />
          <Input component={component} context={context} questionId={id} label="추가 의견" />
        </>
      ) : (
        <Input component={component} context={context} questionId={id} />
      )}
    </section>
  );
}

/** One option on its own, for a surface that lists options as components beside a question. */
function Option({ surface, component, context }: ComponentProps<InterviewContext>) {
  const preview = resolve(surface, component.preview);
  return (
    <div className={cx(OPTION_ROW, "border-hair bg-paper")}>
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
        <span className="font-semibold text-ink">{textOf(surface, component, "label")}</span>
        <span className="min-w-0 text-mute">{textOf(surface, component, "result")}</span>
        {component.recommended === true ? <span className="rounded-full bg-brand px-1.5 font-mono text-xs text-on-brand">추천</span> : null}
      </span>
      {isRecord(preview) && typeof preview.type === "string" ? (
        <ReportPicture picture={preview as unknown as Picture} ticketId={context.ticketId} readFile={context.readFile} />
      ) : null}
    </div>
  );
}

function FreeText({ surface, component, context }: ComponentProps<InterviewContext>) {
  const placeholder = textOf(surface, component, "placeholder");
  return <Input component={component} context={context} questionId={asText(component.questionId)} label={placeholder === "" ? undefined : placeholder} />;
}

function AnswerState({ surface, component }: ComponentProps<InterviewContext>) {
  const state = textOf(surface, component, "state");
  const by = textOf(surface, component, "by");
  return <p className="m-0 text-xs text-mute" data-answer-state={state}>{by === "" ? state : `${state} · ${by}`}</p>;
}

const PHASE_CHIP: Readonly<Record<string, string>> = { editing: "답변 대기", sending: "보내는 중", sent: "답변함", failed: "보내지 못함" };

function Interview({ surface, component, render, context }: ComponentProps<InterviewContext>) {
  const title = textOf(surface, component, "title");
  const children = resolve(surface, component.children);
  // Nothing left open reads answered, even before the Ticket's list comes back.
  const waiting = openQuestions(surface, context.open, context.answered).length;
  const phase = waiting === 0 ? "sent" : typeof context.phase === "string" ? context.phase : "failed";
  return (
    <section className="interview-card flex flex-col gap-2" data-interview-state={phase}>
      <header className="interview-head flex items-baseline gap-2">
        {title === "" ? <span className="min-w-0 flex-1 text-sm font-semibold text-ink">질문</span> : <h3 className="m-0 min-w-0 flex-1 text-sm font-semibold text-ink">{title}</h3>}
        <span className={cx(CHIP, phase === "failed" ? "text-error" : phase === "sent" ? "text-ok" : "text-mute")} role="status" aria-live="polite">{PHASE_CHIP[phase]}</span>
      </header>
      {Array.isArray(children) ? children.map((child) => (typeof child === "string" ? <div key={child}>{render(child)}</div> : null)) : null}
    </section>
  );
}

/** The submit the core bound to `/state/canSubmit`: the stored false is its starting point, the draft decides from here. */
function Submit({ surface, component, context }: ComponentProps<InterviewContext>) {
  const questions = openQuestions(surface, context.open, context.answered);
  const reason = questions.length === 0 ? undefined : missingReason(questions, surface, context.draft);
  const disabled = context.phase === "sending" || context.phase === "sent" || questions.length === 0 || reason !== undefined;
  const stored = textOf(surface, component, "label");
  const label = context.phase === "sending" ? "보내는 중…" : stored === "" ? "답변 보내기" : stored;
  const id = useId();
  return (
    <div className="interview-submit flex flex-col gap-1 phone:gap-2 desktop:flex-row desktop:items-center">
      <button
        type="submit"
        className="interview-send rounded-sm border border-brand bg-brand px-3 py-1 text-sm font-semibold text-on-brand phone:min-h-(--target) disabled:cursor-not-allowed disabled:opacity-50"
        disabled={disabled}
        aria-describedby={reason === undefined ? undefined : `${id}-reason`}
      >
        {label}
      </button>
      {reason === undefined ? null : <p id={`${id}-reason`} className="m-0 text-xs text-mute" role="status">{reason}</p>}
      {typeof context.phase === "object" ? (
        <span className="interview-failed flex flex-wrap items-center gap-2 text-xs text-error">
          <span>보내지 못했습니다: {context.phase.failed}</span>
          <button type="button" className="rounded-sm border border-error px-2 py-0.5 text-xs text-error phone:min-h-(--target)" onClick={context.onRetry}>다시 보내기</button>
        </span>
      ) : null}
    </div>
  );
}

/** The six components the interview catalog declares and the props each draws; a name outside this map drops the
 * surface whole. The props match the core's interview catalog, as the report registry does with `report-catalog.test.ts`. */
export const INTERVIEW_REGISTRY: SurfaceRegistry<InterviewContext> = {
  Interview: { props: ["title", "children"], draw: Interview },
  Question: {
    props: ["questionId", "kind", "text", "options", "selection", "value", "input", "state", "blocking", "required", "recommended"],
    draw: Question,
  },
  Option: { props: ["key", "label", "result", "recommended", "preview"], draw: Option },
  FreeText: { props: ["questionId", "value", "placeholder"], draw: FreeText },
  AnswerState: { props: ["state", "answeredAt", "by"], draw: AnswerState },
  Submit: { props: ["label", "enabled"], draw: Submit },
};

const FALLBACK_NOTE = "구조화된 부분을 표시할 수 없습니다.";

/** The interview surface, or the whole-surface note when its catalog or a component is not one this page knows. */
export function InterviewForm({ messages, draft, open, answered, phase, ticketId, readFile, onChoose, onText, onSubmit, onRetry, formRef }: {
  readonly messages: SurfaceMessages | undefined;
  readonly draft: InterviewDraft;
  readonly open: ReadonlySet<string> | undefined;
  readonly answered: ReadonlySet<string>;
  readonly phase: InterviewPhase;
  readonly ticketId?: string | undefined;
  readonly readFile?: ReadFile | undefined;
  readonly onChoose: (questionId: string, option: { readonly key: string; readonly label: string }) => void;
  readonly onText: (questionId: string, text: string) => void;
  readonly onSubmit: () => void;
  readonly onRetry: () => void;
  readonly formRef?: Ref<HTMLFormElement> | undefined;
}) {
  const surface = readSurface(messages, INTERVIEW_CATALOG, Object.keys(INTERVIEW_REGISTRY));
  const questions = surface === undefined ? [] : openQuestions(surface, open, answered);
  const canSubmit = surface !== undefined && questions.length > 0 && missingReason(questions, surface, draft) === undefined;
  const send = () => {
    if (phase === "editing" || typeof phase === "object") onSubmit();
  };
  return (
    <form
      ref={formRef}
      tabIndex={-1}
      className="interview-form flex flex-col gap-2 rounded-sm border border-hair bg-paper px-3 py-2 outline-none focus-visible:border-brand"
      onSubmit={(event) => {
        event.preventDefault();
        // Enter from a control rather than the button: the same guard as the disabled button, because a browser's
        // implicit submission does not click a disabled one.
        if (canSubmit) send();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.defaultPrevented) return;
        const target = event.target as { readonly tagName?: string } | null;
        if (target?.tagName === "TEXTAREA" || target?.tagName === "BUTTON") return;
        if (!canSubmit) return;
        event.preventDefault();
        send();
      }}
    >
      <SurfaceFrame
        messages={messages}
        catalogId={INTERVIEW_CATALOG}
        registry={INTERVIEW_REGISTRY}
        context={{ draft, open, answered, phase, ticketId, readFile, onChoose, onText, onSubmit, onRetry }}
        fallback={<p className="m-0 text-xs text-faint">{FALLBACK_NOTE}</p>}
      />
    </form>
  );
}

/**
 * The card a Report row draws: the draft a person writes, the send, and the one retry key per distinct answer set. The
 * request is named and its answers snapshotted *before* it leaves, so a lost response retries the same request rather
 * than a second answer. On a success only the questions it sent close; any still open stay editable, and the chip reads
 * 답변함 only when nothing is left. On a failure the choice stays and 다시 보내기 resends the same request.
 */
export function InterviewCard({ messages, open, ticketId, readFile, onAnswer, newId }: {
  readonly messages: SurfaceMessages | undefined;
  readonly open?: readonly string[] | undefined;
  readonly ticketId?: string | undefined;
  readonly readFile?: ReadFile | undefined;
  readonly onAnswer: (answers: readonly InterviewAnswer[], clientMessageId: string) => Promise<void>;
  readonly newId: () => string;
}) {
  const [draft, setDraft] = useState<InterviewDraft>({});
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const [phase, setPhase] = useState<InterviewPhase>("editing");
  const attempt = useRef<{ readonly key: string; readonly id: string; readonly answers: readonly InterviewAnswer[] } | undefined>(undefined);
  const formRef = useRef<HTMLFormElement>(null);
  const openSet = open === undefined ? undefined : new Set(open);
  const surface = readSurface(messages, INTERVIEW_CATALOG, Object.keys(INTERVIEW_REGISTRY));
  const questions = surface === undefined ? [] : openQuestions(surface, openSet, answered);
  const answers = questions
    .map((component) => ({ questionId: asText(component.questionId), text: answerText(draft[asText(component.questionId)]) }))
    .filter((answer) => answer.text !== "");
  // The same rule the Submit button draws: a required open question left empty keeps any send off.
  const canSend = surface !== undefined && questions.length > 0 && missingReason(questions, surface, draft) === undefined && answers.length > 0;
  const send = (request: { readonly key: string; readonly id: string; readonly answers: readonly InterviewAnswer[] }) => {
    setPhase("sending");
    onAnswer(request.answers, request.id).then(
      () => {
        const sent = new Set([...answered, ...request.answers.map((answer) => answer.questionId)]);
        setAnswered(sent);
        // A sent answer leaves no typed draft behind; the picked option stays as what was sent.
        setDraft((current) =>
          Object.fromEntries(
            Object.entries(current).map(([id, entry]) => [
              id,
              { ...(entry.choice === undefined ? {} : { choice: entry.choice }), text: request.answers.some((answer) => answer.questionId === id) ? "" : entry.text },
            ]),
          ),
        );
        const remaining = surface === undefined ? 0 : openQuestions(surface, openSet, sent).length;
        setPhase(remaining === 0 ? "sent" : "editing");
        formRef.current?.focus();
      },
      (error: unknown) => setPhase({ failed: message(error) }),
    );
  };
  const submit = () => {
    if (phase === "sending" || phase === "sent" || !canSend) return;
    const key = JSON.stringify(answers);
    // Recorded before the request: a response that never arrives still names the same trigger on retry.
    const request = attempt.current?.key === key ? attempt.current : { key, id: newId(), answers };
    attempt.current = request;
    send(request);
  };
  // A retry is the failed request itself, never the draft as it stands now: editing clears the failure (below), so a
  // changed draft goes through the normal submit and its required-question guard instead.
  const retry = () => {
    const failed = attempt.current;
    if (typeof phase !== "object" || failed === undefined) return;
    send(failed);
  };
  const edit = (change: (current: InterviewDraft) => InterviewDraft) => {
    setDraft(change);
    setPhase((current) => (typeof current === "object" ? "editing" : current));
  };
  return (
    <InterviewForm
      messages={messages}
      draft={draft}
      open={openSet}
      answered={answered}
      phase={phase}
      ticketId={ticketId}
      readFile={readFile}
      onChoose={(questionId, choice) => edit((current) => ({ ...current, [questionId]: { choice, text: current[questionId]?.text ?? "" } }))}
      onText={(questionId, text) => edit((current) => ({ ...current, [questionId]: { ...current[questionId], text } }))}
      onSubmit={submit}
      onRetry={retry}
      formRef={formRef}
    />
  );
}
