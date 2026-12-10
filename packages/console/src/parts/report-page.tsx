// A Report as its own document (v29p): who sent it and where it sits in its Ticket's count, its state, the body the
// Executor reported, and below it the one composer. A result Report's composer asks Main for follow-up work; a
// question Report's options sit in the document and its composer sends the picked answer, with an optional note, to
// the Executor. The Report lives in Main's history, where the core admitted it; the document reads Main back until it
// holds it.

import { useEffect, useId, useRef, useState } from "react";
import { cx } from "../lib/cx.ts";
import { useStore } from "../lib/hooks.ts";
import { message } from "../state/actions/context.ts";
import type { InterviewAnswer } from "../state/actions/answer.ts";
import { reportEntry, ticketOf } from "../state/actions/index.ts";
import { askingReportSeq, sameReport } from "../state/inbox.ts";
import { buildRows } from "../state/rows.ts";
import { viewKey } from "../state/store.ts";
import { clock } from "../state/time.ts";
import { stateLabel } from "../state/tools.ts";
import type { SurfaceComponent, View } from "../state/types.ts";
import { Composer } from "./composer.tsx";
import { useReportReaders } from "./conversation.tsx";
import { Icon } from "./icons.tsx";
import { INTERVIEW_CATALOG, INTERVIEW_REGISTRY, openQuestions as stillOpen } from "./interview.tsx";
import { asText, isRecord, readSurface, resolve, type Surface } from "./surface.tsx";
import { ReportContent } from "./transcript.tsx";

type ReportView = View & { kind: "report" };

const META = "font-mono text-xs text-faint";
const CHIP = "report-flag inline-flex min-h-5 items-center rounded-full px-2 text-xs font-medium";
const OK_CHIP = cx(CHIP, "bg-[color-mix(in_oklch,var(--ok)_14%,transparent)] text-ok");
const WARN_CHIP = cx(CHIP, "bg-[color-mix(in_oklch,var(--warn)_14%,transparent)] text-warn");
const BAD_CHIP = cx(CHIP, "bg-error-bg text-error");
const QUIET_CHIP = cx(CHIP, "bg-block text-mute");
// A Report that is not ready must not be quieter than one that is.
const TONE: Readonly<Record<string, string>> = { ready: OK_CHIP, failed: BAD_CHIP, blocked: BAD_CHIP, dropped: BAD_CHIP };

type Pick = { readonly key: string; readonly label: string };
type Phase = "editing" | "sending" | "sent" | { readonly failed: string };

/** The answer a question Report's composer is writing: one pick per question and one note for them all. */
interface AnswerDraft {
  readonly picks: Readonly<Record<string, Pick>>;
  readonly note: string;
  readonly phase: Phase;
  /** What the last send delivered, for the foot that says so. */
  readonly sent: string;
  readonly choose: (questionId: string, pick: Pick) => void;
  readonly write: (note: string) => void;
  readonly submit: () => void;
  readonly retry: () => void;
  readonly ready: boolean;
}

/**
 * What one send carries: each question's picked label, and the note added to the last picked one. A question that
 * offers no options is answered by the note itself.
 */
function answersOf(questions: readonly SurfaceComponent[], picks: AnswerDraft["picks"], note: string): InterviewAnswer[] {
  const extra = note.trim();
  const ids = questions.map((question) => asText(question.questionId));
  const lastPicked = ids.findLast((id) => picks[id] !== undefined);
  const answers: InterviewAnswer[] = [];
  for (const id of ids) {
    const pick = picks[id];
    if (pick !== undefined) answers.push({ questionId: id, text: id === lastPicked && extra !== "" ? `${pick.label} · ${extra}` : pick.label });
    else if (extra !== "" && lastPicked === undefined) answers.push({ questionId: id, text: extra });
  }
  return answers;
}

