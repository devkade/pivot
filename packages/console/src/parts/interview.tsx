// Ticket choices stage in the composer. Main's inline controls answer the displayed record directly. The Interview
// catalog's six components are `@a2ui/react` implementations over their `@pivot/a2ui` schemas, drawn through the same
// frame a Report's surface uses (parts/a2ui.tsx); the draft and the callbacks stay the Console's own state and the
// host's answer API.
import { createContext, useContext, useId, useState, type Ref } from "react";
import { createComponentImplementation, type ReactA2uiComponentProps } from "@a2ui/react";
import { Catalog, type SurfaceModel } from "@a2ui/web_core";
import { INTERVIEW_COMPONENTS } from "@pivot/a2ui";
import { answerTextOf, SURFACE_CATALOGS } from "@pivot/extension-api/surface";
import { cx } from "../lib/cx.ts";
import { useStore } from "../lib/hooks.ts";
import { stagedChoice, type InterviewAnswer } from "../state/actions/answer.ts";
import type { Picture, StoredSurface } from "../state/types.ts";
import { A2uiFrame, surfaceModel, type SurfaceCatalog } from "./a2ui.tsx";
import { ReportPicture, type ReadFile } from "./picture.tsx";
import { asText, isRecord } from "./surface.tsx";
import { Markdown } from "./markdown.tsx";

export const DECLINE_OPTION = { key: "", label: "선택 안함", result: "" };
export interface InterviewDraftEntry {
  readonly choice?: { readonly key: string; readonly label: string };
  readonly text: string;
}
export type InterviewDraft = Readonly<Record<string, InterviewDraftEntry>>;
export type InterviewPhase = "editing" | "sending" | "sent" | { readonly failed: string };
export const answerText = (entry: InterviewDraftEntry | undefined): string => {
  return answerTextOf(entry?.choice?.label, entry?.text);
};

/** A question a Report asked, as its Interview surface holds it. */
export interface AskedQuestion {
  readonly id: string;
  readonly text: string;
  readonly blocking: boolean;
}

/** One prop of a stored Interview component, with its `@path` binding resolved against the surface's data model. */
function resolvedProp(model: SurfaceModel<never>, value: unknown): unknown {
  if (isRecord(value) && typeof value["@path"] === "string") return model.dataModel.get(value["@path"] as string);
  return value;
}

/**
 * The questions a Report's Interview asked, in the order it asked them: what a folded group still has to say, and what
 * its pointer card waits on. An unreadable surface asked nothing this page can name.
 */
export function askedQuestions(messages: StoredSurface | undefined): readonly AskedQuestion[] {
  const model = surfaceModel(messages, interviewCatalog);
  if (model === undefined) return [];
  const questions: AskedQuestion[] = [];
  for (const component of model.componentsModel.values) {
    if (component.type !== "Question") continue;
    const props = component.properties as Record<string, unknown>;
    const id = asText(props.questionId);
    if (id === "") continue;
    questions.push({ id, text: asText(resolvedProp(model as SurfaceModel<never>, props.text)), blocking: props.blocking === true });
  }
  return questions;
}

/** Accent a brief ask and keep longer stored questions intact without guessing at sentence boundaries. */
export function QuestionText({ text, required }: { readonly text: string; readonly required?: boolean }) {
  const brief = text.length <= 100 && !text.includes("\n");
  return <div className={cx("prose text-base text-ink [overflow-wrap:anywhere]", brief && "border-l-2 border-brand pl-3 font-semibold")}>
    <Markdown text={text} />
    {required ? <span className="text-xs font-normal text-mute">필수</span> : null}
  </div>;
}

interface InterviewContext {
  readonly direct?: {
    readonly question: { readonly text: string; readonly number?: number };
    readonly sendMain: ((text: string, id: string, optionKey?: string) => Promise<boolean>) | undefined;
  } | undefined;
  readonly document: boolean;
  readonly draft: InterviewDraft;
  readonly open: ReadonlySet<string> | undefined;
  readonly answered: ReadonlySet<string>;
  readonly phase: InterviewPhase;
  readonly ticketId: string | undefined;
  readonly readFile: ReadFile | undefined;
  readonly onChoose?: ((questionId: string, option: { readonly key: string; readonly label: string }) => void) | undefined;
  readonly onFocusQuestion: ((questionId: string) => void) | undefined;
  /** Whether any of the surface's Questions still waits for an answer. */
  readonly waiting: boolean;
}

const InterviewDraw = createContext<InterviewContext>({
  document: false, draft: {}, open: undefined, answered: new Set(), phase: "editing", ticketId: undefined, readFile: undefined, onChoose: () => undefined, onFocusQuestion: undefined, waiting: false,
});

