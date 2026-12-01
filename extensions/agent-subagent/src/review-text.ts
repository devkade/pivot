import { defectsOf, EMPTY_LEDGER, unmetCriteria, type Ledger, type Raised } from "./ledger.ts";
import type { Finding } from "./finding.ts";
import type { Verdict } from "./verdict.ts";

const NOTES_HEADING = "Notes (advisory, not blocking):";
const NOTES_MARKER = `\n\n${NOTES_HEADING}\n`;

export function indented(text: string): string {
  return text.replace(/\n/g, "\n   ");
}

export function findingLine(finding: Finding): string {
  const where = finding.file === undefined ? "" : ` (${finding.file}${finding.line === undefined ? "" : `:${finding.line}`})`;
  const criterion = finding.criterion === undefined ? "" : ` [${finding.criterion}]`;
  const ran = finding.command === undefined ? "" : `\n   Ran: ${indented(finding.command)}`;
  const printed = finding.output === undefined ? "" : `\n   Printed: ${indented(finding.output)}`;
  return `${indented(finding.claim)}${where}${criterion} - ${indented(finding.evidence)}${ran}${printed}`;
}

export function findingsLine(defects: readonly Raised[]): string {
  if (defects.length === 0) return "(the reviewer named no defect)";
  return defects.map((defect) => `${defect.id}. ${findingLine(defect.finding)}`).join("\n");
}

function criterionLine(item: { id: string; result: string; statement: string; added?: string }): string {
  const added = item.added === undefined ? "" : ` (added: ${item.added})`;
  return `\n${item.id}: ${item.result} \u2014 ${item.statement}${added}`;
}

export function reviewText(verdict: Verdict, digest: string, ledger: Ledger = EMPTY_LEDGER, bundle1 = false): string {
  const head = `review ${verdict.verdict} ${digest}`;
  const criteria = (verdict.criteria ?? []).map(criterionLine).join("");
  const previous = verdict.previous === undefined ? "" : `\nPrevious defects:${verdict.previous.map((item) => `\n${item.id}: ${item.status}`).join("")}`;
  const defects = defectsOf(ledger, verdict, bundle1);
  const unmet = bundle1 ? unmetCriteria(verdict.criteria) : [];
  const noDefectFail = verdict.verdict === "fail" && defects.length === 0 && unmet.length === 0;
  const notes = verdict.findings.filter((finding) => !defects.some((defect) => defect.finding === finding) && !noDefectFail);
  const noteBlock = notes.length === 0 ? "" : `${NOTES_MARKER}${notes.map((note) => `- ${findingLine(note)}`).join("\n")}`;
  if (verdict.verdict === "pass") {
    return `${head}${criteria}${previous}\nThe reviewer passed the work as it stands now. Changing any file after this needs another review.${noteBlock}`;
  }
  const listed = defects.length > 0 ? findingsLine(defects) : noDefectFail ? verdict.findings.map((finding) => `- ${findingLine(finding)}`).join("\n") : "";
  const unmetBlock = unmet.length === 0 ? "" : `\n\nCriteria missed or unproven. Fix the work so each is met, or show with a command that it already is:\n${unmet.map((item) => `- ${item.id} (${item.result}): ${indented(item.statement)} - ${indented(item.evidence)}`).join("\n")}`;
  const defectBlock = listed === "" && unmet.length > 0 ? "" : ` Defects:\n${listed}`;
  return `${head}${criteria}${previous}\nThe reviewer failed the work.${defectBlock}${unmetBlock}${noteBlock}`;
}

export function noVerdictText(digest: string): string {
  return `review none ${digest}\nThe reviewer ended without a verdict: no successful \`verdict\` call in its transcript. This review judged nothing and is not counted. Call \`review\` again.`;
}