/** True when every required open question has an answer and at least one does. */
function canSend(questions: readonly SurfaceComponent[], answers: readonly InterviewAnswer[]): boolean {
  if (answers.length === 0) return false;
  return questions.every((question) => question.required !== true || answers.some((answer) => answer.questionId === asText(question.questionId)));
}

/**
 * The draft and the send for a question Report. The request is named and its answers snapshotted before it leaves,
 * so a lost response retries the same request rather than a second answer.
 */
function useAnswer(view: ReportView, questions: readonly SurfaceComponent[]): AnswerDraft {
  const { actions } = useStore();
  const [picks, setPicks] = useState<AnswerDraft["picks"]>({});
  const [note, setNote] = useState("");
  const [phase, setPhase] = useState<Phase>("editing");
  const [sent, setSent] = useState("");
  const attempt = useRef<{ readonly key: string; readonly id: string; readonly answers: readonly InterviewAnswer[] } | undefined>(undefined);
  const answers = answersOf(questions, picks, note);
  const ready = canSend(questions, answers);
  const send = (request: { readonly key: string; readonly id: string; readonly answers: readonly InterviewAnswer[] }) => {
    setPhase("sending");
    actions.answerReport(view, request.answers, request.id).then(
      () => {
        setSent(Object.values(picks).map((pick) => pick.label).join(" · ") || note.trim());
        setNote("");
        setPhase("sent");
      },
      (error: unknown) => setPhase({ failed: message(error) }),
    );
  };
  const unfail = () => setPhase((current) => (typeof current === "object" ? "editing" : current));
  return {
    picks,
    note,
    phase,
    sent,
    ready,
    choose: (questionId, pick) => {
      setPicks((current) => ({ ...current, [questionId]: pick }));
      unfail();
    },
    write: (text) => {
      setNote(text);
      unfail();
    },
    submit: () => {
      if (phase === "sending" || phase === "sent" || !ready) return;
      const key = JSON.stringify(answers);
      const request = attempt.current?.key === key ? attempt.current : { key, id: actions.newAnswerId(), answers };
      attempt.current = request;
      send(request);
    },
    retry: () => {
      if (typeof phase === "object" && attempt.current !== undefined) send(attempt.current);
    },
  };
}

