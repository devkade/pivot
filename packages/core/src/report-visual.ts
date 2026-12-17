// Visual-first Reports: a Report's first section holds evidence a person can read at a glance, or says plainly that no
// truthful visual exists. The contract is checked before any write, and the Markdown table shape a visual may take is
// read structurally here, never by language.
import type { ReportBlock, ReportPicture, ReportSection } from "@pivot/extension-api";
import { isRecord } from "./type-guards.ts";

/** One line the tool description, prompt and every refusal carry: the lead rule and both ways to meet it. */
export const VISUAL_LEAD_RULE =
  'A ready, failed or dropped Report leads with a section whose first visual is meaningful evidence: body[0].visuals[0] is {kind:"picture", picture} (a screenshot/file, chart, Pele diagram, sequence, diff/tree/code), or focused structured evidence ({kind:"changed", lines, files}, {kind:"commands", items} with observed output, or a Markdown table in {kind:"markdown", text}); when no truthful visual exists, it is {kind:"markdown", text:"why no visual is available", visualEvidence:"unavailable"}. Failed and dropped Reports follow the same rule; never invent a picture.';

/** The optional `visualEvidence` field on a markdown block: explicit honest unavailability, never a visual. */
export function visualEvidenceUnavailable(block: ReportBlock): boolean {
  return isRecord(block) && block.kind === "markdown" && (block as { readonly visualEvidence?: unknown }).visualEvidence === "unavailable";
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

/** Why one visual block is not meaningful evidence, or `undefined` when it stands on its own. Prose is not listed. */
function evidenceProblem(block: ReportBlock, where: string): string | undefined {
  if (block.kind === "picture") {
    const problem = pictureProblem(block.picture);
    return problem === undefined ? undefined : `${where} ${problem}`;
  }
  if (visualEvidenceUnavailable(block)) {
    const reason = block.kind === "markdown" ? block.text.trim() : "";
    if (detailCount(reason) < 8) {
      return `${where} visualEvidence:"unavailable" needs a concrete reason of at least 8 letters or digits in text: say what was unavailable and why (a screenshot the environment could not capture, a code-only change with no visual surface, an error before anything rendered)`;
    }
    return undefined;
  }
  if (block.kind === "changed") {
    const rows = block.lines.some((line) => line.trim() !== "") || block.files.some((file) => file.trim() !== "");
    return rows ? undefined : `${where} changed needs at least one real changed line or file`;
  }
  if (block.kind === "commands") {
    const observed = block.items.some((item) => item.command.trim() !== "" && item.output.some((line) => line.trim() !== ""));
    return observed ? undefined : `${where} commands needs at least one observed output line, not only the command that was run`;
  }
  return `${where} is ${block.kind}, which is display-only or not evidence`;
}

function firstBlockProblem(block: ReportBlock | undefined): string | undefined {
  if (block === undefined) return `body.0.visuals is required and must lead with meaningful visual evidence: ${VISUAL_LEAD_RULE}`;
  if (block.kind === "markdown" && !visualEvidenceUnavailable(block)) {
    return hasMarkdownTable(block.text) ? undefined : `body.0.visuals[0] is markdown without a table, so it carries no visual evidence; ${VISUAL_LEAD_RULE}`;
  }
  if (block.kind === "next") return `body.0.visuals[0] is next, which is display-only or not evidence; ${VISUAL_LEAD_RULE}`;
  return evidenceProblem(block, "body.0.visuals[0]");
}

/** Why one visual or proof block is not valid evidence, or `undefined` when it is. Prose is allowed after the lead. */
export function blockProblem(block: ReportBlock, where: string): string | undefined {
  if (block.kind === "markdown" || block.kind === "next") return visualEvidenceUnavailable(block) ? evidenceProblem(block, where) : undefined;
  return evidenceProblem(block, where);
}

/** Why a Report's sections do not meet the visual-first contract, or `undefined` when they do. */
export function visualLeadProblem(sections: readonly ReportSection[] | undefined): string | undefined {
  return firstBlockProblem(sections?.[0]?.visuals?.[0]);
}