/** One Question: its text, its choices and the none-of-these option; a closed question keeps its text and shows no control. */
function QuestionDraw({ props }: { readonly props: Record<string, unknown> }) {
  const context = useContext(InterviewDraw);
  const prefix = useId();
  const id = asText(props.questionId);
  const text = asText(props.text);
  const options = props.options;
  const { direct } = context;
  const [comment, setComment] = useState("");
  const [phase, setPhase] = useState<InterviewPhase>("editing");
  const disabled = phase !== "editing";
  const send = async (answer: string, optionKey?: string) => {
    if (disabled || !answer.trim() || !direct?.sendMain) return;
    setPhase("sending");
    try {
      if (await direct.sendMain(answer.trim(), id, optionKey)) {
        setComment("");
        setPhase("sent");
      } else setPhase("editing");
    } catch {
      setPhase("editing");
    }
  };
  const closed = context.answered.has(id) || (context.open !== undefined && !context.open.has(id));
  return (
    <section className="interview-question flex flex-col gap-2 rounded-sm" data-interview-question={id} tabIndex={closed ? undefined : 0} aria-label={text} onFocus={() => { if (!closed) context.onFocusQuestion?.(id); }}>
      {context.document ? <QuestionText text={direct?.question.number ? `${direct.question.number}. ${text}` : text} required={props.required === true} /> : <p className="m-0 text-sm text-ink">{text}{props.required === true ? <span className="ml-2 text-xs text-mute">필수</span> : null}</p>}
      {closed ? (direct ? null : <span className="text-xs text-ok">답변함</span>) : Array.isArray(options) && options.length > 0 ? (
        <fieldset className="interview-options m-0 flex min-w-0 flex-col gap-1 border-0 p-0" role={direct ? undefined : "radiogroup"} aria-label={text}>
          {[...options, DECLINE_OPTION].map((option, index) => {
            if (!isRecord(option)) return null;
            const key = asText(option.key);
            const label = asText(option.label);
            const shownNumber = key === "" ? undefined : typeof option.number === "number" && Number.isSafeInteger(option.number) && option.number > 0 ? option.number : index + 1;
            const checked = context.draft[id]?.choice?.key === key;
            const control = `${prefix}-${index}`;
            const Title = direct ? "button" : "label";
            return (
              <div key={key} className={cx("interview-option flex items-start gap-2 rounded-sm border px-2 py-1 text-sm phone:min-h-(--target)", checked ? "border-brand bg-page" : "border-hair bg-paper")} data-interview-option={key} data-selected={checked ? "1" : undefined}>
                {!direct && <input id={control} type="radio" value={key} className="m-0 mt-1 accent-[var(--brand)]" name={prefix} checked={checked} disabled={context.phase === "sending"} onChange={() => context.onChoose?.(id, { key, label })} />}
                <div className="min-w-0 flex-1">
                  <Title htmlFor={direct ? undefined : control} type={direct ? "button" : undefined}
                    disabled={direct && disabled} data-option-number={shownNumber}
                    className={cx("flex w-full flex-wrap gap-x-2 text-left", direct && "phone:min-h-(--target)", direct && key && "main-question-option")}
                    onClick={direct ? () => void send(answerTextOf(label, comment), key || undefined) : undefined}><strong>{shownNumber === undefined ? label : `${shownNumber}. ${label}`}</strong><span className="text-mute">{asText(option.result)}</span>{option.recommended === true ? <span className="text-brand">추천</span> : null}</Title>
                  {option.pros && option.cons ? <dl className="m-0 mt-1 grid grid-cols-[auto_1fr] gap-x-2 text-sm">
                    <dt className="text-brand">장점</dt><dd className="m-0">{asText(option.pros)}</dd>
                    <dt className="text-mute">단점</dt><dd className="m-0">{asText(option.cons)}</dd>
                  </dl> : null}
                  {isRecord(option.preview) && typeof option.preview.type === "string" ? <ReportPicture picture={option.preview as unknown as Picture} ticketId={context.ticketId} readFile={context.readFile} /> : null}
                </div>
              </div>
            );
          })}
        </fieldset>
      ) : null}
      {direct && !closed && <form className="main-question-controls flex min-w-0 items-center gap-1" onSubmit={event => { event.preventDefault(); void send(comment); }}>
        <input className="main-question-input min-h-8 min-w-0 flex-1 rounded-sm border border-soft bg-paper px-2 text-sm text-ink phone:min-h-(--target)"
          value={comment} aria-label={`${text} 답`} placeholder={Array.isArray(options) ? "추가 의견 또는 다른 답" : "답을 적어 보내기"}
          disabled={disabled} onChange={event => setComment(event.currentTarget.value)} />
        <button type="submit" className="main-question-send min-h-8 rounded-sm border border-soft px-2 text-sm phone:min-h-(--target)" disabled={disabled || !comment.trim()}>보내기</button>
      </form>}
      {direct && !closed && phase === "sent" && <span className="main-question-sent text-xs text-mute" role="status">답변을 보냈습니다.</span>}
    </section>
  );
}

