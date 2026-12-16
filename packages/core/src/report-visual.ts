// Visual-first Reports: a completion Report leads with evidence a person can read at a glance, or says plainly that no
// truthful visual exists. The contract is checked before any write, and the same markdown shapes the console folds
// (observations and the completion preview) are read structurally here, never by language.
import type { ReportBlock, ReportPicture } from "@pivot/extension-api";
import { CoreError } from "./errors.ts";
import { isRecord } from "./type-guards.ts";

/** One line the tool description, prompt and every refusal carry: the lead rule and both ways to meet it. */
export const VISUAL_LEAD_RULE =
  'A completion/1 Report leads `body` with meaningful visual evidence immediately after the concise summary `text`: body[0] is {kind:"picture", picture} (a screenshot/file, chart, Pele diagram, sequence, diff/tree/code), or focused structured evidence ({kind:"changed", lines, files}, {kind:"commands", items} with observed output, or a Markdown table in {kind:"markdown", text}); when no truthful visual exists, body[0] is {kind:"markdown", text:"why no visual is available", visualEvidence:"unavailable"}. Failed and dropped Reports follow the same rule; never invent a picture.';

const invalid = (why: string): CoreError => new CoreError("invalid_input", `report: ${why}`);

/** The optional `visualEvidence` field on a body's markdown block: explicit honest unavailability, never a visual. */
export function visualEvidenceUnavailable(block: ReportBlock): boolean {
  return isRecord(block) && block.kind === "markdown" && (block as { readonly visualEvidence?: unknown }).visualEvidence === "unavailable";
}

/** True when the tool marked this block as the visual lead that goes directly after the conclusion. */
export function isVisualLeadBlock(block: ReportBlock): boolean {
  return isRecord(block) && (block as { readonly lead?: unknown }).lead === true;
}

const detailCount = (text: string): number => Array.from(text.normalize("NFKC")).filter((ch) => /[\p{L}\p{N}]/u.test(ch)).length;

/** Parse a GFM pipe table structurally, ignoring code fences: two or more columns, a delimiter row and a data row. */
export function hasMarkdownTable(text: string): boolean {
  const cellsOf = (line: string): string[] => {
    const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
    return trimmed.split("|").map((cell) => cell.trim());
  };
  const delimiter = (cells: readonly string[]): boolean => cells.length >= 2 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
  const lines = text.split(/\r?\n/);
  let inFence = false;
  let fence = "";
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1] ?? "";
      if (!inFence) { inFence = true; fence = marker; }
      else if (marker.startsWith(fence[0] ?? "`") && marker.length >= fence.length) inFence = false;
      continue;
    }
    if (inFence || !trimmed.includes("|")) continue;
    const header = cellsOf(trimmed);
    if (header.length < 2) continue;
    const next = lines[index + 1];
    if (next === undefined) continue;
    const division = cellsOf(next);
    if (division.length !== header.length || !delimiter(division)) continue;
    for (let row = index + 2; row < lines.length; row++) {
      const candidate = lines[row] ?? "";
      if (!candidate.trim().includes("|")) break;
      const cells = cellsOf(candidate);
      if (cells.length === header.length && cells.some((cell) => cell !== "")) return true;
    }
  }
  return false;
}

function pictureProblem(picture: ReportPicture): string | undefined {
  switch (picture.type) {
    case "tree":
    case "diff":
    case "code":
      return picture.lines.some((line) => line.trim() !== "")
        ? undefined
        : `a ${picture.type} picture with only blank lines is not evidence; include the real ${picture.type === "diff" ? "diff" : picture.type === "tree" ? "file tree" : "excerpt"}`;
    case "sequence":
      return picture.messages.some((message) => message.from.trim() !== "" && message.to.trim() !== "" && message.label.trim() !== "")
        ? undefined
        : "a sequence picture needs at least one labelled message between named actors";
    case "chart": {
      const points = picture.variant === "scatter"
        ? picture.series.reduce((total, series) => total + series.points.length, 0)
        : picture.categories.length;
      if (points < 2) return "a chart needs at least two categories (bar/line) or points (scatter) to compare; use a commands or markdown table block for one measurement";
      if (picture.series.every((series) => series.name.trim() === "")) return "a chart series needs a name";
      return undefined;
    }
    case "pele":
      return picture.source.trim() === "" ? "a Pele picture needs Mermaid-syntax source" : undefined;
    case "file":
      return picture.path.trim() === "" ? "a file picture needs a relative path inside the Ticket's folder" : undefined;
  }
}

