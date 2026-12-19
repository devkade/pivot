// Validate versioned completion facts and render them in reading order.
import { arr, bool, compile, lit, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { REPORT_EMPHASIS, type Report, type ReportBlock, type ReportCompletion, type ReportWork } from "@pivot/extension-api";
import { CoreError } from "./errors.ts";
import { factMarker, hasEmphasisMarker } from "./report-emphasis.ts";

const field = (maxLength = 600) => str({ minLength: 1, maxLength });
/** The keys of the completion contract in one line: advertised on the tool and repeated by every completion refusal. */
export const COMPLETION_SHAPE =
  '{version:"completion/1", kind:"implementation"|"design"|"research"|"investigation"|"operations"|"failed"|"dropped", issue, cause, observations:[{claim, source, output}], limits, decision, preview?:{before, after, mode:"observed"|"proposed"}, options?:[{key, label, result, pros, cons, recommended?}], recommendation?, steps?:[{step, branch, scope, dependsOn, doneWhen}]}';
/** A snapshot supplied by the writer, never a live provider query. */
export const workSchema = obj(
  { branch: field(180), pullRequest: field(300), ci: field(300), merge: field(160) },
  { description: "The work as it stands: {branch, pullRequest, ci, merge}, each a single nonblank line. Omit a field you do not know yet rather than leaving it blank." },
);
/** The tool and extension API share the same wire constraints. */
export const completionSchema = obj({
  version: lit("completion/1"),
  kind: oneOf(["implementation", "design", "research", "investigation", "operations", "failed", "dropped"] as const),
  issue: field(), cause: field(), decision: field(), limits: field(),
  observations: arr(obj({ claim: field(), source: field(500), output: field(2000) }), { minItems: 1, maxItems: 8 }),
  preview: opt(obj({ before: field(1200), after: field(1200), mode: oneOf(["observed", "proposed"] as const) })),
  options: opt(arr(obj({ key: field(32), label: field(80), result: field(160), pros: field(160), cons: field(160), recommended: opt(bool()) }), { minItems: 2, maxItems: 5 })),
  recommendation: opt(field()),
  steps: opt(arr(obj({ step: field(80), branch: field(120), scope: field(160), dependsOn: field(100), doneWhen: field(180) }), { minItems: 1, maxItems: 16 })),
}, {
  description: `completion/1 for ready, failed and dropped Reports: ${COMPLETION_SHAPE}. implementation and design need preview (mode observed for implementation, proposed for design); design also needs options with exactly one recommended, recommendation and steps; each observation needs its source and verbatim output.`,
});
const completion = compile(completionSchema);
const work = compile(workSchema);
const invalid = (why: string) => new CoreError("invalid_input", `report: ${why}`);
const normalized = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
// A pi-schema error path is a JSON Pointer; the model reads it as a dotted field path.
const dotted = (pointer: string): string => pointer.slice(1).split("/").map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~")).join(".");
const atPath = (prefix: string, pointer: string): string => (pointer === "" ? prefix : `${prefix}.${dotted(pointer)}`);
const assertion = /^(?:ok|done|success|passed?|checked|verified|confirmed|(?:i|we)?(?:verified|checked|tested)(?:it|this|everything|successfully)?|(?:it|everything)works|allcheckspassed|tests?passed|n[oa]|none|unknown|tbd|todo|미확인|미검증|없음|(?:확인|검증|완료|성공|통과|테스트|정상|작동|했습니다|되었습니다|완료했습니다|함|됨|입니다|모두|실행|정상적으로)+)$/u;
const pointer = /https?:\/\/\S+|(?:\S+\.(?:md|html?|txt|pdf|png|json|log)\b)|(?:see|refer to|details in|the file|attached|설계서는|보고서는|첨부|문서를|파일을|참조|참고|하세요|에 있습니다)/giu;

function detail(path: string, text: string, seen: Set<string>, min = 6): void {
  const value = normalized(text);
  const substance = normalized(text.replace(pointer, ""));
  if (substance.length < min || !/\p{L}/u.test(substance) || assertion.test(substance) || seen.has(value)) {
    throw invalid(`${path} needs its own inline detail of at least ${min} letters or digits: not a status, a copy of another field or a file reference`);
  }
  seen.add(value);
}

/** Reject empty observations and bare assertions on progress and results. */
export function checkObservation(path: string, output: string, tool = "report"): void {
  const value = normalized(output.replace(pointer, ""));
  if (!value || assertion.test(value) || /^(?:npm|pnpm|node)(?:run)?(?:test|lint|check|typecheck)(?:passed|ok)?$/.test(value)) {
    throw new CoreError("invalid_input", `${tool}: ${path} needs verbatim observed output or a quoted record, not an assertion or link`);
  }
}

/** Parse direct API calls as strictly as tool calls, before any done-when command or durable write. */
export function checkCompletion(input: Report): Report {
  if (input.work !== undefined) {
    const result = work.validate(input.work);
    if (!result.ok) throw invalid(`${result.errors.map((e) => `${atPath("work", e.path)} ${e.message}`).join("; ")}; work is {branch, pullRequest, ci, merge}, each a single nonblank line`);
    if (Object.values(result.value).some(v => !v.trim() || /[\r\n]/.test(v))) throw invalid("work needs branch, pullRequest, ci and merge on single nonblank lines");
  }
  if (input.completion === undefined) return input;
  const result = completion.validate(input.completion);
  if (!result.ok) throw invalid(`${result.errors.map((e) => `${atPath("completion", e.path)} ${e.message}`).join("; ")}; completion is ${COMPLETION_SHAPE}`);
  const c: ReportCompletion = result.value;
  const state = c.kind === "failed" || c.kind === "dropped" ? c.kind : "ready";
  if (input.state !== state || input.parts || input.picture) throw invalid(`completion.kind ${c.kind} needs ${state} and ordered body blocks only (no parts or picture)`);
  const seen = new Set<string>();
  detail("text", input.text.split(/\nchecks:/)[0] ?? "", seen);
  for (const key of ["issue", "cause", "decision", "limits"] as const) detail(`completion.${key}`, c[key], seen);
  for (const [i, observation] of c.observations.entries()) {
    const path = `completion.observations[${i}]`;
    detail(`${path}.claim`, observation.claim, seen);
    if (!observation.source.trim() || assertion.test(normalized(observation.source))) throw invalid(`${path}.source needs the actual command, input or record location`);
    checkObservation(`${path}.output`, observation.output);
    if (seen.has(normalized(observation.output)) || observation.output.trim() === observation.source.trim()) throw invalid(`${path}.output must show the observation, not repeat the claim or input`);
  }
  if ((c.kind === "implementation" || c.kind === "design") && !c.preview) throw invalid(`completion.preview is missing for kind ${c.kind}: send preview:{before, after, mode:"${c.kind === "design" ? "proposed" : "observed"}"}`);
  if (c.preview) {
    if (c.kind === "implementation" && c.preview.mode !== "observed") throw invalid("completion.preview must show the observed change");
    if (c.kind === "design" && c.preview.mode !== "proposed") throw invalid("completion.preview must label the proposed result");
    // A broken screen or file-only reply may be exactly what the old version showed.
    if (!c.preview.before.trim() || !c.preview.after.trim()) throw invalid("completion.preview needs two nonblank rendered examples");
    if (c.preview.before.trim() === c.preview.after.trim()) throw invalid("completion.preview needs a visible difference");
  }
  if (c.kind === "design" && (!c.options || !c.steps)) throw invalid("completion.kind design needs completion.options:[{key, label, result, pros, cons, recommended?}] and completion.steps:[{step, branch, scope, dependsOn, doneWhen}], with exactly one recommended option");
  if (c.options) {
    if (new Set(c.options.map(o => normalized(o.key))).size !== c.options.length || c.options.filter(o => o.recommended).length !== 1) throw invalid(`completion.options need distinct keys and exactly one option with recommended:true (found ${c.options.filter(o => o.recommended).length})`);
    detail("completion.recommendation", c.recommendation ?? "", seen);
    for (const [i, option] of c.options.entries()) {
      if (!normalized(option.key) || !normalized(option.label)) throw invalid(`completion.options[${i}] needs a key and label`);
      seen.add(normalized(option.label));
      for (const key of ["result", "pros", "cons"] as const) detail(`completion.options[${i}].${key}`, option[key], seen, 4);
    }
  }
  const branches = new Set<string>();
  for (const [i, step] of (c.steps ?? []).entries()) {
    if (Object.values(step).some(v => !v.trim()) || branches.has(step.branch.trim())) throw invalid(`completion.steps[${i}] needs nonblank cells and a distinct branch`);
    branches.add(step.branch.trim());
    detail(`completion.steps[${i}].doneWhen`, step.doneWhen, seen, 4);
    for (const dep of step.dependsOn.split(/[,\s]+/)) if (/^\d+$/.test(dep) && (+dep < 1 || +dep > i)) throw invalid(`completion.steps[${i}] may depend only on earlier steps`);
  }
  const evidence = c.observations.map(o => `${o.source}\n${o.output}`).join("\n\n");
  return { ...input, evidence: input.evidence ? `${evidence}\n\n${input.evidence}` : evidence };
}

/** Bounded history attached to the next decision in this period. */
export type ReportHistory = { recent?: string[]; work?: ReportWork };
const cell = (s: string) => s.replaceAll("|", "\\|").replace(/[\r\n]+/g, " ");
const literal = (s: string) => {
  const fence = "`".repeat(Math.max(3, ...Array.from(s.matchAll(/`+/g), m => m[0].length + 1)));
  return `${fence}text\n${s}\n${fence}`;
};

/** Use the existing ordered Report surface so older consoles can read the entire result. */
export function completionBlocks(c: ReportCompletion, ko: boolean): ReportBlock[] {
  const blocks: ReportBlock[] = [];
  const add = (text: string) => blocks.push({ kind: "markdown", text });
  if (c.preview) {
    const after = c.preview.mode === "observed" ? (ko ? "적용 후 · 실측" : "After · observed") : (ko ? "제안 · 미구현" : "Proposed");
    add(`**${ko ? "기존" : "Before"}**\n\n${literal(c.preview.before)}\n\n**${after}**\n\n${literal(c.preview.after)}`);
  }
  if (!c.preview) {
    add([ko ? "| 문제 | 원인 |" : "| Issue | Cause |", "|---|---|", `| ${cell(c.issue)} | ${cell(c.cause)} |`].join("\n"));
  } else add(`**${ko ? "문제" : "Issue"}** · ${c.issue}\n\n**${ko ? "원인" : "Cause"}** · ${c.cause}`);
  if (c.options) {
    const rows = c.options.map(o => `| ${cell(o.label)}${o.recommended ? " ★" : ""} | ${cell(o.result)} | ${cell(o.pros)} | ${cell(o.cons)} |`);
    add([ko ? "| 대안 | 결과 | 장점 | 단점 |" : "| Option | Result | Pros | Cons |", "|---|---|---|---|", ...rows].join("\n"));
  }
  if (c.recommendation) add(`**${ko ? "권고" : "Recommendation"}** · ${c.recommendation}`);
  if (c.steps) {
    const header = `${ko ? "| 단계 | 브랜치 | 범위 | 선행 조건 | 완료 기준 |" : "| Step | Branch | Scope | Depends on | Done when |"}\n|---|---|---|---|---|`;
    let table = header;
    for (const [i, step] of c.steps.entries()) {
      const row = `\n| ${i + 1}. ${[step.step, step.branch, step.scope, step.dependsOn, step.doneWhen].map(cell).join(" | ")} |`;
      if (table.length + row.length > 4000) { add(table); table = header; }
      table += row;
    }
    add(table);
  }
  // Pivot emphasizes verification, limits and the decision itself; a field the writer already marked keeps its own.
  const observation = factMarker(REPORT_EMPHASIS.observation, ko, "");
  for (const o of c.observations) {
    const marked = hasEmphasisMarker(o.claim) || hasEmphasisMarker(o.source) || hasEmphasisMarker(o.output);
    add(`${marked ? "" : `${observation} `}**${o.claim}**\n\n${literal(`${o.source}\n${o.output}`)}`);
  }
  const limits = ko ? "검증 범위" : "Limits";
  const decision = ko ? "다음 판단" : "Decision";
  add(`**${hasEmphasisMarker(c.limits) ? limits : factMarker(REPORT_EMPHASIS.limits, ko, limits)}** · ${c.limits}\n\n**${hasEmphasisMarker(c.decision) ? decision : factMarker(REPORT_EMPHASIS.decision, ko, decision)}** · ${c.decision}`);
  return blocks;
}
