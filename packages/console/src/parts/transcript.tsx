// Draws the rows the model built. A row's level is its override or its default. A shut run builds no body;
// counts and errors stay visible at every level. Cards and thoughts inside an open run start shut, except
// errored cards. A shut thought shows only its label and size, never an excerpt.

import { answerTextOf } from "@pivot/extension-api/surface";
import { Fragment, type MouseEventHandler, type ReactNode, useState } from "react";
import { cx } from "../lib/cx.ts";
import { CHEVRON_CLASS, REPORT_TEXT_CLASS, SUMMARY_CLASS } from "../lib/classes.ts";
import { isResult, reportTitle } from "../state/inbox.ts";
import { defaultLevel, formatUsage, reportKind, reportKindWord, type ReportKind, shortModel, thinkingLabel } from "../state/model.ts";
import type { MainDecision, MainQuestion, Row, RunSummary, ThoughtItem, ToolItem } from "../state/rows.ts";
import type { StreamingAnswer } from "../state/types.ts";
import { ago, clock, duration } from "../state/time.ts";
import { clipBody, prettyArgs } from "../state/tools.ts";
import { Markdown, MarkdownTicket } from "./markdown.tsx";
import { ReportPicture, type ReadFile, UnreadablePicture } from "./picture.tsx";
import { askedQuestions, InterviewCard, QuestionText } from "./interview.tsx";
import { ReportSurface } from "./report-surface.tsx";
import { useStatusEmphasis } from "./surface.tsx";
import type { InterviewAnswer } from "../state/actions/answer.ts";
import type { Question } from "../state/types.ts";

const ICONS = { running: "\u25cc", done: "\u2713", error: "\u2717", thinking: "\u2235" };
const STATUS_STYLE = { running: "inline-block animate-spin-slow text-ink", done: "text-ok", error: "text-error", thinking: "text-mute" };
// A Report that is not ready must not be quieter than one that is.
const REPORT_TONE: Readonly<Record<string, string>> = { failed: "failed", faulted: "failed", blocked: "blocked", attention: "attention", ready: "ready", progress: "progress" };

const MONO = "font-mono text-xs leading-auto";
const STAMP = cx("ts tabular-nums text-faint", MONO);
const COLUMN = "flex flex-col gap-1";
const ROW = "row relative";
const CODE = "code m-0 max-h-80 overflow-auto whitespace-pre-wrap [word-break:break-word] rounded-sm bg-page px-3 py-2 font-mono text-xs leading-[1.6]";
const THOUGHT = "thought border-l-2 border-hair pl-3";

/** The accent a Ticket's reports are drawn in: one of five, from the id, so the same Ticket is the same colour every
 * time and no colour is a state's (red, amber and green belong to error, a wait and a finish). A Report that names no
 * Ticket takes the neutral one. */
const TICKET_ACCENTS = 5;
function accentClass(ticketId: string | undefined): string {
  if (ticketId === undefined) return "ticket-accent-0";
  let hash = 0;
  for (const character of ticketId) hash = (hash * 31 + (character.codePointAt(0) ?? 0)) % 1_000_003;
  return `ticket-accent-${(hash % TICKET_ACCENTS) + 1}`;
}

/** Who spoke, as the mark beside their name is drawn: the person, Main, or a Ticket's Executor. */
type Speaker = "you" | "main" | "executor";

/** Who answers in a conversation, as each of its turns' heads names them. */
export interface SpeakerName {
  readonly name: string;
  readonly kind: Speaker;
}

interface CardProps {
  readonly cards: ReadonlyMap<string, boolean>;
  readonly onCard: (itemId: string, open: boolean) => void;
  readonly now?: number;
}

type ToggleRow = (rowKey: string, role: string | undefined, kind: "steps" | "thought" | "report-group") => void;

interface RowProps {
  readonly row: Row;
  readonly now?: number;
  /** Names this row's growing Markdown store: a view and an entry, stable across chunks. */
  readonly markdownKey?: string;
  /** Who answers in this conversation, as a turn's head names it: Main, or a Ticket's Executor. */
  readonly speaker?: SpeakerName;
}

interface FoldProps extends RowProps {
  readonly level: string;
  readonly onToggle: ToggleRow;
}

interface RowListProps extends CardProps {
  readonly rows: readonly Row[];
  readonly overrides: ReadonlyMap<string, string>;
  readonly runningRowId?: string;
  readonly onToggle: ToggleRow;
  /** The view these rows belong to; with an entry's key it names a Markdown store. */
  readonly cacheKey?: string;
  /** What a slash command placed after the row of this key. */
  readonly after?: (rowKey: string) => ReactNode;
  /** Reads a file a Report's file picture names; absent, that card says it cannot open one. */
  readonly readFile?: ReadFile;
  /** The Ticket's open question ids; a missing one is answered, so an Interview card draws it as answered. */
  readonly openQuestions: (ticketId: string | undefined) => readonly string[] | undefined;
  /** The Ticket's open question records, for a Report that asked before Interviews existed. */
  readonly ticketQuestions: (ticketId: string | undefined) => readonly Question[] | undefined;
  /** Sends one Interview card's answers; the card names the retry key, and a repeat is a duplicate in the core. */
  readonly answerInterview: (ticketId: string, answers: readonly InterviewAnswer[], clientMessageId: string) => Promise<void>;
  readonly newAnswerId: () => string;
  /** Sends a message to Main, as its composer does; absent in a bare test draw that checks card structure only. */
  readonly sendMain?: (text: string, mainQuestionId: string) => Promise<boolean>;
  /** Opens a Report's own document; absent, a Report row draws no link to it. */
  readonly onOpenReport?: (ticketId: string, seq: number) => void;
  readonly ticketNames?: ReadonlyMap<string, { readonly title?: string; readonly displayId?: string }>;
  /** Who answers in this conversation, as a turn's head names it: Main, or a Ticket's Executor. */
  readonly speaker?: SpeakerName;
}

function Stamp({ at, now, footer }: { at: number; now?: number; footer?: boolean }) {
  return <time className={cx(STAMP, "flex-none", !footer && "ml-2")} dateTime={at ? new Date(at).toISOString() : undefined}>{clock(at, now ?? at)}</time>;
}

/** A turn's head: the mark of who spoke, their name in their own accent, and when, at the right end. A person's message
 * and Main's answer are told apart by this line and its colour, not by a chat bubble's side or shape. */
function TurnHead({ who, kind = "executor", tag, at, now }: { readonly who: string; readonly kind?: Speaker; readonly tag?: string | undefined; readonly at: number; readonly now?: number | undefined }) {
  return (
    <div className="turn-head flex min-w-0 items-baseline gap-2">
      <SpeakerMark who={who} kind={kind} />
      <span className={cx("turn-who flex-none font-medium speaker", `speaker-${kind}`, MONO)}>{who}</span>
      <Tag label={tag} />
      <span className="ml-auto flex-none"><Stamp at={at} now={now} footer /></span>
    </div>
  );
}