function firstBlockProblem(block: ReportBlock | undefined): string | undefined {
  if (block === undefined) return `body is required and must lead with meaningful visual evidence: ${VISUAL_LEAD_RULE}`;
  if (block.kind === "picture") {
    const problem = pictureProblem(block.picture);
    return problem === undefined ? undefined : `body[0] ${problem}`;
  }
  if (visualEvidenceUnavailable(block)) {
    const reason = block.kind === "markdown" ? block.text.trim() : "";
    if (detailCount(reason) < 8) {
      return 'body[0] visualEvidence:"unavailable" needs a concrete reason of at least 8 letters or digits in text: say what was unavailable and why (a screenshot the environment could not capture, a code-only change with no visual surface, an error before anything rendered)';
    }
    return undefined;
  }
  if (block.kind === "changed") {
    const rows = block.lines.some((line) => line.trim() !== "") || block.files.some((file) => file.trim() !== "");
    return rows ? undefined : "body[0] changed needs at least one real changed line or file";
  }
  if (block.kind === "commands") {
    const observed = block.items.some((item) => item.command.trim() !== "" && item.output.some((line) => line.trim() !== ""));
    return observed ? undefined : "body[0] commands needs at least one observed output line, not only the command that was run";
  }
  if (block.kind === "markdown") {
    return hasMarkdownTable(block.text) ? undefined : `body[0] is markdown without a table, so it carries no visual evidence; ${VISUAL_LEAD_RULE}`;
  }
  return `body[0] is ${block.kind}, which is display-only or not evidence; ${VISUAL_LEAD_RULE}`;
}

/** Why a completion Report's body does not meet the visual-first contract, or `undefined` when it does. */
export function visualLeadProblem(body: readonly ReportBlock[] | undefined): string | undefined {
  return firstBlockProblem(body?.[0]);
}

/** True when the submission boundary marked this block as writer-authored (never generated completion blocks). */
export function isAuthoredBlock(block: ReportBlock): boolean {
  return isRecord(block) && (block as { readonly authored?: unknown }).authored === true;
}

/**
 * Mark the writer's blocks as authored and a non-picture visual lead as `lead`, so the console can draw the lead and
 * Core's limits/decision first without language parsing. Never mutates the caller's array or blocks.
 */
function withVisualMarkers(body: readonly ReportBlock[]): readonly ReportBlock[] {
  const marked = body.map((block, index) => {
    const lead = index === 0 && block.kind !== "picture";
    if (isAuthoredBlock(block) && (!lead || isVisualLeadBlock(block))) return block;
    return { ...block, authored: true, ...(lead ? { lead: true } : {}) } as unknown as ReportBlock;
  });
  return marked.every((block, index) => block === body[index]) ? body : marked;
}

/**
 * Validate a new completion Report's visual-first lead and mark a non-picture lead for lowering. Plain and legacy
 * Reports without `completion` are returned unchanged.
 */
export function prepareReportVisual<T extends { readonly completion?: unknown; readonly body?: readonly ReportBlock[] }>(input: T): T {
  if (input.completion === undefined) return input;
  const body = input.body;
  const problem = visualLeadProblem(body);
  if (problem !== undefined) throw invalid(problem);
  if (body === undefined) return input;
  const marked = withVisualMarkers(body);
  return marked === body ? input : { ...input, body: marked };
}