/** The options of one question (v29p's `.q`): native radios, so arrows move between them and the composer sends. */
function QuestionBlock({ surface, question, index, count, closed, draft }: {
  readonly surface: Surface;
  readonly question: SurfaceComponent;
  readonly index: number;
  readonly count: number;
  readonly closed: boolean;
  readonly draft: AnswerDraft;
}) {
  const id = asText(question.questionId);
  const name = useId();
  const text = asText(resolve(surface, question.text));
  const options = resolve(surface, question.options);
  const picked = draft.picks[id];
  const locked = closed || draft.phase === "sending" || draft.phase === "sent";
  return (
    <section className="report-question q mt-1 flex flex-col gap-2 rounded-lg bg-page p-3 [box-shadow:inset_0_0_0_1px_var(--soft)] data-picked:[box-shadow:inset_0_0_0_1px_color-mix(in_oklch,var(--brand)_55%,transparent)]" data-picked={picked !== undefined && !closed ? "" : undefined} data-interview-question={id} aria-label={text}>
      <div className={cx("flex items-center gap-2", META)}>
        <span>{`질문 ${index + 1} / ${count}`}</span>
        {question.required === true ? <span>· 필수</span> : null}
        {closed ? <span className={cx(OK_CHIP, "ml-auto")}>답함</span> : null}
      </div>
      <h3 className="m-0 text-base font-semibold text-ink">{text}</h3>
      {Array.isArray(options) ? (
        <div className="interview-options flex flex-col gap-1" role="radiogroup" aria-label={text}>
          {options.map((option, at) => {
            if (!isRecord(option)) return null;
            const key = asText(option.key);
            const label = asText(option.label);
            const result = asText(option.result);
            const checked = picked?.key === key;
            return (
              <label
                // biome-ignore lint/suspicious/noArrayIndexKey: options are positional in the source.
                key={at}
                data-interview-option={key}
                data-selected={checked ? "1" : undefined}
                className={cx("interview-option opt relative flex items-start gap-3 rounded-sm px-2 py-2 phone:min-h-(--target) has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-brand", checked ? (closed ? "bg-[color-mix(in_oklch,var(--ok)_12%,transparent)]" : "bg-[color-mix(in_oklch,var(--brand)_14%,transparent)]") : !locked && "hover:bg-block", locked ? "cursor-default" : "cursor-pointer")}
              >
                {/* The real radio stays underneath for the keyboard and the form; the ring beside it is what shows. */}
                <input
                  type="radio"
                  className="peer pointer-events-none absolute opacity-0"
                  name={name}
                  value={key}
                  checked={checked}
                  disabled={locked}
                  onChange={() => draft.choose(id, { key, label })}
                />
                <span
                  className={cx(
                    "radio relative mt-0.5 size-4 flex-none rounded-full [box-shadow:inset_0_0_0_1px_var(--line)] peer-checked:after:absolute peer-checked:after:inset-1 peer-checked:after:rounded-full",
                    closed ? "peer-checked:[box-shadow:inset_0_0_0_2px_var(--ok)] peer-checked:after:bg-ok" : "peer-checked:[box-shadow:inset_0_0_0_2px_var(--brand)] peer-checked:after:bg-brand",
                  )}
                  aria-hidden="true"
                />
                <span className="flex min-w-0 flex-col">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                    {label}
                    {option.recommended === true ? <span className={cx(CHIP, "bg-block text-brand")}>권장</span> : null}
                  </span>
                  {result === "" ? null : <span className="text-sm text-mute">{result}</span>}
                </span>
              </label>
            );
          })}
        </div>
      ) : closed ? null : (
        <p className="m-0 text-sm text-mute">아래 입력란에 답을 적어 보내 주세요.</p>
      )}
    </section>
  );
}

/** The composer a question Report answers through: to its Executor, with the picked answer and an optional note. */
function AnswerFoot({ view, draft }: { readonly view: ReportView; readonly draft: AnswerDraft }) {
  const inputId = useId();
  const picked = Object.values(draft.picks).map((pick) => pick.label).join(" · ");
  if (draft.phase === "sent") {
    return (
      <div className="report-sent mx-auto flex w-full max-w-180 items-center gap-2 border-t border-hair py-2 text-sm">
        <span className={OK_CHIP}>전달됨</span>
        <span className={cx("min-w-0 truncate", META)}>{`${view.ticketId} Executor · ${draft.sent}`}</span>
      </div>
    );
  }
  return (
    <form
      className="composer answer-composer flex flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        draft.submit();
      }}
    >
      <div className="composer-frame cmp relative mx-auto my-0 flex w-full max-w-180 flex-col gap-1 rounded-lg bg-page p-2 [box-shadow:inset_0_0_0_1px_var(--soft)]">
        <label className="composer-label sr-only" htmlFor={inputId}>{`${view.ticketId} Executor에게 답변`}</label>
        <div className="composer-head flex flex-wrap items-center gap-2">
          <span className="target-chip composer-to rounded-full bg-[color-mix(in_oklch,var(--brand)_14%,transparent)] px-2 text-xs leading-5 font-medium text-brand">{`→ ${view.ticketId} Executor`}</span>
          {picked === "" ? null : <span className="answer-picked rounded-full bg-block px-2 text-xs leading-5 text-ink">{`고른 답 · ${picked}`}</span>}
        </div>
        <div className="cmp-row flex items-end gap-1">
          <textarea
            id={inputId}
            className="composer-input answer-note block max-h-80 min-h-7 min-w-0 flex-1 resize-none overflow-y-auto border-none bg-transparent px-0.5 py-1 text-sm leading-5 text-ink placeholder:text-faint focus:outline-none"
            rows={1}
            value={draft.note}
            placeholder="덧붙일 말 (선택) · 예: 부록에는 연도별로 묶어 주세요."
            disabled={draft.phase === "sending"}
            onChange={(event) => draft.write(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              draft.submit();
            }}
          />
          <button
            type="submit"
            className={cx("composer-send answer-send grid size-7 flex-none place-items-center rounded-sm bg-brand text-on-brand disabled:opacity-60 phone:size-(--target)", draft.phase === "sending" && "sending animate-spin-fast")}
            aria-label="답변 보내기"
            title="답변 보내기"
            disabled={!draft.ready || draft.phase === "sending"}
          >
            <Icon name="arrow-up" size={16} />
          </button>
        </div>
        <div className="composer-foot flex min-w-0 items-center gap-2">
          <span className={cx("composer-hints min-w-0 truncate", META)}>
            {draft.ready ? "Enter 보내기 · Shift+Enter 줄바꿈 · 보내면 이 질문도 처리됩니다" : "위에서 답을 고르면 보낼 수 있습니다 · 보내면 이 질문도 처리됩니다"}
          </span>
          {typeof draft.phase === "object" ? (
            <span className="composer-error flex min-w-0 flex-1 items-center gap-2 font-mono text-xs text-error">
              <span className="min-w-0 truncate">{`보내지 못했습니다: ${draft.phase.failed}`}</span>
              <button type="button" className="answer-retry rounded-sm px-2 text-xs text-error [box-shadow:inset_0_0_0_1px_currentColor]" onClick={draft.retry}>다시 보내기</button>
            </span>
          ) : null}
        </div>
      </div>
    </form>
  );
}