/** The small square in front of a name: its first character, in that speaker's accent on a wash of it. */
function SpeakerMark({ who, kind }: { readonly who: string; readonly kind: Speaker }) {
  const first = [...who.trim()][0] ?? "?";
  return (
    <span className={cx("speaker-mark flex-none", `speaker-${kind}`)} aria-hidden="true">
      {first}
    </span>
  );
}

function Status({ status }: { status: keyof typeof ICONS }) {
  return <span className={cx("status", `status-${status}`, "w-4 text-center", STATUS_STYLE[status])}>{ICONS[status]}</span>;
}

function Chevron({ open, inDetails }: { open?: boolean; inDetails?: boolean }) {
  return <span className={cx(CHEVRON_CLASS, open && "open [transform:rotate(90deg)]", inDetails && "[[open]>summary_&]:[transform:rotate(90deg)]")}>{"\u203a"}</span>;
}

/**
 * Counts come from the run's own summary, never off a preview. Kinds with none are left out, except steps; what it changed
 * and how long it took follow the counts, so a folded run says what the turn did without being opened.
 */
function countsText(summary: RunSummary, running = false): string {
  const parts = [`${summary.steps.toLocaleString("ko-KR")}단계`];
  if (summary.tools > 0) parts.push(`도구 ${summary.tools.toLocaleString("ko-KR")}개`);
  if (summary.thoughts > 0) parts.push(`사고 ${summary.thoughts.toLocaleString("ko-KR")}개`);
  if (summary.edits > 0) parts.push(`파일 ${summary.edits.toLocaleString("ko-KR")}개 편집`);
  if (summary.commands > 0) parts.push(`명령 ${summary.commands.toLocaleString("ko-KR")}개`);
  // A run still working has no span yet: what it took is only known once its last step landed, and a frozen number under
  // "진행 중" would read as the time since.
  if (!running && summary.elapsed >= 1_000) parts.push(`소요 ${duration(summary.elapsed)}`);
  return parts.join(" \u00b7 ");
}

function ToolSection({ label, error, children }: { label: string; error?: boolean; children: ReactNode }) {
  return (
    <div className={cx("tool-section border-t border-hair px-3 py-2", error && "error")}>
      <div className={cx("section-label mb-1", error ? "text-error" : "text-mute")}>{label}</div>
      {children}
    </div>
  );
}

/** A card body, held back only past the clip threshold and only until the person asks for the rest. */
export function OutputView({ text, error, expanded, onExpand }: { text: string; error: boolean; expanded: boolean; onExpand: () => void }) {
  const clip = expanded ? undefined : clipBody(text);
  return (
    <ToolSection label={error ? "오류" : "출력"} error={error}>
      <pre className={cx(CODE, error && "text-error")}>{clip?.text ?? text}</pre>
      {clip?.clipped && (
        <button type="button" className={cx("show-all mt-2 rounded-sm border border-soft px-2 text-mute [&:hover]:text-ink", MONO)} onClick={onExpand}>
          {`전체 ${clip.total.toLocaleString("ko-KR")}자 보기`}
        </button>
      )}
    </ToolSection>
  );
}

function Output({ text, error }: { text: string; error: boolean }) {
  const [expanded, setExpanded] = useState(false);
  return <OutputView text={text} error={error} expanded={expanded} onExpand={() => setExpanded(true)} />;
}

function ToolArgs({ args }: { args: string }) {
  const { text, truncated, pretty } = prettyArgs(args);
  return (
    <ToolSection label="인수">
      <pre className={cx(CODE, "args", !pretty && "raw")}>{text}</pre>
      {truncated && <div className="note mt-1 text-xs text-warn">코어에서 일부를 잘랐습니다</div>}
    </ToolSection>
  );
}

// Remember native details toggles by item key, so streamed entries don't undo the person's open/closed state.
function ToolCard({ item, pinned, cards, onCard, now }: CardProps & { item: ToolItem; pinned?: boolean }) {
  return (
    <details
      className={cx("tool overflow-hidden rounded-sm border border-hair bg-paper [&:hover]:border-soft", `tool-${item.status}`, MONO, pinned && "pinned border-l-2 border-l-line [&:hover]:border-l-line")}
      open={cards.get(item.key) ?? item.status === "error"}
      onToggle={(event) => onCard(item.key, event.currentTarget.open)}
    >
      <summary className="tool-head flex min-h-8 cursor-pointer list-none items-center gap-2 px-3 phone:min-h-(--target) [&::-webkit-details-marker]:hidden">
        <Status status={item.status} />
        <span className="tool-name font-semibold text-ink">{item.tool === "tool" ? "도구" : item.tool}</span>
        <span className="tool-summary min-w-0 flex-1 truncate text-mute">{item.summary}</span>
        <Stamp at={item.at} now={now} />
        <Chevron inDetails />
      </summary>
      {item.args && <ToolArgs args={item.args} />}
      {item.result && <Output key={item.result.id} text={item.result.text} error={item.result.isError} />}
    </details>
  );
}

function ThoughtHead({ chars, at, now, onClick }: { chars: number; at: number; now?: number; onClick?: MouseEventHandler<HTMLElement> }) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: summary is a native interactive control; the row level replaces its default toggle.
    <summary className={cx("thought-head flex min-w-0 cursor-pointer list-none items-center gap-2 text-mute [&::-webkit-details-marker]:hidden", MONO)} onClick={onClick}>
      <Chevron inDetails />
      <Status status="thinking" />
      <span className="thought-label flex-none">사고</span>
      <span className="thought-count flex-none">{`${chars.toLocaleString("ko-KR")}자`}</span>
      <Stamp at={at} now={now} />
    </summary>
  );
}

function ThoughtBody({ text }: { text: string }) {
  return <div className="thought-body mt-2 mb-1 whitespace-pre-wrap [word-break:break-word] text-sm text-mute italic">{text}</div>;
}

function ThoughtLine({ item, cards, onCard, now }: CardProps & { item: ThoughtItem }) {
  return (
    <details className={THOUGHT} open={cards.get(item.key) ?? false} onToggle={(event) => onCard(item.key, event.currentTarget.open)}>
      <ThoughtHead chars={item.text.trim().length} at={item.at} now={now} />
      <ThoughtBody text={item.text} />
    </details>
  );
}

/** A thought-only turn owns its row-level fold, independent of the cards inside a run. */
function ThoughtRow({ row, level, onToggle, now }: FoldProps) {
  const key = row.key ?? row.id;
  const text = row.text ?? "";
  return (
    <details className={cx(THOUGHT, "thought-row")} data-row-key={key} open={level === "lines"}>
      <ThoughtHead chars={row.kind === "thinking" ? text.length : row.chars ?? text.length} at={row.at} now={now} onClick={(event) => {
        event.preventDefault();
        onToggle(key, row.role, "thought");
      }} />
      <ThoughtBody text={text} />
    </details>
  );
}

