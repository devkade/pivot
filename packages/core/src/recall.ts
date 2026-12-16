// #498: recall earlier decisions and discussions by meaning from Main's own durable conversation history. The search
// is lexical (BM25 over words, with Hangul/Han/Kana character bigrams and no embeddings): entries are immutable and a
// full scan is small, so no derived store is needed. Every hit is a pointer with its EntryId, source, time and a
// verification path, never a paraphrase to repeat. It reads only Main's own conversation (never an Executor transcript
// or a tool result) and it never changes the decision ledger or grants authority: a historical decision or old grant
// found here is not current approval.

import type { Cursor, EntryRecord } from "@earendil-works/pi-durable";
import { DEFAULT_TIME_ZONE } from "@pivot/extension-api";
import type { ApprovalView, PendingDecisionView } from "./api.ts";
import { CTX } from "./ctx.ts";
import { decisionScopeText, decisionSourceText, readDecisions } from "./decisions.ts";
import { MainQuestionsDoc } from "./docs.ts";
import { renderEntry } from "./entries.ts";
import { CoreError } from "./errors.ts";
import type { Runtime } from "./runtime-context.ts";
import { clip, isoOf, TOOL_OUTPUT_MAX } from "./view-text.ts";

const PAGE = 200;
const DEFAULT_LIMIT = 5;
/** The most candidates one recall call returns. */
export const RECALL_LIMIT_MAX = 10;
/** The most characters a recall query may carry. */
export const RECALL_QUERY_MAX = 500;
const SNIPPET_MAX = 220;
const BM25_K1 = 1.2;
const BM25_B = 0.75;
const MIN_COVERAGE = 0.6;
const MIN_RELATIVE_SCORE = 0.35;

/** What kind of record a recall candidate points at, named as the console names its entry. */
export type RecallKind = "trigger" | "assistant" | "report" | "question" | "decision";

/** The decision-ledger record a recall candidate is a snapshot of, if it is one. */
export interface RecallDecisionInfo {
  readonly record: "pending" | "approval";
  readonly id: string;
  /** The ledger's state now, not just the state the snapshot carried. */
  readonly state: string;
}

/** One historical candidate: a lead to verify, never the original text or an authority by itself. */
export interface RecallCandidate {
  /** The stored entry's id, as `read_entry` takes it. */
  readonly entryId: number;
  /** Milliseconds since the Unix epoch, when the record was written. */
  readonly at: number;
  readonly kind: RecallKind;
  /** The original source and record kind in words, such as a Report's Ticket or a ledger record id. */
  readonly source: string;
  /** A short one-line excerpt for recognizing the record; confirm the original by its entryId. */
  readonly snippet: string;
  /** The tool call that reads the original record back. */
  readonly verify: string;
  readonly score: number;
  /** Present when the entry is a snapshot of a pending decision or approval in the ledger. */
  readonly decision?: RecallDecisionInfo;
  /** A newer entry that also matched the query, when one exists; read it to check for a reversal. */
  readonly supersededBy?: number;
}

/** What one recall call found, newest or most relevant first, bounded to the requested limit. */
export interface RecallResult {
  readonly query: string;
  readonly asOf: number;
  readonly candidates: readonly RecallCandidate[];
  /** How many candidates matched before the limit was applied. */
  readonly total: number;
}

/** What Main asks `recall`: the words describing the earlier record, and how many candidates to show. */
export interface RecallInput {
  readonly query: string;
  readonly limit?: number;
}

interface QueryUnit {
  readonly word: string;
  readonly tokens: readonly string[];
}

interface Query {
  readonly phrase: string;
  readonly units: readonly QueryUnit[];
  readonly tokens: readonly string[];
}

interface Doc {
  readonly entryId: number;
  readonly at: number;
  readonly kind: RecallKind;
  readonly source: string;
  readonly display: string;
  readonly normalized: string;
  readonly tokens: ReadonlyMap<string, number>;
  readonly length: number;
  readonly decision?: RecallDecisionInfo;
}

interface Scored {
  readonly doc: Doc;
  readonly score: number;
}

const CJK_CHAR = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
const WORD = /[\p{L}\p{N}]+/gu;

