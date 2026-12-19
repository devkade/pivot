// The page's vocabulary over the core's data, as plain values: fold levels, a Ticket's section and look, the list's
// order and reads, and the numbers a footer shows. Entries become transcript rows in `rows.ts`.

import type { ModelRef, Ticket, Usage } from "./types.ts";

/** The host reports whether a successful save took effect in the running session. */
export interface ModelSaveResult {
  readonly applied: string;
  readonly warning?: string;
}

const APPLIED: Readonly<Record<string, string>> = {
  live: "저장했습니다. 실행 중인 Pivot에 바로 적용했습니다.",
  restart: "저장했습니다. 다음 시작 시 적용됩니다.",
  unchanged: "이미 같은 설정이라 변경하지 않았습니다.",
};

/** Keep the host's warning alongside the application status in both model pickers. */
export function modelSaveMessage({ applied, warning }: ModelSaveResult): string {
  return `${APPLIED[applied] ?? applied}${warning === undefined ? "" : ` — ${warning}`}`;
}

/** The two levels a run can be drawn at, coarsest first. A thought row has its own shut/open pair; see `defaultLevel`. */
const FOLD_LEVELS = ["folded", "lines"] as const;
type FoldLevel = (typeof FOLD_LEVELS)[number];

/** What each role's runs fold to: every role starts shut, and a run opens with a click. Not user-configurable. */
const ROLE_DEFAULTS: Readonly<Record<string, FoldLevel>> = { main: "folded", executor: "folded" };

/** What a click on a run's own line does: shut opens to `lines`, anything else shuts. Only two states, as in Ultimate's
 * console; cards and thoughts inside open individually and are not part of this toggle. */
export function toggleFold(level: string): FoldLevel {
  return level === "folded" ? "lines" : "folded";
}

/** The level a row is drawn at before any click. A run (`steps`) follows its role's default; an unknown role starts
 * shut. A standalone thought row (`thought`, and the legacy `thinking` kind) always starts shut. */
export function defaultLevel(kind: string, role?: string): FoldLevel {
  if (kind === "steps") return ROLE_DEFAULTS[role ?? ""] ?? "folded";
  return "folded";
}

/** `ready` | `progress` | … from a report's `[report ticket …] state: ready; …` line; undefined for any other text. */
export function reportState(text: unknown): string | undefined {
  const match = /^\[report ticket [^\]]*\]\s*state:\s*([A-Za-z-]+)/.exec(typeof text === "string" ? text : "");
  return match?.[1];
}

/** The same line without the machine header: what the person wrote, from the first newline on. */
export function reportBody(text: unknown): string {
  const raw = typeof text === "string" ? text : "";
  const match = /^\[report ticket [^\]]*\][^\n]*\n?/.exec(raw);
  return match === null ? raw : raw.slice(match[0].length);
}

/** What a Report's state is called where a person reads it: Main's card, its Reports and a Report's own document. A
 * Ticket's status keeps its own words (`stateLabel`), which name how the work stands rather than how a Report ended. The
 * keys are the states this page knows, so the words and the kinds below are one list rather than two that must agree. */
const REPORT_STATE_WORDS = {
  progress: "진행", ready: "완료", blocked: "승인 대기", attention: "확인 필요", idle: "대기", failed: "실패", dropped: "중단", faulted: "오류",
} as const satisfies Record<string, string>;

/** A Report's state in one word, in the language the rest of the console is written in; an unfamiliar state as itself. */
export const reportStateWord = (state: string): string => (REPORT_STATE_WORDS as Readonly<Record<string, string>>)[state] ?? state;

/**
 * A question takes priority over its Report's state. Stored note Reports are progress Reports, so both share one kind.
 * `report` is a Report whose state this page does not know, drawn as itself.
 */
export type ReportKind = "question" | "report" | keyof typeof REPORT_STATE_WORDS;

/** Normalize stored note flags at the reading boundary; questions and outcome states keep their own kind. */
export function reportKind(facts: { readonly state?: string | undefined; readonly note?: boolean | undefined; readonly question?: boolean | undefined }): ReportKind {
  if (facts.question === true) return "question";
  if (facts.note === true) return "progress";
  const state = facts.state;
  return state !== undefined && Object.hasOwn(REPORT_STATE_WORDS, state) ? (state as keyof typeof REPORT_STATE_WORDS) : "report";
}

/** One vocabulary wherever a Report is drawn. */
export function reportKindWord(kind: ReportKind): string {
  if (kind === "question") return "질문";
  return kind === "report" ? "Report" : reportStateWord(kind);
}

/**
 * A Report's kind as a surface names it: the chip on Main's card, the head of its own document and the Inbox's row all read
 * this, so one Report is never two words in one page. A question is what it is; everything else is the Report its state
 * ended as, and a stored note Report is the progress Report it has always been (`reportKind`).
 */
export function reportKindLabel(kind: ReportKind): string {
  const word = reportKindWord(kind);
  return kind === "question" ? word : `${word} 보고`;
}