function ErrorLine({ error, count }: { error: NonNullable<RunSummary["error"]>; count: number }) {
  return (
    <span className="steps-error inline-flex min-w-0 items-baseline gap-1 text-error">
      <Status status="error" />
      <span className="steps-error-label flex-none whitespace-nowrap">{`${error.tool === "tool" ? "도구" : error.tool}에서 오류 ${count.toLocaleString("ko-KR")}건`}</span>
      {error.line && <code className={cx("inline-block max-w-96 truncate align-bottom text-error [font-variant-numeric:normal] phone:max-w-48", MONO)}>{error.line}</code>}
    </span>
  );
}

function StepsRow({ row, level, onToggle, runningRowId, ...cardProps }: FoldProps & CardProps & { runningRowId?: string }) {
  const items = row.items ?? [];
  const summary = row.summary ?? { steps: items.length, tools: 0, errors: 0, thoughts: 0, thoughtChars: 0, lastProgress: "", error: undefined, edits: 0, commands: 0, elapsed: 0 };
  const running = row.id === runningRowId;
  const open = level !== "folded";
  const key = row.key ?? row.id;
  // Pin the newest progress report under the run's own line, rather than burying it in step order.
  const progress = open ? items.findLast((item): item is ToolItem => item.kind === "tool" && item.tool === "progress") : undefined;
  return (
    <div className={cx("steps", `level-${level}`, COLUMN)} data-row-key={key}>
      <button
        type="button"
        className={cx("steps-head flex min-w-0 items-center gap-2 rounded-sm pr-1 text-left tabular-nums text-mute [&:hover]:text-ink", MONO)}
        aria-expanded={open}
        // The line shrinks to fit a phone; this is the whole of it, for the part a narrow screen leaves out.
        title={`${running ? "진행 중 · " : ""}${countsText(summary, running)} · ${open ? "이번 실행 접기" : "이번 실행 펼치기"}`}
        onClick={() => onToggle(key, row.role, "steps")}
      >
        <Chevron open={open} />
        <span className={cx("steps-label min-w-0 truncate", running && "working text-ink")}>{`${running ? "진행 중 \u00b7 " : ""}${countsText(summary, running)}`}</span>
        {summary.errors > 0 && summary.error && <ErrorLine error={summary.error} count={summary.errors} />}
        <Stamp at={row.at} now={cardProps.now} />
      </button>
      {open ? (
        <div className={cx("steps-body my-1 border-l border-hair pl-3 phone:pl-2", COLUMN)}>
          {progress && <ToolCard key={progress.key} item={progress} pinned {...cardProps} />}
          {items.map((item) => item === progress ? null : item.kind === "thinking" ? <ThoughtLine key={item.key} item={item} {...cardProps} /> : <ToolCard key={item.key} item={item} {...cardProps} />)}
        </div>
      ) : summary.lastProgress && (
        // The folded line is the last progress report, not a claim of current work.
        <div className={cx("step-progress flex min-w-0 items-baseline gap-2 pl-4 text-mute phone:pl-2", MONO)}>
          <span className="step-dot flex-none text-ink">{"\u25cf"}</span>
          <span className="thought-excerpt min-w-0 flex-1 line-clamp-2 text-mute italic">{`마지막 진행: \u201c${summary.lastProgress}\u201d`}</span>
        </div>
      )}
    </div>
  );
}

function Tag({ label }: { label: string | undefined }) {
  return label ? <span className={cx("tag text-mute", MONO)}>{label}</span> : null;
}

type ReportContentProps = {
  readonly row: Row;
  readonly markdownKey?: string;
  readonly readFile?: ReadFile;
  readonly openQuestions: RowListProps["openQuestions"];
  readonly answerInterview: RowListProps["answerInterview"];
  readonly newAnswerId: RowListProps["newAnswerId"];
  readonly document?: boolean;
  readonly omitLead?: boolean;
};

/**
 * A Report's own body: its surface (or its text, picture and evidence) and the Interview it asked with. Main's row and
 * the Report's document draw the same body, so the two never disagree about what the Report said.
 */
export function ReportContent({ row, markdownKey, readFile, openQuestions, answerInterview, newAnswerId, document = false, omitLead = false }: ReportContentProps) {
  const ticketId = row.reportTicketId;
  return (
    <MarkdownTicket ticketId={ticketId}>
      {row.reportSurface === undefined && row.reportSurfaceUnreadable === undefined ? (
        <>
          {omitLead ? null : <div className={REPORT_TEXT_CLASS}>
            <Markdown text={row.reportBody ?? row.text ?? ""} cacheKey={markdownKey} />
          </div>}
          {row.reportPicture === undefined
            ? row.reportPictureUnreadable === undefined ? null : <UnreadablePicture type={row.reportPictureUnreadable} />
            : <ReportPicture picture={row.reportPicture} ticketId={ticketId} readFile={readFile} />}
          {row.reportEvidence && (
            <details className="report-evidence">
              <summary className={SUMMARY_CLASS}>근거</summary>
              <pre className="code m-0 max-h-40 overflow-auto rounded-sm bg-paper px-3 py-2 font-mono text-xs leading-[1.6] [word-break:break-word] whitespace-pre-wrap">{row.reportEvidence}</pre>
            </details>
          )}
        </>
      ) : (
        <ReportSurface
          messages={row.reportSurface}
          omitLead={omitLead}
          unreadable={row.reportSurfaceUnreadable}
          traceKey={row.key ?? row.id}
          text={row.reportBody}
          evidence={row.reportEvidence}
          ticketId={ticketId}
          readFile={readFile}
          markdownKey={markdownKey}
        />
      )}
      {row.reportInterview === undefined || ticketId === undefined ? null : (
        <InterviewCard
          messages={row.reportInterview}
          document={document}
          open={openQuestions(ticketId)}
          ticketId={ticketId}
          reportSeq={row.reportSeq}
          readFile={readFile}
          onAnswer={(answers, clientMessageId) => answerInterview(ticketId, answers, clientMessageId)}
          newId={newAnswerId}
        />
      )}
    </MarkdownTicket>
  );
}

/**
 * A Report drawn as a row of its own rather than inside a Ticket's group: a Ticket's own session, the All view, a
 * Report's document, and a Report from a core that sent no structured fields (whose state and body come from Main's
 * own header line). Main draws a structured Report inside its Ticket's card instead (`ReportGroupRow`).
 */