/** One Interview: the title, the state word, and the Questions the surface lists. */
function InterviewDrawComponent({ props, buildChild }: ReactA2uiComponentProps<Record<string, unknown>>) {
  const context = useContext(InterviewDraw);
  const children = props.children;
  const title = asText(props.title);
  return (
    <section className="interview-card flex flex-col gap-2" data-interview-state={context.waiting ? "editing" : "sent"}>
      {context.document ? (title && <header className="text-sm text-mute">{title}</header>) : <header className="flex items-baseline justify-between gap-2"><strong className="text-sm">{title || "질문"}</strong><span className="text-xs text-mute">{context.waiting ? "아래 채팅에서 답변" : "답변함"}</span></header>}
      {Array.isArray(children) ? children.map((child) => (typeof child === "string" ? <div key={child}>{buildChild(child)}</div> : null)) : null}
    </section>
  );
}

/** The Interview catalog's six components as `@a2ui/react` implementations, by the catalog's component names. */
export const INTERVIEW_REGISTRY = {
  Interview: createComponentImplementation(INTERVIEW_COMPONENTS.Interview, InterviewDrawComponent),
  Question: createComponentImplementation(INTERVIEW_COMPONENTS.Question, QuestionDraw),
  Option: createComponentImplementation(INTERVIEW_COMPONENTS.Option, ({ props }) => (
    <p className="m-0 text-sm">{asText(props.label)} · {asText(props.result)}</p>
  )),
  FreeText: createComponentImplementation(INTERVIEW_COMPONENTS.FreeText, () => null),
  AnswerState: createComponentImplementation(INTERVIEW_COMPONENTS.AnswerState, ({ props }) => (
    <span className="text-xs text-mute">{asText(props.state)}</span>
  )),
  Submit: createComponentImplementation(INTERVIEW_COMPONENTS.Submit, () => null),
};

/** The Interview catalog the page draws with: the Console's implementations over the shared `@pivot/a2ui` schemas. */
export const interviewCatalog: SurfaceCatalog = {
  name: "interview",
  catalog: new Catalog(SURFACE_CATALOGS.interview, "1.0", Object.values(INTERVIEW_REGISTRY)),
};

export function InterviewForm({ direct, document = false, messages, draft, open, answered, phase, ticketId, readFile, onChoose, onFocusQuestion }: {
  readonly messages: StoredSurface | undefined;
  readonly document?: boolean;
  readonly draft: InterviewDraft;
  readonly open: ReadonlySet<string> | undefined;
  readonly answered: ReadonlySet<string>;
  readonly phase: InterviewPhase;
  readonly ticketId?: string | undefined;
  readonly readFile?: ReadFile | undefined;
  readonly direct?: InterviewContext["direct"];
  readonly onChoose?: InterviewContext["onChoose"];
  readonly onFocusQuestion?: (questionId: string) => void;
  readonly onText?: (questionId: string, text: string) => void;
  readonly onSubmit?: () => void;
  readonly onRetry?: () => void;
  readonly formRef?: Ref<HTMLFormElement> | undefined;
}) {
  const waiting = askedQuestions(messages).some((question) => !answered.has(question.id) && (open === undefined || open.has(question.id)));
  const context: InterviewContext = { direct, document, draft, open, answered, phase, ticketId, readFile, onChoose, onFocusQuestion, waiting };
  return (
    <div className={cx("interview-form flex flex-col gap-2", !document && "rounded-sm border border-hair bg-paper px-3 py-2")}>
      <A2uiFrame
        messages={messages}
        surface={interviewCatalog}
        Context={InterviewDraw}
        value={context}
        fallback={direct ? <QuestionText text={direct.question.text} /> : <p className="m-0 text-xs text-faint">구조화된 부분을 표시할 수 없습니다.</p>}
      />
    </div>
  );
}

export function InterviewCard({ document = false, messages, open, ticketId, reportSeq, readFile }: {
  readonly document?: boolean;
  readonly messages: StoredSurface | undefined;
  readonly open?: readonly string[] | undefined;
  readonly ticketId?: string | undefined;
  // The Report this surface came from: a choice staged on another one is drawn as unchosen, so it is picked again here.
  readonly reportSeq?: number | undefined;
  readonly readFile?: ReadFile | undefined;
  readonly onAnswer: (answers: readonly InterviewAnswer[], clientMessageId: string) => Promise<void>;
  readonly newId: () => string;
}) {
  const { state, actions } = useStore("tickets", "composer");
  const draft = Object.fromEntries(askedQuestions(messages).map((question) => {
    const id = question.id;
    const choice = ticketId ? stagedChoice(state, ticketId, { id }, reportSeq) : undefined;
    return [id, { ...(choice ? { choice } : {}), text: "" }];
  }));
  const sending = ticketId !== undefined && [...state.sending].some((key) => key === `ticket:${ticketId}` || key.startsWith(`report:${ticketId}:`));
  return <InterviewForm document={document} messages={messages} draft={draft} open={open === undefined ? undefined : new Set(open)} answered={new Set()} phase={sending ? "sending" : "editing"} ticketId={ticketId} readFile={readFile} onFocusQuestion={(id) => { if (ticketId) actions.selectAnswer(ticketId, id); }} onChoose={(id, choice) => { if (ticketId) actions.chooseAnswer(ticketId, id, choice, reportSeq); }} />;
}
