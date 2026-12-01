import { changedPaths, snapshotTree, writesCover } from "./change.ts";
import { parseGraph } from "@pivot/extension-api";
import type { Criterion } from "./ledger.ts";
import { findingLine, indented } from "./review-text.ts";
import type { Finding } from "./finding.ts";

export interface OpenForReview {
  readonly id: string;
  readonly finding: Finding;
  readonly rebuttal?: string;
  readonly answer?: { readonly command: string; readonly output: string };
}

export interface ReviewerExtras {
  readonly graph?: string;
  readonly frozen?: readonly Criterion[];
  readonly open?: readonly OpenForReview[];
  readonly unmet?: readonly string[];
  readonly scratch?: string;
  readonly change?: string;
  readonly unowned?: readonly string[];
  readonly since?: string;
  readonly bundle1?: boolean;
}

export function unownedLine(paths: readonly string[]): string {
  return `Changed files no node's writes cover: ${paths.join(", ")}.`;
}

export async function unownedChanges(cwd: string, graphText: string | undefined, base: string | undefined): Promise<string[]> {
  const graph = graphText === undefined ? undefined : parseGraph(graphText);
  if (graph === undefined || base === undefined) return [];
  const now = await snapshotTree(cwd);
  const changed = now === undefined ? undefined : await changedPaths(cwd, base, now);
  return (changed ?? []).filter((path) => !graph.nodes.some((node) => writesCover(node.writes ?? [], path)));
}

function openLine(defect: OpenForReview): string {
  const { finding } = defect;
  const where = finding.file === undefined ? "" : ` (${finding.file}${finding.line === undefined ? "" : `:${finding.line}`})`;
  const criterion = finding.criterion === undefined ? "" : ` [${finding.criterion}]`;
  const ran = finding.command === undefined ? "" : `\n   Earlier run: ${indented(finding.command)}`;
  const printed = finding.output === undefined ? "" : `\n   Printed: ${indented(finding.output)}`;
  const answer = defect.answer === undefined ? "" : `\n   The worker ran in answer: ${indented(defect.answer.command)}\n   Printed: ${indented(defect.answer.output)}`;
  return `${defect.id}.${criterion}${where}${ran}${printed}${answer}`;
}

function openBlock(open: readonly OpenForReview[] | undefined): string {
  if (open === undefined || open.length === 0) return "";
  return [
    "",
    "",
    "Earlier reviews left these defects open. Account for each one in `previous` of your verdict, by its id:",
    ...open.flatMap((defect) => ["", `${defect.id}. ${findingLine(defect.finding)}`, ...(defect.rebuttal === undefined ? [] : [`   Rebuttal from the worker: ${indented(defect.rebuttal)}`])]),
  ].join("\n");
}

function openBlockB1(open: readonly OpenForReview[] | undefined): string {
  if (open === undefined || open.length === 0) return "";
  return [
    "",
    "",
    "Earlier reviews left these defects open. Account for each one in `previous` of your verdict, by its id. You get where each was found, what was run and what it printed, and what the worker ran in answer; the earlier reviewer's wording and the worker's argument are left out. Run each again and judge it yourself:",
    ...open.flatMap((defect) => ["", openLine(defect)]),
  ].join("\n");
}

function unmetBlock(unmet: readonly string[] | undefined): string {
  if (unmet === undefined || unmet.length === 0) return "";
  return `\n\nThese criteria were missed or unproven in the last review: ${unmet.join(", ")}. Judge each again from the work as it is.`;
}

export function reviewerInput(requests: readonly string[], workDir: string, extras: ReviewerExtras = {}): string {
  const numbered = requests.map((text, index) => (requests.length === 1 ? text : `[${index + 1}]\n${text}`)).join("\n\n");
  const base = [
    extras.bundle1 === true
      ? "The request, as Pivot delivered it to the session that did the work. The first message is Main's brief; the person's own words, when they differ from it, follow it between <<< and >>>; later messages are follow-ups:"
      : "The request, as Pivot delivered it to the session that did the work (the first is the brief, later ones are follow-ups):",
    "",
    numbered,
    "",
    `The work is in your working directory, ${workDir}. Nothing in this message was written by the worker.`,
  ].join("\n");
  const change = extras.change === undefined ? "" : `\n\n${extras.change}`;
  const unowned =
    extras.unowned === undefined || extras.unowned.length === 0
      ? ""
      : `\n\n${unownedLine(extras.unowned)} Judge whether each belongs to the request; it is not by itself a defect.`;
  const since = extras.since === undefined ? "" : `\n\n${extras.since}`;
  const scratch =
    extras.scratch === undefined
      ? ""
      : `\n\nScratch directory for this review: ${extras.scratch}. Create it before use. A scratch file that need not sit in the work goes there, not elsewhere under /tmp, so another reviewer's files never mix with yours.`;
  const graph =
    extras.graph === undefined
      ? ""
      : [
          "",
          "",
          "The session's criteria: the request split into items and the nodes that serve them. The session that did the work wrote them;",
          "check them against the request, do not trust them.",
          "",
          extras.graph,
        ].join("\n");
  const frozen =
    extras.frozen === undefined || extras.frozen.length === 0
      ? ""
      : [
          "",
          "",
          "The criteria of an earlier review of this work, frozen. Judge the work against these same criteria; your verdict must judge every id.",
          "",
          ...extras.frozen.map((criterion) => `${criterion.id}: ${criterion.statement}${criterion.added === undefined ? "" : ` (added: ${criterion.added})`}`),
        ].join("\n");
  const open = extras.bundle1 === true ? openBlockB1(extras.open) : openBlock(extras.open);
  const unmet = unmetBlock(extras.unmet);
  const scope =
    frozen === "" && open === "" && unmet === ""
      ? ""
      : "\n\nThis review covers the criteria above, the open defects, regressions the fixes introduced, and new defects only when you show them by running something. Number a new defect after the ones already given.";
  return `${base}${change}${unowned}${since}${scratch}${graph}${frozen}${open}${unmet}${scope}`;
}
