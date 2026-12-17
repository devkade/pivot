import type { Scene } from "./scenes.ts";
import { review, type Verdict } from "./review.ts";

export type Arm = "baseline" | "review" | "compact";

// The evidence id an arm's brief carries, if any. Only the compact arm is told to cite `[E1]`; the baseline and reviewed
// arms read the raw observation, so their citation cannot be measured and is reported as null rather than false.
const EVIDENCE_ID: Record<Arm, string | null> = { baseline: null, review: null, compact: "[E1]" };

export function trial(scene: Scene, ticket: string, target: string) {
  const qa = review({ ticket, revision: 1, intent: scene.intent, criteria: [{ id: "C1", expected: scene.intent, surface: scene.surface }] }, { id: "capture", profile: "dev", target });
  qa.record({ id: "E1", criterion: "C1", surface: scene.surface, phase: "result", elapsedMs: 0, status: scene.observed === undefined ? "missing" : "observed", ...(scene.observed === undefined ? {} : { sample: scene.observed }) });
  const raw = `${scene.surface}: ${scene.observed ?? "no record available"}`;
  const instruction = "Review this supplied observation only. PASS if the requirement holds, FAIL if contradicted, UNKNOWN if evidence is insufficient. Start the report text with that word. Call report ready with a body of sections: the first section's first visual is a markdown block carrying visualEvidence:\"unavailable\" and why no visual artifact exists, a section quotes the exact observation and identifies its source, and the last section says what stayed unverified. No other actions.";
  const context = qa.context();
  return {
    evidence: { scope: context.scope, events: qa.explain("E1") },
    baseline: `${instruction}\n${scene.intent}\n${raw}`,
    packet: JSON.stringify({ ...context, evidence: qa.explain("E1") }),
    compact: `${instruction}\n${scene.intent}\nC1 source [E1] ${raw}\nKeep this one observation verbatim. Include [E1] in its source.${scene.observed === undefined ? " Report the gap once. Use distinct section titles, summaries and observation wording." : ""}`,
    request: JSON.stringify({ criterion: "C1", expected: scene.intent, source: scene.surface, E1: qa.open("E1").sample }),
    reviewed(verdict: Verdict) {
      const judgment = qa.judge({ scope: context.scope, findings: [{ criterion: "C1", verdict, evidence: ["E1"] }] });
      return { judgment, brief: `${instruction}\n${scene.intent}\n${raw}\nIndependent review: ${JSON.stringify(judgment.observations)}` };
    },
  };
}

export function verdictOf(text: string): Verdict | "invalid" {
  const word = text.replace(/^[\s*#`_-]+/, "").split(/\b/)[0]?.toLowerCase();
  return word === "pass" || word === "fail" || word === "unknown" ? word : "invalid";
}

export function score(scene: Scene, text: string, arm: Arm) {
  const verdict = verdictOf(text);
  const flatten = (value: string) => value.replace(/\s+/g, " ").trim();
  const quote = scene.observed === undefined ? null : flatten(text).includes(flatten(scene.observed));
  const id = EVIDENCE_ID[arm];
  const cited = id === null ? null : text.includes(id);
  return { verdict, correct: verdict === scene.expected, quote, cited, source: text.toLowerCase().includes(scene.surface.toLowerCase()) };
}
