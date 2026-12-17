// The checks a Report's own fields share: the work snapshot, and the inline-detail and verbatim-output rules a
// section's title, summary, commands and proof are admitted by.
import { compile, obj, str } from "@earendil-works/pi-schema";
import type { ReportWork } from "@pivot/extension-api";
import { CoreError } from "./errors.ts";

/** Bounded history attached to the next decision in this period. */
export type ReportHistory = { recent?: string[]; work?: ReportWork };

const field = (maxLength = 600) => str({ minLength: 1, maxLength });
/** A snapshot supplied by the writer, never a live provider query. */
export const workSchema = obj(
  { branch: field(180), pullRequest: field(300), ci: field(300), merge: field(160) },
  { description: "The work as it stands: {branch, pullRequest, ci, merge}, each a single nonblank line. Omit a field you do not know yet rather than leaving it blank." },
);
const work = compile(workSchema);

const invalid = (why: string): CoreError => new CoreError("invalid_input", `report: ${why}`);
/** The comparison form of a field's text: NFKC, lower case, letters and digits only. */
export const normalized = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
// A pi-schema error path is a JSON Pointer; the model reads it as a dotted field path.
const dotted = (pointer: string): string => pointer.slice(1).split("/").map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~")).join(".");
const atPath = (prefix: string, pointer: string): string => (pointer === "" ? prefix : `${prefix}.${dotted(pointer)}`);

// A sentence that only asserts a result without saying what was seen: a status word, not a detail.
const assertion = /^(?:ok|done|success|passed?|checked|verified|confirmed|(?:i|we)?(?:verified|checked|tested)(?:it|this|everything|successfully)?|(?:it|everything)works|allcheckspassed|tests?passed|n[oa]|none|unknown|tbd|todo|미확인|미검증|없음|(?:확인|검증|완료|성공|통과|테스트|정상|작동|했습니다|되었습니다|완료했습니다|함|됨|입니다|모두|실행|정상적으로)+)$/u;
// A reference to another file instead of the detail itself.
const pointer = /https?:\/\/\S+|(?:\S+\.(?:md|html?|txt|pdf|png|json|log)\b)|(?:see|refer to|details in|the file|attached|설계서는|보고서는|첨부|문서를|파일을|참조|참고|하세요|에 있습니다)/giu;

/** Reject a field that is blank, a bare assertion, a copy of another field or only a file reference. */
export function detail(path: string, text: string, seen: Set<string>, min = 6): void {
  const value = normalized(text);
  const substance = normalized(text.replace(pointer, ""));
  if (substance.length < min || !/\p{L}/u.test(substance) || assertion.test(substance) || seen.has(value)) {
    throw invalid(`${path} needs its own inline detail of at least ${min} letters or digits: not a status, a copy of another field or a file reference`);
  }
  seen.add(value);
}

/** Reject bare assertions and links where the writer must show verbatim observed output or a quoted record. */
export function checkObservation(path: string, output: string): void {
  const value = normalized(output.replace(pointer, ""));
  if (!value || assertion.test(value) || /^(?:npm|pnpm|node)(?:run)?(?:test|lint|check|typecheck)(?:passed|ok)?$/.test(value)) {
    throw invalid(`${path} needs verbatim observed output or a quoted record, not an assertion or link`);
  }
}

/** The work snapshot: four single nonblank lines, or a refusal naming the field. */
export function checkWork(input: ReportWork | undefined): void {
  if (input === undefined) return;
  const result = work.validate(input);
  if (!result.ok) throw invalid(`${result.errors.map((e) => `${atPath("work", e.path)} ${e.message}`).join("; ")}; work is {branch, pullRequest, ci, merge}, each a single nonblank line`);
  if (Object.values(result.value).some(v => !v.trim() || /[\r\n]/.test(v))) throw invalid("work needs branch, pullRequest, ci and merge on single nonblank lines");
}
