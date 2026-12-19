// Validate a decision once at the Report boundary and read its versioned context from stored questions and history.
import { compile, lit, obj, str } from "@earendil-works/pi-schema";
import type { QuestionContext, Report } from "@pivot/extension-api";
import { CoreError } from "./errors.ts";

const field = (description: string) => str({ minLength: 1, maxLength: 800, description });
/** The shared wire format for the report tool and custom Executors. */
export const questionContextSchema = obj({
  version: lit("question/1"),
  goal: field("What the person asked for and why"),
  progress: field("What you did and the current state, including branch, PR, CI and merge status when relevant"),
  issue: field("Where the decision arose and what cannot proceed without it"),
  evidence: field("What you observed that led to this question"),
  recommendation: field("What you recommend and why"),
});
const validator = compile(questionContextSchema);

/** Keep historical entries readable when the reader cannot interpret their context. */
export function questionContextFields(value: unknown): { context?: QuestionContext } {
  if (value === undefined) return {};
  const parsed = validator.validate(value);
  return parsed.ok ? { context: parsed.value } : {};
}

const statusOnly = /^(?:q\d+|t\d+|blocking|blocked|question|progress|approval|pending|승인대기|질문)+$/;
const normalized = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Refuse incomplete context and trade-offs before the Report can change Ticket state. */
export function checkQuestionContext(report: Pick<Report, "interview" | "question" | "context">, tool = "report"): void {
  const invalid = (detail: string) => new CoreError("invalid_input", `${tool}: ${detail}`);
  if (report.context === undefined) return;
  const parsed = validator.validate(report.context);
  if (!parsed.ok) throw invalid(parsed.errors.map(({ path, message }) => `context${path} ${message}`).join(", "));
  const questions = report.interview?.questions ?? (report.question === undefined ? [] : [{ text: report.question }]);
  if (!questions.length) throw invalid("context needs a question or interview naming the decision");
  const seen = new Set(questions.map(({ text }) => normalized(text)));
  for (const name of ["goal", "progress", "issue", "evidence", "recommendation"] as const) {
    const value = normalized(parsed.value[name]);
    if (value.length < 8 || statusOnly.test(value) || seen.has(value)) {
      throw invalid(`context.${name} needs distinct detail (at least 8 letters or digits), beyond ids, status or the question itself`);
    }
    seen.add(value);
  }
  for (const [index, question] of (report.interview?.questions ?? []).entries()) {
    if (!question.options) continue;
    const path = `${tool === "ask" ? "" : "interview."}questions[${index}]`;
    if (!question.options.some((option) => option.recommended)) throw invalid(`${path} needs a recommended choice`);
    for (const [i, option] of question.options.entries()) {
      const used = new Set([option.label, option.result, question.text].map(normalized));
      for (const name of ["pros", "cons"] as const) {
        const value = normalized(option[name] ?? "");
        if (value.length < 4 || statusOnly.test(value) || used.has(value)) throw invalid(`${path}.options[${i}].${name} needs a distinct trade-off`);
        used.add(value);
      }
    }
  }
}