function ReportRow({ row, now, openQuestions, ...content }: RowProps & ReportContentProps) {
  const tone = reportTone(row.reportState);
  return (
    <div className={cx(ROW, "report flex flex-col gap-2 rounded-sm border border-hair border-l-4 bg-page px-3 py-2", `report-${tone}`, tone === "failed" || tone === "blocked" || tone === "attention" ? "border-l-error" : "border-l-line")} data-row-key={row.key ?? row.id} title={(row.text ?? "").split("\n")[0]?.trim()}>
      <div className="report-meta flex items-center gap-2">
        <KindChip kind={kindOf(row, openQuestions(row.reportTicketId))} />
        <Tag label={row.tag} />
        <Stamp at={row.at} now={now} />
      </div>
      <ReportContent row={row} openQuestions={openQuestions} {...content} />
    </div>
  );
}

/** A Report's first line as a one-row title: whitespace collapsed, never longer than a row (`reportTitle`). */
const reportLine = (row: Row): string => reportTitle(row.reportText ?? row.text ?? "");

/** A Report's state as the tone its card is drawn in; an unfamiliar state reads as ordinary progress. */
const reportTone = (state: string | undefined): string => (state !== undefined && Object.hasOwn(REPORT_TONE, state) ? REPORT_TONE[state] : "progress");

/** Whether one of these questions is still waiting for an answer: a question the page cannot see in the Ticket's open ids
 * has been answered, and with no record of the Ticket at all nothing is known to wait. */
const waitsForAnswer = (questions: ReturnType<typeof askedQuestions>, open: readonly string[] | undefined): boolean =>
  questions.some((question) => open?.includes(question.id) === true);

/** A Report's kind where Main reads it: the question it still waits on or the state it reported. A row
 * drawn on its own (a Ticket's own session, the All view, a Report's document) knows only its own Interview: a question the
 * Ticket holds for a Report with no surface of its own is named by Main's card, which reads the Ticket's record too. */
const kindOf = (row: Row, open: readonly string[] | undefined): ReportKind => reportKind({ state: row.reportState, note: row.reportNote, question: waitsForAnswer(askedQuestions(row.reportInterview), open) });

/**
 * The Reports of a run that asked something, by their place in the count, from each Report's own Interview and from the
 * Ticket's record of a question a Report from before Interviews asked: `asks` is every one of them, which is what makes a
 * body read at once, and `waits` is the ones the Ticket still lists open, which is what makes a Report a question. The
 * pointer under the head reads the same two lists (`GroupQuestions`), so the badge and the pointer never disagree.
 */
function askedSeqs(reports: readonly Row[], stored: readonly Question[], open: readonly string[] | undefined): { readonly asks: ReadonlySet<number>; readonly waits: ReadonlySet<number> } {
  const asks = new Set<number>();
  const waits = new Set<number>();
  const add = (seq: number | undefined, waiting: boolean): void => {
    if (seq === undefined) return;
    asks.add(seq);
    if (waiting) waits.add(seq);
  };
  for (const item of reports) {
    const questions = askedQuestions(item.reportInterview);
    if (questions.length > 0) add(item.reportSeq, waitsForAnswer(questions, open));
  }
  // A question the Ticket holds with no id was never given one by a core this page reads: it is still listed, so it waits.
  for (const question of stored) add(question.reportSeq, question.id === undefined || open?.includes(question.id) === true);
  return { asks, waits };
}

/** A Report's kind as a badge: the word says which kind it is, and its colour repeats that in the palette of what the kind
 * asks of the person (index.css, `.report-kind-*`). The word is what carries the kind, so the colour can be missed. */
function KindChip({ kind }: { readonly kind: ReportKind }) {
  // The Report's state is a structured fact: with a catalog open it takes the emphasis tone of its level.
  const { level, tone } = useStatusEmphasis(kind);
  return (
    <span className={cx("report-kind flex-none rounded-sm border px-2", `report-kind-${kind}`, tone ?? "", MONO)}
      data-report-kind={kind} data-level={level}>{reportKindWord(kind)}</span>
  );
}

interface GroupProps extends Pick<ReportContentProps, "readFile" | "openQuestions" | "answerInterview" | "newAnswerId">, Pick<RowListProps, "onOpenReport" | "ticketNames" | "ticketQuestions"> {
  readonly now?: number;
}

/** One Report inside its group: its own kind, title and time, the body its document draws, and its own link to it. */
function ReportItem({ item, now, markdownKey, ticketNames, onOpenReport, asked, waiting, ...content }: { readonly item: Row; readonly markdownKey: string; readonly asked: ReadonlySet<number>; readonly waiting: ReadonlySet<number> } & Omit<GroupProps, "ticketQuestions">) {
  const tone = reportTone(item.reportState);
  const ticketId = item.reportTicketId;
  const seq = item.reportSeq;
  const shown = (ticketId === undefined ? undefined : ticketNames?.get(ticketId)?.displayId) ?? "Ticket";
  const asks = askedQuestions(item.reportInterview).length > 0 || (seq !== undefined && asked.has(seq));
  const waits = seq !== undefined && waiting.has(seq);
  const body = <ReportContent row={item} markdownKey={markdownKey} {...content} />;
  // Results and questions read at once; every interim body, including a stored note, keeps the same one-click fold.
  const readAtOnce = isResult(item.reportState ?? "") || asks;
  // A result keeps its way into the document that holds it. An interim Report's document only sends the person back to
  // Main, and a question already has the pointer's link, so a progress Report is read here and nowhere else.
  const linked = isResult(item.reportState ?? "");
  return (
    <article className={cx("report-item flex flex-col gap-1 rounded-sm border border-hair bg-paper px-3 py-2", `report-${tone}`)} data-report-key={item.key ?? item.id} data-report-ticket={ticketId} data-report-seq={seq}>
      <header className="report-item-head flex min-w-0 flex-wrap items-baseline gap-2">
        <KindChip kind={reportKind({ state: item.reportState, note: item.reportNote, question: waits })} />
        {/* The body of a Report read at once starts with its own first line: a title above it would say it twice. */}
        {readAtOnce ? null : <span className="report-item-title min-w-0 flex-1 text-sm text-ink">{reportLine(item)}</span>}
        <span className="ml-auto flex-none"><Stamp at={item.at} now={now} footer /></span>
      </header>
      {readAtOnce ? body : (
        <details className="report-item-more">
          <summary className={cx("report-item-summary cursor-pointer text-mute [&:hover]:text-ink", MONO)}>본문</summary>
          <div className="mt-1">{body}</div>
        </details>
      )}
      {!linked || seq === undefined || onOpenReport === undefined || ticketId === undefined ? null : (
        <button type="button" className={cx("report-open report-ref report-ref-link min-h-6 self-start rounded-full bg-block px-2 text-mute hover:text-ink phone:min-h-(--target)", MONO)} onClick={() => onOpenReport(ticketId, seq)}>
          {`${shown} / Report #${seq} \u2197`}
        </button>
      )}
    </article>
  );
}

