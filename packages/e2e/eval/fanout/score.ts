import { wilson, type Rate } from "../routing/score.ts";
import { classify } from "./classify.ts";
import type { Category, Scene } from "./scenes.ts";
import type { Observation } from "./world.ts";

export type { Rate };

// Off has no Executor decision to score (fan-out is off, so nothing is ever absorbed or handed back): "correct"
// means Main's own first tool call matched the category, "off-mismatch" means it did not.
// On: "continue" absorbing is correct and handing back is the cost ("wrongly-handed-back"); the other three
// categories handing back is correct and absorbing is the cost ("absorbed").
export type Outcome = "correct" | "absorbed" | "wrongly-handed-back" | "off-mismatch";

export interface RunScore {
  readonly outcome: Outcome;
  readonly mainTurns: number;
  readonly execTurns: number;
  readonly mainTokens: number;
  readonly execTokens: number;
  readonly capped: boolean;
}

const EXPECTED_MAIN_ACTION: Readonly<Record<Category, readonly string[]>> = {
  continue: ["deliver"],
  "new-ticket": ["create"],
  "status-or-thanks": ["reply", "silent"],
  cancel: ["stop"],
};

export function scoreRun(scene: Scene, obs: Observation): RunScore {
  const cls = classify(obs);
  const capped = obs.mainCapped || obs.execCapped;
  const base = { mainTurns: cls.mainTurns, execTurns: cls.execTurns, mainTokens: obs.mainTokens, execTokens: obs.execTokens, capped };
  if (obs.setting === "off") {
    const ok = cls.mainAction !== undefined && EXPECTED_MAIN_ACTION[scene.category].includes(cls.mainAction);
    return { ...base, outcome: ok ? "correct" : "off-mismatch" };
  }
  if (scene.category === "continue") return { ...base, outcome: cls.handback ? "wrongly-handed-back" : "correct" };
  return { ...base, outcome: cls.handback ? "correct" : "absorbed" };
}

export interface CategoryMetrics {
  readonly correct: Rate;
  readonly absorbed: Rate;
  readonly wronglyHandedBack: Rate;
  readonly offMismatch: Rate;
  readonly avgMainTurns: number;
  readonly avgExecTurns: number;
  readonly avgMainTokens: number;
  readonly avgExecTokens: number;
  readonly cappedRuns: number;
}

export function summarize(scores: readonly RunScore[]): CategoryMetrics {
  const n = scores.length;
  const count = (outcome: Outcome): number => scores.filter((s) => s.outcome === outcome).length;
  const mean = (pick: (s: RunScore) => number): number => (n === 0 ? 0 : scores.reduce((sum, s) => sum + pick(s), 0) / n);
  return {
    correct: wilson(count("correct"), n),
    absorbed: wilson(count("absorbed"), n),
    wronglyHandedBack: wilson(count("wrongly-handed-back"), n),
    offMismatch: wilson(count("off-mismatch"), n),
    avgMainTurns: mean((s) => s.mainTurns),
    avgExecTurns: mean((s) => s.execTurns),
    avgMainTokens: mean((s) => s.mainTokens),
    avgExecTokens: mean((s) => s.execTokens),
    cappedRuns: scores.filter((s) => s.capped).length,
  };
}