/** The document of one Report, and under it the composer that follows it up or answers it. */
export function ReportPage({ view }: { readonly view: ReportView }) {
  const key = viewKey(view);
  const { store, state, actions } = useStore("tickets", "inbox-marks", ["conversation", "main"], ["ticket", view.ticketId]);
  const { readFile, openQuestions } = useReportReaders(actions, state);
  const entry = reportEntry(state, view);
  const missing = entry === undefined;

  // Main is followed for as long as the document is open: the Report's arrival is one of its entries.
  useEffect(() => actions.watch(view), [actions, view]);
  // The arrival may sit before the window Main has read; read back until it is in, while this document is open.
  useEffect(() => {
    if (!missing) return;
    let open = true;
    // A failed page leaves the document saying it is still loading; reopening it reads again.
    actions.readMainBack(() => reportEntry(store.state, view) !== undefined, () => open).catch(() => undefined);
    return () => {
      open = false;
    };
  }, [actions, store, view, missing]);
  // Drawn is read: once per document.
  const read = useRef<string>(undefined);
  useEffect(() => {
    if (missing || read.current === key) return;
    read.current = key;
    actions.reportRead(view);
  }, [actions, key, view, missing]);

  const ticket = ticketOf(state, view);
  const report = entry?.report;
  const handled = state.inbox.marks[view.ticketId]?.handled;
  const isHandled = handled !== null && handled !== undefined && report?.receivedAt !== undefined && sameReport(handled, { seq: view.seq, receivedAt: report.receivedAt });
  // The Report still waits on an answer while one of the questions it asked is open: reading it does not answer it.
  const asking = entry !== undefined && (ticket?.questions ?? []).some((question) => askingReportSeq([entry], view.ticketId, question.id) === view.seq);
  const row = entry === undefined ? undefined : buildRows([entry]).rows[0];
  const surface = readSurface(row?.reportInterview, INTERVIEW_CATALOG, Object.keys(INTERVIEW_REGISTRY));
  const questions = surface === undefined ? [] : [...surface.components.values()].filter((component) => component.component === "Question");
  const openList = openQuestions(view.ticketId);
  const open = surface === undefined ? [] : stillOpen(surface, openList === undefined ? undefined : new Set(openList), new Set());
  const draft = useAnswer(view, open);
  // The document answers its own questions; a Report whose Interview this page cannot read keeps the old card.
  const answering = surface !== undefined && (asking || draft.phase === "sent");
  const body = row === undefined ? undefined : answering ? { ...row, reportInterview: undefined } : row;
  const flag = isHandled && !asking ? <span className={cx(CHIP, "text-ok [box-shadow:inset_0_0_0_1px_var(--soft)]")}>처리됨</span>
    : asking ? <span className={WARN_CHIP}>답변 필요</span>
    : report === undefined ? null
    : <span className={TONE[report.state] ?? QUIET_CHIP}>{report.state === "ready" ? "완료 보고" : stateLabel(report.state)}</span>;
  // v29p's order: the lead, then what the Report waits on (the gate and its questions), then its sections.
  const waitsOn = (
    <>
      {asking ? (
        <div className="report-gate gate-banner mt-1 flex items-start gap-3 rounded-sm bg-page py-2 pr-3 pl-4 text-sm [box-shadow:inset_0_0_0_1px_var(--soft),inset_3px_0_0_color-mix(in_oklch,var(--warn)_60%,transparent)]" role="note">
          <span className="mt-0.5 flex-none text-warn"><Icon name="warn" size={18} /></span>
          <span className="flex flex-col">
            <strong className="font-semibold text-warn">읽음 ≠ 답변</strong>
            <span className="text-ink">확인함으로 닫을 수 없습니다. 하나를 고르고 아래에서 보내 주세요.</span>
          </span>
        </div>
      ) : null}
      {answering && surface !== undefined
        ? questions.map((question, index) => (
            <QuestionBlock
              key={asText(question.questionId)}
              surface={surface}
              question={question}
              index={index}
              count={questions.length}
              closed={!open.includes(question)}
              draft={draft}
            />
          ))
        : null}
    </>
  );

  return (
    <div className="report-page flex min-h-0 flex-1 flex-col" data-report-view={key}>
      <div className="report-scroller flex-1 overflow-y-auto">
        <article className="report-doc th mx-auto flex w-full max-w-180 flex-col px-5 pt-5 pb-6 phone:px-4 phone:pt-2" aria-label={`${view.ticketId} Report #${view.seq}`}>
          <header className="report-doc-head flex flex-col">
            <h2 className="m-0 text-lg leading-[1.35] font-semibold tracking-[-0.012em] text-ink">{ticket?.title || view.ticketId}</h2>
            <p className="m-0 mt-2 flex items-baseline gap-2">
              <span className="text-sm font-medium text-ink">{`${view.ticketId} Executor`}</span>
              {report?.receivedAt === undefined ? null : <time className={cx("ml-auto", META)} dateTime={new Date(report.receivedAt).toISOString()}>{clock(report.receivedAt, Date.now())}</time>}
            </p>
            <p className={cx("m-0", META)}>{`to you · via Main · Report #${view.seq}`}</p>
            <div className="report-flags flex flex-wrap gap-2 pt-3">{flag}</div>
          </header>
          {body === undefined ? (
            <p className={cx("report-missing m-0 py-7 text-center", META)}>
              {state.conversations.get("main")?.exhausted === true ? "Main 기록에 이 보고가 없습니다" : "Main 기록에서 이 보고를 불러오는 중…"}
            </p>
          ) : (
            <div className="report-body mt-3 flex flex-col gap-3 text-base">
              <ReportContent row={body} markdownKey={`${key}:${body.key ?? body.id}`} readFile={readFile} openQuestions={openQuestions} answerInterview={actions.answerInterview} newAnswerId={actions.newAnswerId} afterLead={waitsOn} />
            </div>
          )}
        </article>
      </div>
      <div className="report-foot docfoot flex-none bg-paper">
        {answering ? (
          <div className="px-5 pt-2 pb-[calc(12px+env(safe-area-inset-bottom))] phone:px-3">
            <AnswerFoot view={view} draft={draft} />
          </div>
        ) : asking ? null : (
          <div className="center-composer">
            <Composer view={view} />
          </div>
        )}
      </div>
    </div>
  );
}