// Function words and meta words carry no topic. Removing them keeps "what did we decide about X" from matching every
// entry that says "decide" and makes the search about X. Korean entries remove the common question/phrase words whole.
const STOPWORDS = new Set([
  "a", "about", "again", "all", "an", "and", "any", "anything", "are", "as", "at", "be", "been", "before", "being", "but", "by",
  "can", "could", "decide", "decided", "decides", "deciding", "decision", "decisions", "did", "do", "does", "doing", "done",
  "earlier", "for", "from", "had", "has", "have", "he", "her", "hers", "him", "his", "how", "i", "if", "in", "into", "is",
  "it", "its", "just", "keep", "kept", "last", "me", "my", "no", "of", "ok", "okay", "on", "or", "our", "ours", "out",
  "over", "person", "please", "previously", "recent", "recently", "recall", "remember", "said", "say", "says", "she",
  "should", "so", "some", "something", "someone", "tell", "than", "that", "the", "their", "theirs", "them", "then",
  "there", "these", "they", "this", "those", "to", "told", "too", "us", "was", "we", "week", "were", "what", "when",
  "where", "which", "who", "whom", "why", "will", "with", "would", "yeah", "yep", "yes", "you", "your", "yours",
  "거", "것", "그", "그때", "그리고", "그런데", "근데", "기억", "나", "내", "너", "누가", "누구", "다시", "대해",
  "대한", "대해서", "대해선", "때", "뭐", "뭐라고", "무엇", "말했어", "말했지", "어디", "어떤", "어떻게", "언제",
  "왜", "우리", "이", "이전에", "있어", "있어요", "있다", "저", "저희", "전에", "제", "주에", "지금", "지난", "찾아줘",
  "알려줘", "해줘", "했어", "했어요", "했지", "했다", "하기로", "관해", "관련", "관해서", "결정", "결정했어", "결정했지",
]);

function normalizeText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/['’]s\b/g, "");
}

function stem(word: string): string {
  if (/^\d+$/.test(word)) return word;
  let s = word;
  if (s.length > 5 && s.endsWith("ies")) s = `${s.slice(0, -3)}y`;
  else if (s.length > 5 && s.endsWith("ing")) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith("ed")) s = s.slice(0, -2);
  else if (s.length > 4 && s.endsWith("es")) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss")) s = s.slice(0, -1);
  if (s.length > 5 && s.endsWith("al")) s = s.slice(0, -2);
  if (s.length > 3 && s.endsWith("e")) s = s.slice(0, -1);
  return s;
}

// One word's tokens: Latin words become one light stem, CJK runs become overlapping character bigrams (a one-character
// run stays itself). Hangul particles and English inflections still share tokens with the word they attach to.
function wordTokens(word: string): string[] {
  const tokens: string[] = [];
  let at = 0;
  while (at < word.length) {
    const char = word[at] ?? "";
    const cjk = CJK_CHAR.test(char);
    let end = at + 1;
    while (end < word.length && CJK_CHAR.test(word[end] ?? "") === cjk) end += 1;
    const run = word.slice(at, end);
    if (cjk) {
      if (run.length === 1) tokens.push(run);
      else for (let index = 0; index + 1 < run.length; index += 1) tokens.push(run.slice(index, index + 2));
    } else {
      tokens.push(stem(run));
    }
    at = end;
  }
  return tokens;
}

function termsOf(text: string): { readonly tokens: Map<string, number>; readonly length: number } {
  const tokens = new Map<string, number>();
  let length = 0;
  for (const raw of normalizeText(text).match(WORD) ?? []) {
    if (STOPWORDS.has(raw)) continue;
    for (const token of wordTokens(raw)) {
      tokens.set(token, (tokens.get(token) ?? 0) + 1);
      length += 1;
    }
  }
  return { tokens, length };
}

function queryOf(text: string): Query {
  const phrase = normalizeText(text).replace(/\s+/g, " ").trim();
  const units: QueryUnit[] = [];
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const raw of phrase.match(WORD) ?? []) {
    if (STOPWORDS.has(raw)) continue;
    const unitTokens = wordTokens(raw);
    if (unitTokens.length === 0) continue;
    units.push({ word: raw, tokens: unitTokens });
    for (const token of unitTokens) {
      if (seen.has(token)) continue;
      seen.add(token);
      tokens.push(token);
    }
  }
  return { phrase, units, tokens };
}

function unitMatches(unit: QueryUnit, tokens: ReadonlyMap<string, number>): boolean {
  let matched = 0;
  for (const token of unit.tokens) if (tokens.has(token)) matched += 1;
  if (unit.tokens.length <= 2) return matched === unit.tokens.length;
  return matched >= Math.ceil(unit.tokens.length * 0.5);
}