// One lookup from a Ticket's status to its sidebar section, so a status is read in exactly one place instead of a
// second boolean repeating the same split.
export const TICKET_SECTION: Readonly<Record<string, "inFlight" | "finished">> = {
  working: "inFlight",
  attention: "inFlight",
  blocked: "inFlight",
  idle: "inFlight",
  faulted: "inFlight",
  failed: "inFlight",
  completed: "finished",
  dropped: "finished",
  stopped: "finished",
};

/** Working and non-blocking Attention carry on; Blocked, Idle and ended/error states are not running work. */
export function runningTicketCount(tickets: readonly Pick<Ticket, "status">[]): number {
  return tickets.filter((ticket) => ticket.status === "working" || ticket.status === "attention").length;
}

const statusesOf = (section: "inFlight" | "finished"): string[] => Object.keys(TICKET_SECTION).filter((status) => TICKET_SECTION[status] === section);

/** The statuses of each section, for the list's reads: `status=` filters of `/api/tickets`. */
export const SECTION_STATUSES = { inFlight: statusesOf("inFlight"), finished: statusesOf("finished") };

interface TicketLook {
  readonly icon: string;
  readonly tone: string;
  readonly word: string;
}

// How each status reads in a list row: a glyph, a tone and a short word, so the state is never a glyph alone (#149).
// Blocked waits for a person's answer (GLOSSARY: Blocked); Attention has a question but carries on with its
// recommendation (GLOSSARY: Attention): they share neither glyph nor tone.
export const TICKET_LOOK: Readonly<Record<string, TicketLook>> = {
  working: { icon: "\u25cf", tone: "working", word: "진행 중" },
  idle: { icon: "\u25cb", tone: "muted", word: "대기 중" },
  attention: { icon: "?", tone: "attention", word: "질문 있음" },
  blocked: { icon: "!", tone: "blocked", word: "답 필요" },
  faulted: { icon: "\u2717", tone: "failed", word: "오류" },
  failed: { icon: "\u2717", tone: "failed", word: "실패" },
  completed: { icon: "\u2713", tone: "completed", word: "완료" },
  dropped: { icon: "\u2013", tone: "muted", word: "중단" },
  stopped: { icon: "\u25a0", tone: "muted", word: "중지됨" },
};

/** A status the page does not know yet still reads as something: its own name, in a muted tone. */
export const lookOf = (status: string): TicketLook => (Object.hasOwn(TICKET_LOOK, status) ? (TICKET_LOOK[status] as TicketLook) : { icon: "\u00b7", tone: "muted", word: status });

// The oldest open question's age decides among the Tickets that wait on a person; a Ticket with none sorts last.
const oldestQuestion = (ticket: Ticket): number => Math.min(...(ticket.questions ?? []).map((question) => question.askedAt), Number.POSITIVE_INFINITY);
const WAITS: Readonly<Record<string, number>> = { blocked: 0, attention: 1 };

/**
 * The in-flight section's order: Blocked, then Attention, each longest-waiting question first; then every other
 * Ticket, newest activity first. A new array; `tickets` is left as it was.
 */
export function sortInFlight<T extends Ticket>(tickets: readonly T[]): T[] {
  const rank = (ticket: T): number => WAITS[ticket.status] ?? 2;
  return [...tickets].sort((a, b) => rank(a) - rank(b) || (rank(a) < 2 ? oldestQuestion(a) - oldestQuestion(b) : 0) || b.updatedAt - a.updatedAt);
}

interface TicketsPage<T> {
  readonly items: readonly T[];
  readonly next?: string | undefined;
  readonly counts?: Readonly<Record<string, number>> | undefined;
}

/**
 * Reads pages of a list until `more(items)` says enough or the cursor runs out: `readPage(cursor)` answers one page,
 * `{ items, next, counts }`. A cursor that does not move ends the read as if exhausted, so a server that repeats one
 * never loops it. Answers every item read, the cursor after them (`undefined` when none remain), and the last page's
 * counts.
 */
export async function collectPages<T>(readPage: (cursor: string | undefined) => Promise<TicketsPage<T>>, more: (items: T[]) => boolean = () => true): Promise<{ items: T[]; next: string | undefined; counts: TicketsPage<T>["counts"] }> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await readPage(cursor);
    items.push(...page.items);
    const next = page.next === cursor ? undefined : page.next;
    if (next === undefined || !more(items)) return { items, next, counts: page.counts };
    cursor = next;
  }
}

/**
 * The list's reads joined into one, a Ticket once. The in-flight and finished reads run side by side (and a paged read
 * can meet a Ticket twice when its activity moves it). A Stopped Ticket cannot resume, and its summary can lose the
 * live progress timestamp, so Stopped wins over other states. Otherwise prefer the newest activity, breaking ties in
 * favor of the last copy. The Ticket keeps its first position in the list.
 */