/**
 * The questions a group's Reports asked, drawn outside the fold so a shut group never hides one. It waits in amber while
 * the Ticket still lists the question open, reads `답함` once it does not, and says it cannot be checked when the page
 * holds no record of that Ticket rather than deciding the question was answered. A Report that asked before Interviews
 * existed has no surface of its own: its question is the Ticket's record of it, tied to the Report's place in the count.
 */
function GroupQuestions({ row, open, ticketQuestions, onOpenReport }: { readonly row: Row; readonly open: readonly string[] | undefined } & Pick<GroupProps, "onOpenReport" | "ticketQuestions">) {
  const reports = row.reports ?? [];
  const asked = reports.flatMap((item) => askedQuestions(item.reportInterview).map((question) => ({ id: question.id as string | undefined, text: question.text, seq: item.reportSeq })));
  const seqs = new Set(reports.map((item) => item.reportSeq).filter((seq): seq is number => seq !== undefined));
  const stored = (ticketQuestions(row.reportTicketId) ?? [])
    .filter((question) => question.reportSeq !== undefined && seqs.has(question.reportSeq))
    .map((question) => ({ id: question.id, text: question.text ?? "", seq: question.reportSeq }));
  // An old Report's question can be both: the core lowers one from its `question` field and the Ticket lists it too.
  const known = [...asked, ...stored.filter((question) => question.id === undefined || !asked.some((each) => each.id === question.id))];
  if (known.length === 0) return null;
  const waiting = known.filter((question) => question.id === undefined || open?.includes(question.id) === true);
  const state = open === undefined && stored.length === 0 ? "unknown" : waiting.length > 0 ? "waiting" : "closed";
  const word = state === "waiting" ? "답변 대기" : state === "closed" ? "답함" : "질문 상태 미확인";
  const question = waiting.at(-1) ?? (known.at(-1) as (typeof known)[number]);
  const ticketId = row.reportTicketId;
  const seq = question.seq;
  return (
    <div className={cx("report-pointer flex min-w-0 flex-wrap items-baseline gap-2 border-t border-hair px-3 py-2", MONO)} data-pointer={state}>
      <span className="pointer-state flex-none font-medium">{word}</span>
      {waiting.length > 1 ? <span className="pointer-count flex-none">{`외 ${waiting.length - 1}건`}</span> : null}
      <span className="pointer-text min-w-0 flex-1">{question.text}</span>
      {seq === undefined || onOpenReport === undefined || ticketId === undefined ? null : (
        <button type="button" className="pointer-open min-h-6 flex-none cursor-pointer underline [&:hover]:text-ink phone:min-h-(--target)" onClick={() => onOpenReport(ticketId, seq)}>
          {`질문 보고 #${seq} \u2197`}
        </button>
      )}
    </div>
  );
}

/**
 * One Ticket's consecutive Reports as the run of its execution: a card whose head is one line saying which Ticket, what
 * it is called, how it last stood and how many Reports the run holds, and whose body is those Reports, oldest first,
 * drawn by the same `ReportContent` a Report's document uses. It starts shut and stays the line it is at either level;
 * a question the run asked is drawn under the head whether or not the group is open.
 */