// Okapi BM25 over the matching entries, with a coverage gate so a query's topic must be present (not just one
// incidental word) and a relative floor so weak hits do not crowd out a no-match answer. Recency breaks ties.
function rankDocs(docs: readonly Doc[], query: Query): Scored[] {
  if (docs.length === 0 || query.units.length === 0) return [];
  const df = new Map<string, number>();
  for (const doc of docs) for (const token of doc.tokens.keys()) df.set(token, (df.get(token) ?? 0) + 1);
  const terms = query.tokens.filter((token) => df.has(token));
  if (terms.length === 0) return [];
  const total = docs.length;
  const averageLength = docs.reduce((sum, doc) => sum + doc.length, 0) / total || 1;
  const scored: Scored[] = [];
  for (const doc of docs) {
    let matchedUnits = 0;
    for (const unit of query.units) if (unitMatches(unit, doc.tokens)) matchedUnits += 1;
    if (matchedUnits === 0) continue;
    if (query.units.length > 1 && matchedUnits / query.units.length < MIN_COVERAGE) continue;
    let score = 0;
    for (const term of terms) {
      const tf = doc.tokens.get(term) ?? 0;
      if (tf === 0) continue;
      const frequency = df.get(term) ?? 0;
      const idf = Math.log(1 + (total - frequency + 0.5) / (frequency + 0.5));
      score += (idf * (tf * (BM25_K1 + 1))) / (tf + BM25_K1 * (1 - BM25_B + (BM25_B * doc.length) / averageLength));
    }
    if (score <= 0) continue;
    if (query.phrase.length >= 3 && doc.normalized.includes(query.phrase)) score *= 1.15;
    scored.push({ doc, score });
  }
  if (scored.length === 0) return [];
  const top = scored.reduce((best, item) => Math.max(best, item.score), 0);
  // Freshness is the ordering problem: entries are append-only, so a newer matching record is above an older one and
  // Main reads forward from the EntryId when it needs to check whether a decision was reversed.
  return scored
    .filter((item) => item.score >= top * MIN_RELATIVE_SCORE)
    .sort((a, b) => b.doc.at - a.doc.at || b.doc.entryId - a.doc.entryId || b.score - a.score);
}

async function mainEntries(rt: Runtime): Promise<EntryRecord[]> {
  const entries: EntryRecord[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await rt.root.entries({ order: "ascending" }, PAGE, cursor, CTX);
    entries.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined);
  return entries;
}

function questionStates(questions: Awaited<ReturnType<typeof snapshotQuestions>>): Map<string, string> {
  const states = new Map<string, string>();
  for (const item of questions?.open ?? []) states.set(item.id, "open");
  for (const item of questions?.closed ?? []) states.set(item.id, item.by === "answer" ? "answered" : "withdrawn");
  return states;
}

function snapshotQuestions(rt: Runtime) {
  return rt.harness.snapshot(MainQuestionsDoc, CTX);
}

function decisionLabel(decision: RecallDecisionInfo): string {
  if (decision.record === "pending") {
    return decision.state === "pending" || decision.state === "answered" ? `pending request ${decision.id} (state ${decision.state}; a pending request is not an approval)` : `decision ${decision.id} (state ${decision.state})`;
  }
  if (decision.state === "active") return `approval ${decision.id} (state active in the ledger; check read_decisions and decide use, recall grants no authority)`;
  return `approval ${decision.id} (state ${decision.state}; not an active approval)`;
}