export function joinReads<T extends Ticket>(...reads: (readonly T[])[]): T[] {
  const byId = new Map<string, T>();
  for (const ticket of reads.flat()) {
    const seen = byId.get(ticket.ticketId);
    if (seen === undefined) {
      byId.set(ticket.ticketId, ticket);
      continue;
    }
    const stopped = ticket.status === "stopped";
    const seenStopped = seen.status === "stopped";
    if (stopped !== seenStopped ? stopped : ticket.updatedAt >= seen.updatedAt) byId.set(ticket.ticketId, ticket);
  }
  return [...byId.values()];
}

/** `"<provider>/<model>"` to the model id alone, for the toolbar, the picker and the transcript. */
export function shortModel(model: string | undefined): string {
  if (!model) return "";
  const at = model.indexOf("/");
  return at === -1 ? model : model.slice(at + 1);
}

/** `278000` as `278k`, `17000000` as `17M`, one decimal under ten (`1.0M`); below a thousand as it is. */
function abbreviate(count: number): string {
  if (!Number.isFinite(count)) return "0";
  const abs = Math.abs(count);
  // Rounded first, so 9.95M reads 10M rather than a decimal that the rounding then contradicts.
  const unit = (per: number, suffix: string): string => {
    const rounded = Math.round((abs / per) * 10) / 10;
    return `${rounded >= 10 ? Math.round(rounded) : rounded.toFixed(1)}${suffix}`;
  };
  if (abs >= 1_000_000) return unit(1_000_000, "M");
  if (abs >= 1_000) return unit(1_000, "k");
  return String(Math.round(count));
}

export function formatUsage(usage: Usage): string {
  return `\u2191${abbreviate(usage.input)} \u2193${abbreviate(usage.output)} R${abbreviate(usage.cacheRead)} W${abbreviate(usage.cacheWrite)}`;
}

/** `26.0%/1.0M`: the share and the window it is a share of, one decimal each. */
export function formatContext(percent: number, contextWindow: number): string {
  return `${percent.toFixed(1)}%/${abbreviate(contextWindow)}`;
}

/** `$0.847`: three decimals, the granularity a footer can show. */
export function formatCost(cost: number): string {
  return `$${cost.toFixed(3)}`;
}

/** `$3/$15`: a model's price per million tokens, in and out, rounded to at most two decimals. */
export function formatPrice(cost: { input: number; output: number }): string {
  const round = (value: number): number => Math.round(value * 100) / 100;
  return `$${round(cost.input)}/$${round(cost.output)}`;
}

/** The level after `current` in `levels`, wrapping to the first; `undefined` with nothing to cycle to (no levels, or
 * only one). A `current` the list does not hold (an older response's level, since clamped away) wraps to the first. */
export function nextLevel(levels: readonly string[] | undefined, current: string): string | undefined {
  if (!levels || levels.length < 2) return undefined;
  const at = levels.indexOf(current);
  return levels[(at + 1) % levels.length];
}

/** Every prompt token of one response: `input + cacheRead + cacheWrite`. The Anthropic API counts only the tokens after
 * the last cache breakpoint as `input` and reports the ones written to the cache this turn as `cacheWrite`, so leaving
 * `cacheWrite` out reads a cold prefix as a hit (#120). A provider that reports no cache write gives 0 there. */
function promptTokens(usage: Usage): number {
  return usage.input + usage.cacheRead + usage.cacheWrite;
}

/** `cacheRead / (input + cacheRead + cacheWrite)` in percent; 0 with no prompt tokens at all, never NaN. */
export function cacheHitRate(usage: Usage): number {
  const base = promptTokens(usage);
  return base === 0 ? 0 : (usage.cacheRead / base) * 100;
}

/** `99.85%`: two decimals, because a context near a million tokens puts almost every response between 99.5% and 100%,
 * where one decimal reads them all as `99.9%`. */
export function formatHitRate(usage: Usage): string {
  return `${cacheHitRate(usage).toFixed(2)}%`;
}

/** `(input + cacheRead + cacheWrite) / contextWindow` in percent; `undefined` with no known window, never a guess. */
export function contextUsePercent(usage: Usage, contextWindow: number | undefined): number | undefined {
  if (!contextWindow) return undefined;
  return (promptTokens(usage) / contextWindow) * 100;
}

/** The status line's tone class past the warning and error thresholds; `undefined` below both. */
export function contextTone(percent: number | undefined): "err" | "warn" | undefined {
  if (percent === undefined) return undefined;
  if (percent > 90) return "err";
  if (percent > 70) return "warn";
  return undefined;
}

const THINKING_LABELS: Readonly<Record<string, string>> = { off: "끔", minimal: "최소", low: "낮음", medium: "중간", high: "높음", xhigh: "매우 높음" };

export const thinkingLabel = (level = "off"): string => (Object.hasOwn(THINKING_LABELS, level) ? (THINKING_LABELS[level] as string) : level);

/** `provider/model` as the picker and the status line spell a model. */
export const modelName = (model: ModelRef): string => `${model.provider}/${model.model}`;
