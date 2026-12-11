// Draws the rows the model built. A row's level is its override or its default. A shut run builds no body;
// counts and errors stay visible at every level. Cards and thoughts inside an open run start shut, except
// errored cards. A shut thought shows only its label and size, never an excerpt.

import { Fragment, type MouseEventHandler, type ReactNode, useState } from "react";
import { cx } from "../lib/cx.ts";
import { CHEVRON_CLASS, REPORT_TEXT_CLASS, SUMMARY_CLASS } from "../lib/classes.ts";
import { isResult } from "../state/inbox.ts";
import { defaultLevel, formatUsage, shortModel, thinkingLabel } from "../state/model.ts";
import type { Row, RunSummary, ThoughtItem, ToolItem } from "../state/rows.ts";
import type { StreamingAnswer } from "../state/types.ts";
import { clock } from "../state/time.ts";
import { clipBody, prettyArgs, stateLabel } from "../state/tools.ts";
import { Markdown } from "./markdown.tsx";
import { ReportPicture, type ReadFile, UnreadablePicture } from "./picture.tsx";
import { InterviewCard } from "./interview.tsx";
import { ReportSurface } from "./report-surface.tsx";
import type { InterviewAnswer } from "../state/actions/answer.ts";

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

interface CardProps {
  readonly cards: ReadonlyMap<string, boolean>;
  readonly onCard: (itemId: string, open: boolean) => void;
  readonly now?: number;
}

type ToggleRow = (rowKey: string, role: string | undefined, kind: "steps" | "thought") => void;

interface RowProps {
  readonly row: Row;
  readonly now?: number;
  /** Names this row's growing Markdown store: a view and an entry, stable across chunks. */
  readonly markdownKey?: string;
  /** Who answers in this conversation, as a turn's head names it: Main, or a Ticket's Executor. */
  readonly speaker?: string;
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
  /** Sends one Interview card's answers; the card names the retry key, and a repeat is a duplicate in the core. */
  readonly answerInterview: (ticketId: string, answers: readonly InterviewAnswer[], clientMessageId: string) => Promise<void>;
  readonly newAnswerId: () => string;
  /** Opens a Report's own document; absent, a Report row draws no link to it. */
  readonly onOpenReport?: (ticketId: string, seq: number) => void;
  readonly ticketNames?: ReadonlyMap<string, { readonly title?: string; readonly displayId?: string }>;
  /** Who answers in this conversation, as a turn's head names it (v29p): Main, or a Ticket's Executor. */
  readonly speaker?: string;
}

function Stamp({ at, now, footer }: { at: number; now?: number; footer?: boolean }) {
  return <time className={cx(STAMP, "flex-none", !footer && "ml-2")} dateTime={at ? new Date(at).toISOString() : undefined}>{clock(at, now ?? at)}</time>;
}

/** A turn's head (v29p's `.msg-h`): who spoke, in muted mono, and when, at the right end. */
function TurnHead({ who, tag, at, now }: { readonly who: string; readonly tag?: string | undefined; readonly at: number; readonly now?: number | undefined }) {
  return (
    <div className="turn-head flex min-w-0 items-baseline gap-2">
      <span className={cx("turn-who flex-none font-medium text-mute", MONO)}>{who}</span>
      <Tag label={tag} />
      <span className="ml-auto flex-none"><Stamp at={at} now={now} footer /></span>
    </div>
  );
}

function Status({ status }: { status: keyof typeof ICONS }) {
  return <span className={cx("status", `status-${status}`, "w-4 text-center", STATUS_STYLE[status])}>{ICONS[status]}</span>;
}

function Chevron({ open, inDetails }: { open?: boolean; inDetails?: boolean }) {
  return <span className={cx(CHEVRON_CLASS, open && "open [transform:rotate(90deg)]", inDetails && "[[open]>summary_&]:[transform:rotate(90deg)]")}>{"\u203a"}</span>;
}