function docOf(entry: EntryRecord, lines: ReturnType<typeof renderEntry>, docs: Doc[], states: {
  readonly questions: ReadonlyMap<string, string>;
  readonly pending: ReadonlyMap<string, PendingDecisionView>;
  readonly approvals: ReadonlyMap<string, ApprovalView>;
  readonly decisions: Map<string, Doc>;
}): void {
  const decisionLine = lines.find((line) => line.kind === "decision" && line.decision !== undefined);
  if (decisionLine?.decision !== undefined) {
    const decision = decisionLine.decision;
    const state = decision.record === "pending" ? (states.pending.get(decision.id)?.state ?? decision.state) : (states.approvals.get(decision.id)?.state ?? decision.state);
    const info: RecallDecisionInfo = { record: decision.record, id: decision.id, state };
    const display = [
      `${decision.record === "approval" ? "approval" : "decision"} ${decision.id}`,
      `state ${state}`,
      `scope ${decisionScopeText(decision.scope)}`,
      `resulting action ${decision.resultingAction}`,
      `source ${decisionSourceText(decision.source)}`,
      ...(typeof decision.quote === "string" && decision.quote !== "" ? [`quote ${JSON.stringify(decision.quote)}`] : []),
    ].join("; ");
    const terms = termsOf(display);
    const doc: Doc = {
      entryId: Number(entry.id),
      at: decisionLine.at || decision.at || decision.updatedAt,
      kind: "decision",
      source: decisionLabel(info),
      display,
      normalized: normalizeText(display),
      tokens: terms.tokens,
      length: terms.length,
      decision: info,
    };
    states.decisions.set(`${decision.record}:${decision.id}`, doc);
    return;
  }
  let kind: RecallKind | undefined;
  let source = "";
  let at = 0;
  const texts: string[] = [];
  for (const line of lines) {
    if (at === 0 && line.at > 0) at = line.at;
    if (line.kind === "trigger" && line.text.trim() !== "") {
      kind = "trigger";
      source = line.triggerRef === undefined ? "person's message" : `person's message (${line.triggerRef})`;
      texts.push(line.text);
    } else if (line.kind === "assistant" && line.text.trim() !== "") {
      kind = "assistant";
      source = "Main's reply";
      texts.push(line.text);
    } else if (line.kind === "report" && line.report !== undefined) {
      kind = "report";
      const ticket = line.report.ticketId === undefined ? "ticket" : `ticket ${line.report.ticketId}`;
      const seq = line.report.seq === undefined ? "" : ` #${line.report.seq}`;
      source = `report from ${ticket}${seq} (${line.report.state})`;
      texts.push(`${line.report.text}${line.report.evidence === undefined ? "" : `\n${line.report.evidence}`}`);
    } else if (line.kind === "question" && line.question !== undefined && line.question.event === "asked" && (line.question.text ?? "") !== "") {
      kind = "question";
      const state = states.questions.get(line.question.id);
      source = `question ${line.question.id}${state === undefined ? "" : ` (${state})`}`;
      texts.push(line.question.text ?? "");
    }
  }
  if (kind === undefined || texts.length === 0) return;
  const display = texts.join("\n");
  const terms = termsOf(display);
  docs.push({
    entryId: Number(entry.id),
    at,
    kind,
    source,
    display,
    normalized: normalizeText(display),
    tokens: terms.tokens,
    length: terms.length,
  });
}

function findIn(lower: string, word: string): number {
  let probe = word;
  while (probe.length >= 2) {
    const at = lower.indexOf(probe);
    if (at >= 0) return at;
    if (!CJK_CHAR.test(probe.at(-1) ?? "")) break;
    probe = probe.slice(0, -1);
  }
  return -1;
}

function snippetOf(text: string, query: Query): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= SNIPPET_MAX) return flat;
  const lower = flat.toLowerCase();
  let index = -1;
  for (const unit of query.units) {
    const at = findIn(lower, unit.word);
    if (at >= 0 && (index < 0 || at < index)) index = at;
  }
  const start = Math.max(0, Math.max(index, 0) - Math.floor(SNIPPET_MAX / 3));
  const end = Math.min(flat.length, start + SNIPPET_MAX);
  return `${start > 0 ? "..." : ""}${flat.slice(start, end)}${end < flat.length ? "..." : ""}`;
}

function verifyOf(candidate: { readonly entryId: number; readonly decision?: RecallDecisionInfo }): string {
  if (candidate.decision !== undefined) return `read_entry {"entryId":${candidate.entryId}} and read_decisions {"all":true}`;
  return `read_entry {"entryId":${candidate.entryId}}`;
}

/**
 * Finds earlier records in Main's own conversation by meaning. Returns ranked candidates with their EntryIds and
 * verification paths, after a compaction or `/clear` as before them. Read-only: it never changes the decision ledger
 * and never treats a historical record as approval. Rejects `invalid_input` for an empty query or an out-of-range limit.
 */