function ReportGroupRow({ row, level, onToggle, now, cacheKey, ticketNames, ticketQuestions, onOpenReport, openQuestions, ...content }: FoldProps & GroupProps & Pick<GroupProps, "openQuestions"> & { readonly cacheKey?: string }) {
  const reports = row.reports ?? [];
  const open = level !== "folded";
  const key = row.key ?? row.id;
  const ticketId = row.reportTicketId;
  const ticket = ticketId === undefined ? undefined : ticketNames?.get(ticketId);
  const shown = ticket?.displayId ?? "Ticket";
  const tone = reportTone(row.reportState);
  const first = reports[0] ?? row;
  const last = reports.at(-1) ?? row;
  const title = ticket?.title ?? reportLine(first);
  const count = `${reports.length.toLocaleString("ko-KR")}건`;
  // The Reports of this run that asked something, and the ones the Ticket still lists open: the whole card is named by
  // its last Report, and the pointer under the head reads the same two lists (`GroupQuestions`).
  const openIds = openQuestions(ticketId);
  const { asks, waits } = askedSeqs(reports, ticketQuestions(ticketId) ?? [], openIds);
  const kind = reportKind({ state: row.reportState, note: last.reportNote, question: last.reportSeq !== undefined && waits.has(last.reportSeq) });
  return (
    <section className={cx("report-group flex flex-col overflow-hidden rounded-md border border-hair bg-page", accentClass(ticketId), `report-${tone}`)} data-row-key={key} data-report-ticket={ticketId} data-report-seq={row.reportSeq} data-report-at={row.reportReceivedAt} data-report-count={reports.length} data-source="executor" title={title}>
      <button
        type="button"
        className={cx("report-group-head flex min-w-0 flex-wrap items-baseline gap-2 px-3 py-2 text-left text-mute [&:hover]:text-ink", MONO)}
        aria-expanded={open}
        onClick={() => onToggle(key, row.role, "report-group")}
      >
        <Chevron open={open} />
        <span className="group-mark flex-none" aria-hidden="true" />
        {/* The kind leads the line, so a person scanning Main reads what a Report is before whose it is; the Ticket's alias
            and then its title follow, as the rest of the console names a Ticket. */}
        <KindChip kind={kind} />
        <span className="group-ticket flex-none font-semibold">{shown}</span>
        <span className="group-title min-w-0 flex-1 truncate text-ink phone:order-last phone:basis-full phone:whitespace-normal phone:[text-overflow:clip]">{title}</span>
        <span className="group-meta ml-auto flex flex-none items-baseline gap-2 text-mute">
          {row.reportContinued === true ? <><span className="group-continued">{"계속"}</span><span className="group-dot" aria-hidden="true">{"\u00b7"}</span></> : null}
          <span className="group-count text-faint">{count}</span>
          <span className="group-dot" aria-hidden="true">{"\u00b7"}</span>
          {/* The open word says what a click does; the line already says how many Reports the run holds. */}
          <span className="group-open text-faint" aria-hidden="true">{open ? "접기" : "열기"}</span>
        </span>
      </button>
      <GroupQuestions row={row} open={openIds} ticketQuestions={ticketQuestions} onOpenReport={onOpenReport} />
      {open ? (
        <div className="report-group-body flex flex-col gap-2 border-t border-hair px-3 py-2">
          {reports.map((item) => (
            <ReportItem key={item.key ?? item.id} item={item} now={now} markdownKey={`${cacheKey ?? ""}:${item.key ?? item.id}:${item.at}`} ticketNames={ticketNames} onOpenReport={onOpenReport} openQuestions={openQuestions} asked={asks} waiting={waits} {...content} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function UserRow({ row, now }: RowProps) {
  return (
    <div className={cx(ROW, "user", COLUMN)} data-row-key={row.key ?? row.id}>
      <TurnHead who="나" kind="you" tag={row.tag} at={row.at} now={now} />
      <div className="bubble rounded-lg border border-soft bg-page px-3 py-2 text-base leading-[1.6] whitespace-pre-wrap [word-break:break-word]">
        {row.text}
      </div>
    </div>
  );
}

function assistantMeta(row: Row): string {
  const parts: string[] = [];
  if (row.model) parts.push(shortModel(row.model));
  if (row.thinkingLevel) parts.push(`사고 수준 ${thinkingLabel(row.thinkingLevel)}`);
  if (row.usage) parts.push(formatUsage(row.usage), `$${row.usage.cost.toFixed(4)}`);
  return parts.join(" \u00b7 ");
}

function AssistantRow({ row, now, markdownKey, speaker }: RowProps) {
  const meta = assistantMeta(row);
  return (
    <div className={cx(ROW, "assistant", COLUMN)} data-row-key={row.key ?? row.id}>
      <TurnHead who={speaker?.name ?? "Executor"} kind={speaker?.kind ?? "executor"} tag={row.tag} at={row.at} now={now} />
      <div className="prose">
        <Markdown text={row.text ?? ""} cacheKey={markdownKey} />
      </div>
      {meta && <div className={cx("row-foot ts meta min-w-0 text-faint [overflow-wrap:anywhere]", MONO)}>{meta}</div>}
    </div>
  );
}

/** The answer being written now: a normal assistant row whose text grows, replaced by the entry when it commits. */
export function StreamingRow({ partial, tag, now, speaker }: { readonly partial: StreamingAnswer; readonly tag?: string; readonly now?: number; readonly speaker?: SpeakerName }) {
  const blocks = partial.blocks.filter((block) => block.kind === "text" && block.text.length > 0);
  if (blocks.length === 0) return null;
  return (
    <div className={cx(ROW, "assistant", "streaming", COLUMN)} data-row-key={`partial:${partial.gen}`}>
      <TurnHead who={speaker?.name ?? "Executor"} kind={speaker?.kind ?? "executor"} tag={tag} at={partial.since} now={now} />
      <div className="prose">
        {/* One Markdown block per element: a closed block is lexed once and kept, and only the open tail is lexed again.
            The open block also draws the markers it has not closed yet as what they will become. */}
        {blocks.map((block) => {
          const key = block.id ?? `${partial.gen}#${block.index}`;
          return <Markdown key={key} text={block.text} cacheKey={`partial:${partial.gen}:${key}`} streaming={!block.closed} />;
        })}
      </div>
      <div className="row-foot flex flex-wrap items-baseline gap-x-2 gap-y-0 text-faint">
        <span className={cx("ts", MONO)}>작성 중…</span>
      </div>
    </div>
  );
}

function QuietRow({ row, now }: RowProps) {
  return (
    <div className={cx(ROW, "quiet flex flex-row items-baseline gap-2 text-xs text-mute", row.kind)} data-row-key={row.key ?? row.id}>
      <Tag label={row.tag} />
      <span className="quiet-text whitespace-pre-wrap [word-break:break-word]">{row.text}</span>
      <Stamp at={row.at} now={now} />
    </div>
  );
}

/** One question still waiting in the list: a Ticket's open question, opened in its own view. */
interface WaitingEntry {
  readonly key: string;
  readonly id: string;
  /** The Ticket's alias and title. */
  readonly source: string;
  readonly text: string;
  readonly askedAt: number;
  readonly blocking: boolean;
}

const QUESTION_STATE_WORD: Readonly<Record<MainQuestion["state"], string>> = { open: "답변 대기", answered: "답변함", withdrawn: "철회됨" };
const PENDING_STATE_WORD: Readonly<Record<string, string>> = { pending: "대기", answered: "답변됨, 승인 아님", approved: "승인됨", denied: "거부됨", withdrawn: "철회됨", revoked: "취소됨" };
const APPROVAL_STATE_WORD: Readonly<Record<string, string>> = { active: "유효", used: "사용됨", revoked: "취소됨" };
const decisionKind = (item: MainDecision): string => (item.record === "pending" ? "결정" : "승인");
const decisionState = (item: MainDecision): string => (item.record === "pending" ? PENDING_STATE_WORD[item.state] : APPROVAL_STATE_WORD[item.state]) ?? item.state;
function decisionTone(item: MainDecision): string {
  if (item.record === "pending") {
    if (item.state === "approved") return "text-ok";
    if (item.state === "denied" || item.state === "revoked") return "text-error";
    if (item.state === "pending") return "text-warn";
    return "text-mute";
  }
  if (item.state === "active") return "text-ok";
  if (item.state === "revoked") return "text-error";
  return "text-mute";
}

/** One decision or approval record's audit detail, drawn only inside an expandable history. */
function DecisionRecord({ item, now }: { readonly item: MainDecision; readonly now?: number }) {
  return (
    <article
      className="question-history-record rounded-sm border border-hair bg-page px-2 py-1"
      data-history-record={item.record}
      data-history-id={item.id}
      data-history-state={item.state}
    >
      <div className={cx("question-history-head flex flex-wrap items-baseline gap-2", MONO)}>
        <strong className="text-ink">{`${decisionKind(item)} ${item.id}`}</strong>
        <span className={decisionTone(item)}>{decisionState(item)}</span>
        {item.standing === true ? <span className="text-mute">상시</span> : null}
        <Stamp at={item.at} now={now} />
      </div>
      <dl className="question-history-fields m-0 grid grid-cols-[auto_1fr] gap-x-2 text-xs">
        <dt className="text-mute">범위</dt><dd className="m-0 [overflow-wrap:anywhere]">{item.scope}</dd>
        <dt className="text-mute">결과</dt><dd className="m-0 [overflow-wrap:anywhere]">{item.resultingAction}</dd>
        <dt className="text-mute">출처</dt><dd className="m-0 [overflow-wrap:anywhere]">{item.source}</dd>
        {item.questionId === undefined ? null : <><dt className="text-mute">질문</dt><dd className="m-0">{item.questionId}</dd></>}
        {item.decisionId === undefined ? null : <><dt className="text-mute">결정</dt><dd className="m-0">{item.decisionId}</dd></>}
        {item.quote === undefined ? null : <><dt className="text-mute">인용</dt><dd className="m-0 [overflow-wrap:anywhere]">{item.quote}</dd></>}
      </dl>
    </article>
  );
}

/** The answer controls of one open Main question: a click on a choice, or a typed free-text answer, sent with its id. */
function MainQuestionControls({ question, sendMain }: { readonly question: MainQuestion; readonly sendMain?: RowListProps["sendMain"] }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const disabled = sending || sent;
  const send = async (answer: string): Promise<void> => {
    const body = answer.trim();
    if (body === "" || disabled || sendMain === undefined) return;
    setSending(true);
    try {
      // The answer names its question's id: the core closes exactly that record and Main reads which question was answered.
      const ok = await sendMain(body, question.id);
      if (ok) {
        setText("");
        setSent(true);
      }
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="main-question-controls flex flex-col gap-2" data-question-controls={question.id}>
      {question.options === undefined || question.options.length === 0 ? null : (
        <fieldset className="main-question-options m-0 flex min-w-0 flex-col gap-1 border-0 p-0" aria-label={question.text}>
          {question.options.map((option, index) => {
            const number = option.number ?? index + 1;
            return (
              <button
                key={option.key}
                type="button"
                className={cx(
                  "main-question-option question-option flex w-full items-start gap-2 rounded-sm border bg-paper px-2 py-1 text-left text-sm phone:min-h-(--target)",
                  option.recommended === true ? "border-brand" : "border-hair [&:hover]:border-line",
                )}
                data-question-option={option.key}
                data-option-number={number}
                disabled={disabled}
                onClick={() => void send(answerTextOf(option.label, text))}
              >
                <span className={cx("main-question-option-number flex-none text-mute", MONO)}>{`${number}.`}</span>
                <span className="min-w-0 flex-1">
                  <span className="main-question-option-head flex flex-wrap items-baseline gap-x-2">
                    <strong className="main-question-option-label text-ink">{option.label}</strong>
                    <span className="main-question-option-result min-w-0 text-mute">{option.result}</span>
                    {option.recommended === true ? <span className="main-question-recommended text-brand">추천</span> : null}
                  </span>
                  {option.pros !== undefined && option.cons !== undefined ? (
                    <dl className="question-option-tradeoffs m-0 mt-1 grid grid-cols-[auto_1fr] gap-x-2 text-xs">
                      <dt className="text-brand">장점</dt><dd className="m-0">{option.pros}</dd>
                      <dt className="text-mute">단점</dt><dd className="m-0">{option.cons}</dd>
                    </dl>
                  ) : null}
                </span>
              </button>
            );
          })}
        </fieldset>
      )}
      <form
        className="waiting-form main-question-form flex min-w-0 items-center gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          void send(text);
        }}
      >
        <input
          className="waiting-input main-question-input min-h-8 min-w-0 flex-1 rounded-sm border border-soft bg-paper px-2 text-sm text-ink phone:min-h-(--target)"
          value={text}
          aria-label={`${question.id} 답`}
          placeholder={question.options === undefined ? "답을 적어 보내기" : "다른 답이면 적어 주세요"}
          disabled={disabled}
          onChange={(event) => setText(event.currentTarget.value)}
        />
        <button type="submit" className="waiting-send main-question-send min-h-8 flex-none rounded-sm border border-soft px-2 text-sm text-mute [&:hover]:text-ink phone:min-h-(--target)" disabled={disabled || text.trim() === ""}>
          보내기
        </button>
      </form>
      {sent ? <span className="main-question-sent text-xs text-mute" role="status">답변을 보냈습니다. 기록이 닫히면 카드 상태가 바뀝니다.</span> : null}
    </div>
  );
}

/**
 * One of Main's own questions, drawn as a first-class Question Report: the same kind chip, short ask and choice shape a
 * Ticket's question card uses, with its answer state. Linked decisions and approvals ride this card as compact states;
 * their ids, scopes, sources and quotes stay in an expandable history rather than in the conversation prose.
 */
function MainQuestionCard({ row, now, sendMain }: RowProps & { readonly sendMain?: RowListProps["sendMain"] }) {
  const question = row.mainQuestion;
  if (question === undefined) return null;
  const decisions = row.decisions ?? [];
  const open = question.state === "open";
  const stateTone = open ? "text-warn" : question.state === "answered" ? "text-ok" : "text-mute";
  return (
    <article
      className={cx(ROW, "report-item report-question question-card main-question flex flex-col gap-2 rounded-sm border border-hair border-l-2 bg-paper px-3 py-2", open ? "report-blocked" : question.state === "answered" ? "report-ready" : "")}
      data-row-key={row.key ?? row.id}
      data-main-question={question.id}
      data-question-id={question.id}
      data-question-state={question.state}
      data-question-blocking={question.blocking ? "true" : "false"}
    >
      <header className="report-item-head flex min-w-0 flex-wrap items-baseline gap-2">
        <KindChip kind="question" />
        <span className={cx("question-state flex-none text-xs font-medium", stateTone)}>{QUESTION_STATE_WORD[question.state]}</span>
        {question.blocking && open ? <span className="question-blocking flex-none text-xs text-warn">답하기 전까지 멈춤</span> : null}
        <span className="ml-auto flex-none"><Stamp at={question.askedAt} now={now} /></span>
      </header>
      <QuestionText text={question.text} />
      {open ? <MainQuestionControls question={question} sendMain={sendMain} /> : null}
      {decisions.length === 0 ? null : (
        <div className="main-question-decisions flex flex-wrap items-center gap-1.5" data-question-decisions={decisions.length}>
          {decisions.map((item) => (
            <span
              key={`${item.record}:${item.id}`}
              className={cx("question-decision-flag inline-flex items-center rounded-full border border-hair px-2 text-xs", decisionTone(item), MONO)}
              data-decision-record={item.record}
              data-decision-state={item.state}
            >
              {`${decisionKind(item)} ${decisionState(item)}`}
            </span>
          ))}
        </div>
      )}
      {decisions.length === 0 ? null : (
        <details className="main-question-history">
          <summary className={cx("question-history-summary cursor-pointer text-mute [&:hover]:text-ink", MONO)}>기록·이력</summary>
          <div className="mt-1 flex flex-col gap-2">
            <div className="question-history-self rounded-sm border border-hair bg-page px-2 py-1" data-history-question={question.id}>
              <div className={cx("question-history-head flex flex-wrap items-baseline gap-2", MONO)}>
                <strong className="text-ink">{`질문 ${question.id}`}</strong>
                <span className={stateTone}>{QUESTION_STATE_WORD[question.state]}</span>
                <Stamp at={question.closedAt ?? question.askedAt} now={now} />
              </div>
              <dl className="question-history-fields m-0 grid grid-cols-[auto_1fr] gap-x-2 text-xs">
                <dt className="text-mute">질문</dt><dd className="m-0 [overflow-wrap:anywhere]">{question.text}</dd>
                <dt className="text-mute">상태</dt><dd className="m-0">{QUESTION_STATE_WORD[question.state]}{question.closedBy === undefined ? "" : question.state === "withdrawn" ? " (철회)" : " (답변)"}</dd>
                <dt className="text-mute">질문 id</dt><dd className="m-0">{question.id}</dd>
                {question.blocking ? <><dt className="text-mute">차단</dt><dd className="m-0">답하기 전까지 멈춤</dd></> : null}
              </dl>
            </div>
            {decisions.map((item) => <DecisionRecord key={`${item.record}:${item.id}`} item={item} now={now} />)}
          </div>
        </details>
      )}
    </article>
  );
}

/** Decision records with no question card to live on: one folded ledger row, never raw prose in the transcript. */
function DecisionLedgerRow({ row, now }: RowProps) {
  const decisions = row.decisions ?? [];
  if (decisions.length === 0) return null;
  return (
    <section
      className={cx(ROW, "decisions-ledger rounded-sm border border-hair bg-page px-3 py-2 text-mute", MONO)}
      data-row-key={row.key ?? row.id}
      data-decision-count={decisions.length}
    >
      <details className="decisions-history">
        <summary className="cursor-pointer text-xs text-mute [&:hover]:text-ink">{`결정·승인 기록 ${decisions.length}건`}</summary>
        <div className="mt-1 flex flex-col gap-2">
          {decisions.map((item) => <DecisionRecord key={`${item.record}:${item.id}`} item={item} now={now} />)}
        </div>
      </details>
    </section>
  );
}

/**
 * The "waiting on you" list for each Ticket's open questions in Main (#306). Main's own questions are Question Report
 * cards in the transcript, so they are not duplicated here. A Ticket's question opens in its own view.
 */
function WaitingRow({ row, now, ticketNames, ticketQuestions, openQuestions }: RowProps & Pick<RowListProps, "ticketNames" | "ticketQuestions" | "openQuestions">) {
  const tickets: WaitingEntry[] = [];
  for (const [ticketId, info] of ticketNames ?? []) {
    const open = openQuestions(ticketId);
    if (open === undefined || open.length === 0) continue;
    for (const question of ticketQuestions(ticketId) ?? []) {
      if (question.id === undefined || !open.includes(question.id)) continue;
      tickets.push({
        key: `${ticketId}:${question.id}`,
        id: question.id,
        source: info.displayId ?? "Ticket",
        text: question.text ?? "",
        askedAt: question.askedAt,
        blocking: question.blocking === true,
      });
    }
  }
  const waiting = tickets.sort((a, b) => a.askedAt - b.askedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  if (waiting.length === 0) return null;
  return (
    <section className={cx(ROW, "waiting flex flex-col gap-2 rounded-md border border-hair bg-page px-3 py-2")} data-row-key={row.key ?? row.id} data-waiting-count={waiting.length} aria-label="답을 기다리는 질문">
      <header className={cx("waiting-head flex min-w-0 items-baseline gap-2 text-mute", MONO)}>
        <span className="waiting-title flex-none font-semibold text-ink">답을 기다리는 질문</span>
        <span className="waiting-count flex-none text-faint">{`${waiting.length}건`}</span>
      </header>
      {waiting.map((entry) => (
        <article
          key={entry.key}
          className="waiting-card flex flex-col gap-1 rounded-sm border border-hair bg-paper px-3 py-2"
          data-waiting-question={entry.id}
          data-waiting-source="ticket"
          data-waiting-blocking={entry.blocking ? "true" : "false"}
        >
          <header className={cx("waiting-card-head flex min-w-0 flex-wrap items-baseline gap-2", MONO)}>
            <span className="waiting-id flex-none font-semibold text-ink">{entry.id}</span>
            <span className="waiting-from flex-none text-mute">{entry.source}</span>
            {entry.blocking ? <span className="waiting-blocking flex-none text-warn">답하기 전까지 멈춤</span> : null}
            <span className="waiting-age ml-auto flex-none text-faint">{ago(entry.askedAt, now ?? entry.askedAt)}</span>
          </header>
          <div className="waiting-text text-sm text-ink [overflow-wrap:anywhere]">{entry.text}</div>
        </article>
      ))}
    </section>
  );
}

function rowElement(row: Row, key: string, level: string, { cards, runningRowId, onToggle, onCard, now, cacheKey, readFile, openQuestions, ticketQuestions, answerInterview, newAnswerId, onOpenReport, speaker, ticketNames, sendMain }: RowListProps): ReactNode {
  const markdownKey = `${cacheKey ?? ""}:${key}:${row.at}`;
  switch (row.kind) {
    case "steps": return <StepsRow key={key} row={row} level={level} runningRowId={runningRowId} onToggle={onToggle} cards={cards} onCard={onCard} now={now} />;
    case "thought":
    case "thinking": return <ThoughtRow key={key} row={row} level={level} onToggle={onToggle} now={now} />;
    case "report-group": return <ReportGroupRow key={key} row={row} level={level} onToggle={onToggle} now={now} cacheKey={cacheKey} readFile={readFile} openQuestions={openQuestions} ticketQuestions={ticketQuestions} answerInterview={answerInterview} newAnswerId={newAnswerId} onOpenReport={onOpenReport} ticketNames={ticketNames} />;
    case "question": return <MainQuestionCard key={key} row={row} now={now} sendMain={sendMain} />;
    case "decisions": return <DecisionLedgerRow key={key} row={row} now={now} />;
    case "waiting": return <WaitingRow key={key} row={row} now={now} ticketNames={ticketNames} ticketQuestions={ticketQuestions} openQuestions={openQuestions} />;
    case "report": return <ReportRow key={key} row={row} now={now} markdownKey={markdownKey} readFile={readFile} openQuestions={openQuestions} answerInterview={answerInterview} newAnswerId={newAnswerId} />;
    case "user": return <UserRow key={key} row={row} now={now} />;
    case "assistant": return <AssistantRow key={key} row={row} now={now} markdownKey={markdownKey} {...(speaker === undefined ? {} : { speaker })} />;
    default: return <QuietRow key={key} row={row} now={now} />;
  }
}

export function RowList(props: RowListProps) {
  const rows = props.rows.flatMap((row) => {
    // Each row carries its key on its outermost node so folding and scroll restoration find the same line.
    const key = row.key ?? row.id;
    const drawn = rowElement(row, key, props.overrides.get(key) ?? defaultLevel(row.kind, row.role), props);
    const extra = props.after?.(key);
    return extra === undefined ? [drawn] : [drawn, <Fragment key={`after:${key}`}>{extra}</Fragment>];
  });
  // Main's view draws every open Ticket question as a list last; Main's own questions are Question Report cards in the
  // transcript, so they are not duplicated there.
  if (props.speaker?.kind === "main" && !props.rows.some((row) => row.kind === "waiting")) {
    rows.push(<WaitingRow key="waiting" row={{ kind: "waiting", id: "waiting", key: "waiting", at: 0 }} now={props.now} ticketNames={props.ticketNames} ticketQuestions={props.ticketQuestions} openQuestions={props.openQuestions} />);
  }
  return rows;
}