/** Counts come from the run's own summary, never off a preview. Kinds with none are left out, except steps. */
function countsText(summary: RunSummary): string {
  const parts = [`${summary.steps.toLocaleString("ko-KR")}단계`];
  if (summary.tools > 0) parts.push(`도구 ${summary.tools.toLocaleString("ko-KR")}개`);
  if (summary.thoughts > 0) parts.push(`사고 ${summary.thoughts.toLocaleString("ko-KR")}개`);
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
  const summary = row.summary ?? { steps: items.length, tools: 0, errors: 0, thoughts: 0, thoughtChars: 0, lastProgress: "", error: undefined };
  const running = row.id === runningRowId;
  const open = level !== "folded";
  const key = row.key ?? row.id;
  // Pin the newest progress heartbeat under the run's own line, rather than burying it in step order.
  const progress = open ? items.findLast((item): item is ToolItem => item.kind === "tool" && item.tool === "progress") : undefined;
  return (
    <div className={cx("steps", `level-${level}`, COLUMN)} data-row-key={key}>
      <button type="button" className={cx("steps-head flex min-w-0 items-center gap-2 rounded-sm pr-1 text-left tabular-nums text-mute [&:hover]:text-ink", MONO)} aria-expanded={open} title={open ? "이번 실행 접기" : "이번 실행 펼치기"} onClick={() => onToggle(key, row.role, "steps")}>
        <Chevron open={open} />
        <span className={cx("steps-label flex-none whitespace-nowrap", running && "working text-ink")}>{`${running ? "진행 중 \u00b7 " : ""}${countsText(summary)}`}</span>
        {summary.errors > 0 && summary.error && <ErrorLine error={summary.error} count={summary.errors} />}
        <Stamp at={row.at} now={cardProps.now} />
      </button>
      {open ? (
        <div className={cx("steps-body my-1 border-l border-hair pl-3 phone:pl-2", COLUMN)}>
          {progress && <ToolCard key={progress.key} item={progress} pinned {...cardProps} />}
          {items.map((item) => item === progress ? null : item.kind === "thinking" ? <ThoughtLine key={item.key} item={item} {...cardProps} /> : <ToolCard key={item.key} item={item} {...cardProps} />)}
        </div>
      ) : summary.lastProgress && (
        // The folded heartbeat is the last progress made, not a claim of current work.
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
  /** What a Report's document draws right under the lead, before the sections (v29p: the gate and the questions). */
  readonly afterLead?: ReactNode;
};

/**
 * A Report's own body: its surface (or its text, picture and evidence) and the Interview it asked with. Main's row and
 * the Report's document draw the same body, so the two never disagree about what the Report said.
 */
export function ReportContent({ row, markdownKey, readFile, openQuestions, answerInterview, newAnswerId, afterLead }: ReportContentProps) {
  const ticketId = row.reportTicketId;
  return (
    <>
      {row.reportSurface === undefined && row.reportSurfaceUnreadable === undefined ? (
        <>
          <div className={REPORT_TEXT_CLASS}>
            <Markdown text={row.reportBody ?? row.text ?? ""} cacheKey={markdownKey} />
          </div>
          {afterLead}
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
          unreadable={row.reportSurfaceUnreadable}
          traceKey={row.key ?? row.id}
          text={row.reportBody}
          evidence={row.reportEvidence}
          ticketId={ticketId}
          readFile={readFile}
          markdownKey={markdownKey}
          afterLead={afterLead}
        />
      )}
      {row.reportInterview === undefined || ticketId === undefined ? null : (
        <InterviewCard
          messages={row.reportInterview}
          open={openQuestions(ticketId)}
          ticketId={ticketId}
          readFile={readFile}
          onAnswer={(answers, clientMessageId) => answerInterview(ticketId, answers, clientMessageId)}
          newId={newAnswerId}
        />
      )}
    </>
  );
}

/**
 * The Report header stays as the tooltip; what a person wrote is the row. Its state chip must not be missed. In Main a
 * Report with its place in the count is an arrival line (v29p): its body lives in its own document, which the row
 * opens, so the Report is read in one place.
 */
function ReportRow({ row, now, onOpenReport, ticketNames, ...content }: RowProps & ReportContentProps & Pick<RowListProps, "onOpenReport" | "ticketNames">) {
  const state = row.reportState;
  const tone = state !== undefined && Object.hasOwn(REPORT_TONE, state) ? REPORT_TONE[state] : "progress";
  const error = tone === "failed" || tone === "blocked" || tone === "attention";
  const text = row.text ?? "";
  const ticketId = row.reportTicketId;
  const seq = row.reportSeq;
  const ticket = ticketId === undefined ? undefined : ticketNames?.get(ticketId);
  const shown = ticket?.displayId ?? "Ticket";
  const title = ticket?.title ?? "Ticket work report";
  const arrival = state !== undefined && isResult(state) && onOpenReport !== undefined && ticketId !== undefined && seq !== undefined;
  const chip = (
    <span className={cx("chip rounded-sm border px-2", `chip-${tone}`, MONO, error ? "border-current bg-error-bg text-error" : tone === "ready" ? "border-current bg-paper text-ok" : "border-soft bg-paper text-mute")}>
      {state === undefined ? "Report" : stateLabel(state)}
    </span>
  );
  if (arrival) {
    // v29p's arrival turn: the Executor's name, one line saying what arrived, and the way into its document. A failure
    // keeps its chip, so it never reads as quiet as a finished Report; a question says so in its own line.
    return (
      <div className={cx(ROW, "report arrival flex flex-col gap-1", `report-${tone}`)} data-row-key={row.key ?? row.id} data-report-ticket={ticketId} data-report-seq={seq} data-report-at={row.reportReceivedAt} data-report-arrival="1" title={title}>
        <TurnHead who={`${shown} Executor`} tag={row.tag} at={row.at} now={now} />
        <p className="report-arrival m-0 line-clamp-2 text-base text-ink">{`Report 도착 · ${title}`}</p>
        <div className="report-meta flex flex-wrap items-center gap-2">
          {tone === "failed" || tone === "attention" ? chip : null}
          <button type="button" className={cx("report-open report-ref min-h-6 rounded-full bg-block px-2 text-mute hover:text-ink phone:min-h-(--target)", MONO)} onClick={() => onOpenReport(ticketId, seq)}>
            {`${shown} / Report #${seq} \u2197`}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className={cx(ROW, "report flex flex-col gap-2 rounded-sm border border-hair border-l-4 bg-page px-3 py-2", `report-${tone}`, error ? "border-l-error" : "border-l-line")} data-row-key={row.key ?? row.id} data-report-ticket={ticketId} data-report-seq={seq} data-report-at={row.reportReceivedAt} title={(text.split("\n")[0] ?? "").trim()}>
      <div className="report-meta flex items-center gap-2">
        {chip}
        <Tag label={row.tag} />
        <Stamp at={row.at} now={now} />
      </div>
      <ReportContent row={row} {...content} />
    </div>
  );
}

function UserRow({ row, now }: RowProps) {
  return (
    <div className={cx(ROW, "user", COLUMN)} data-row-key={row.key ?? row.id}>
      <TurnHead who="나" tag={row.tag} at={row.at} now={now} />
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
      <TurnHead who={speaker ?? "Executor"} tag={row.tag} at={row.at} now={now} />
      <div className="prose">
        <Markdown text={row.text ?? ""} cacheKey={markdownKey} />
      </div>
      {meta && <div className={cx("row-foot ts meta min-w-0 text-faint [overflow-wrap:anywhere]", MONO)}>{meta}</div>}
    </div>
  );
}

/** The answer being written now: a normal assistant row whose text grows, replaced by the entry when it commits. */
export function StreamingRow({ partial, tag, now, speaker }: { readonly partial: StreamingAnswer; readonly tag?: string; readonly now?: number; readonly speaker?: string }) {
  const blocks = partial.blocks.filter((block) => block.kind === "text" && block.text.length > 0);
  if (blocks.length === 0) return null;
  return (
    <div className={cx(ROW, "assistant", "streaming", COLUMN)} data-row-key={`partial:${partial.gen}`}>
      <TurnHead who={speaker ?? "Executor"} tag={tag} at={partial.since} now={now} />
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

function ProgressRow({ row, now, markdownKey, ticketNames }: RowProps & Pick<ReportContentProps, "markdownKey"> & Pick<RowListProps, "ticketNames">) {
  const ticket = row.reportTicketId === undefined ? undefined : ticketNames?.get(row.reportTicketId);
  return (
    <div className={cx(ROW, "progress", COLUMN)} data-row-key={row.key ?? row.id}>
      <TurnHead who={`${ticket?.displayId ?? "Ticket"} Executor · 진행`} tag={row.tag} at={row.at} now={now} />
      <div className={REPORT_TEXT_CLASS}>
        <Markdown text={row.text ?? ""} cacheKey={markdownKey} />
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

function rowElement(row: Row, key: string, level: string, { cards, runningRowId, onToggle, onCard, now, cacheKey, readFile, openQuestions, answerInterview, newAnswerId, onOpenReport, speaker, ticketNames }: RowListProps): ReactNode {
  const markdownKey = `${cacheKey ?? ""}:${key}:${row.at}`;
  switch (row.kind) {
    case "steps": return <StepsRow key={key} row={row} level={level} runningRowId={runningRowId} onToggle={onToggle} cards={cards} onCard={onCard} now={now} />;
    case "thought":
    case "thinking": return <ThoughtRow key={key} row={row} level={level} onToggle={onToggle} now={now} />;
    case "progress": return <ProgressRow key={key} row={row} now={now} markdownKey={markdownKey} ticketNames={ticketNames} />;
    case "report": return <ReportRow key={key} row={row} now={now} markdownKey={markdownKey} readFile={readFile} openQuestions={openQuestions} answerInterview={answerInterview} newAnswerId={newAnswerId} onOpenReport={onOpenReport} ticketNames={ticketNames} />;
    case "user": return <UserRow key={key} row={row} now={now} />;
    case "assistant": return <AssistantRow key={key} row={row} now={now} markdownKey={markdownKey} {...(speaker === undefined ? {} : { speaker })} />;
    default: return <QuietRow key={key} row={row} now={now} />;
  }
}

export function RowList(props: RowListProps) {
  return props.rows.flatMap((row) => {
    // Each row carries its key on its outermost node so folding and scroll restoration find the same line.
    const key = row.key ?? row.id;
    const drawn = rowElement(row, key, props.overrides.get(key) ?? defaultLevel(row.kind, row.role), props);
    const extra = props.after?.(key);
    return extra === undefined ? [drawn] : [drawn, <Fragment key={`after:${key}`}>{extra}</Fragment>];
  });
}