/** Skip Pivot's optional `{{...}}` emphasis markers before a generated bold label, so emphasis styling and no styling parse alike. */
function skipMarkers(text: string, start: number): number {
  let at = start;
  for (;;) {
    const marker = /^\{\{[^{}]*\}\}\s*/.exec(text.slice(at));
    if (marker === null) return at;
    at += marker[0].length;
  }
}

/** A literal fenced block written by completionBlocks: fence length is longer than any backtick run in its content. */
function readBoldLiteral(text: string, start: number): { readonly label: string; readonly value: string; readonly end: number } | undefined {
  start = skipMarkers(text, start);
  if (!text.startsWith("**", start)) return undefined;
  const labelEnd = text.indexOf("**\n\n", start + 2);
  if (labelEnd < 0) return undefined;
  const label = text.slice(start + 2, labelEnd);
  if (label.length === 0 || label.includes("\n")) return undefined;
  const fenceStart = labelEnd + 4;
  if (!text.startsWith("```", fenceStart)) return undefined;
  let fenceLength = 0;
  while (text[fenceStart + fenceLength] === "`") fenceLength++;
  if (fenceLength < 3 || text.slice(fenceStart + fenceLength, fenceStart + fenceLength + 4) !== "text" || text[fenceStart + fenceLength + 4] !== "\n") return undefined;
  const contentStart = fenceStart + fenceLength + 5;
  const closing = `\n${"`".repeat(fenceLength)}`;
  const closeAt = text.indexOf(closing, contentStart);
  if (closeAt < 0) return undefined;
  const end = closeAt + closing.length;
  if (end !== text.length && text.slice(end, end + 2) !== "\n\n") return undefined;
  return { label, value: text.slice(contentStart, closeAt), end };
}

/** One raw observation block Core generated for `completion.observations`: a claim over a literal source/output. */
export function observationOf(text: string): { readonly claim: string; readonly raw: string } | undefined {
  const first = readBoldLiteral(text, 0);
  if (first === undefined || first.end !== text.length) return undefined;
  if (detailCount(first.value) === 0) return undefined;
  return { claim: first.label, raw: first.value };
}

/** The completion preview's two labelled literal frames, in whatever language completionBlocks labelled them. */
export function comparisonOf(text: string): { readonly beforeLabel: string; readonly before: string; readonly afterLabel: string; readonly after: string } | undefined {
  const first = readBoldLiteral(text, 0);
  if (first === undefined || text.slice(first.end, first.end + 2) !== "\n\n") return undefined;
  const second = readBoldLiteral(text, first.end + 2);
  if (second === undefined || second.end !== text.length) return undefined;
  return { beforeLabel: first.label, before: first.value, afterLabel: second.label, after: second.value };
}

/**
 * Remove generated observations already folded in the body from the global evidence string, but only when the raw is a
 * standalone blank-line-delimited unit equal to the observation. Annotated evidence quoting the same lines is left
 * verbatim; untouched content is never trimmed or rewritten.
 */
export function dedupeObservationEvidence(evidence: string | null, raws: readonly string[]): string | null {
  if (evidence === null) return null;
  let left = evidence;
  for (const raw of raws) {
    if (raw === "") continue;
    let from = 0;
    let found: { readonly start: number; readonly end: number } | undefined;
    for (;;) {
      const at = left.indexOf(raw, from);
      if (at < 0) break;
      const end = at + raw.length;
      const beforeOk = at === 0 || left.slice(at - 2, at) === "\n\n";
      const afterOk = end === left.length || left.slice(end, end + 2) === "\n\n";
      if (beforeOk && afterOk) { found = { start: at, end }; break; }
      from = at + 1;
    }
    if (found === undefined) continue;
    let start = found.start;
    let end = found.end;
    if (end < left.length) end += 2;
    else if (start > 0) start -= 2;
    left = left.slice(0, start) + left.slice(end);
  }
  return left.trim() === "" ? null : left;
}

/** True when a block is an explicit unavailable marker or tool-marked lead; used by surface lowering for promotion. */
export function isPromotedVisualLead(block: ReportBlock): boolean {
  return isVisualLeadBlock(block) || visualEvidenceUnavailable(block);
}