export async function recall(rt: Runtime, input: RecallInput): Promise<RecallResult> {
  if (typeof input !== "object" || input === null || typeof input.query !== "string") throw new CoreError("invalid_input", "recall: query must be a string");
  const queryText = input.query.trim();
  if (queryText === "") throw new CoreError("invalid_input", "recall: query must not be empty");
  if (queryText.length > RECALL_QUERY_MAX) throw new CoreError("invalid_input", `recall: query is longer than ${RECALL_QUERY_MAX} characters`);
  const limit = input.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > RECALL_LIMIT_MAX) {
    throw new CoreError("invalid_input", `recall: limit must be an integer from 1 to ${RECALL_LIMIT_MAX}`);
  }
  const query = queryOf(queryText);
  const [entries, ledger, questions] = await Promise.all([mainEntries(rt), readDecisions(rt), snapshotQuestions(rt)]);
  const docs: Doc[] = [];
  const states = {
    questions: questionStates(questions),
    pending: new Map(ledger.decisions.map((item) => [item.id, item] as const)),
    approvals: new Map(ledger.approvals.map((item) => [item.id, item] as const)),
    decisions: new Map<string, Doc>(),
  };
  // The request that led to this tool call (the latest Trigger, or a Report relay) is not an earlier record: a Trigger
  // is excluded from the candidates, and a Report request leaves earlier Triggers eligible.
  let requestTrigger: number | undefined;
  for (const entry of entries) {
    const lines = renderEntry(entry);
    if (lines.some((line) => line.kind === "trigger")) requestTrigger = Number(entry.id);
    else if (lines.some((line) => line.kind === "report")) requestTrigger = undefined;
    docOf(entry, lines, docs, states);
  }
  const candidates = docs.filter((doc) => !(doc.kind === "trigger" && doc.entryId === requestTrigger));
  const decisionDocs = [...states.decisions.values()];
  const ranked = rankDocs([...candidates, ...decisionDocs], query);
  const picked = ranked.slice(0, limit);
  const newer = ranked.filter((item) => item.doc.entryId > 0);
  const result: RecallCandidate[] = picked.map((item) => {
    const newerId = newer.filter((other) => other.doc.entryId > item.doc.entryId).reduce((max, other) => Math.max(max, other.doc.entryId), 0);
    return {
      entryId: item.doc.entryId,
      at: item.doc.at,
      kind: item.doc.kind,
      source: item.doc.source,
      snippet: snippetOf(item.doc.display, query),
      verify: verifyOf({ entryId: item.doc.entryId, ...(item.doc.decision === undefined ? {} : { decision: item.doc.decision }) }),
      score: Math.round(item.score * 1000) / 1000,
      ...(item.doc.decision === undefined ? {} : { decision: item.doc.decision }),
      ...(newerId > 0 ? { supersededBy: newerId } : {}),
    };
  });
  return { query: queryText, asOf: rt.now(), candidates: result, total: ranked.length };
}

/**
 * The text Main reads from `recall`: one line per candidate naming its EntryId, kind, time, source, snippet and
 * verification path, plus the boundary that recall only finds historical leads and grants no authority.
 */
export function formatRecall(result: RecallResult, timeZone: string = DEFAULT_TIME_ZONE): string {
  const header = `recall: ${result.candidates.length === 0 ? "no candidates" : `${result.candidates.length} of ${result.total} candidates`} for ${JSON.stringify(clip(result.query, 120))}; historical leads only, never an approval or current authority; asof ${isoOf(result.asOf, timeZone)}`;
  const footer =
    "recall reads only Main's own conversation, never an Executor transcript or tool output, and never approves, revokes or uses anything; for current pending decisions or approvals call read_decisions, and act on an approval only with decide use after checking it.";
  if (result.candidates.length === 0) return [header, "no matching earlier record; try other words.", footer].join("\n");
  const lines = result.candidates.map((candidate) => {
    const decision =
      candidate.decision === undefined
        ? ""
        : candidate.decision.record === "pending"
          ? `; ledger state ${candidate.decision.state} (a pending request is not an approval)`
          : candidate.decision.state === "active"
            ? "; ledger state active (check read_decisions and decide use; recall grants no authority)"
            : `; ledger state ${candidate.decision.state} (not an active approval)`;
    const newer = candidate.supersededBy === undefined ? "" : `; newer matching entry ${candidate.supersededBy} exists, read it to check for a reversal`;
    return `- entry ${candidate.entryId} ${candidate.kind} ${isoOf(candidate.at, timeZone)} (${candidate.source}${decision}): ${JSON.stringify(candidate.snippet)} | verify: ${candidate.verify}${newer}`;
  });
  const shown: string[] = [];
  let used = header.length + footer.length + 2;
  for (const line of lines) {
    if (shown.length > 0 && used + line.length + 1 > TOOL_OUTPUT_MAX) break;
    shown.push(line);
    used += line.length + 1;
  }
  const left = lines.length - shown.length;
  return [header, ...shown, ...(left > 0 ? [`+${left} more candidates; narrow the query or lower limit`] : []), footer].join("\n");
}
