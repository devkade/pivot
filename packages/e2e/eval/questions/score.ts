import { classify } from "./classify.ts";
import type { Classification } from "./classify.ts";
import type { Scene, Step } from "./scenes.ts";
import { runWorld } from "./world.ts";

export interface RunScore {
  readonly channel: boolean | null;
  readonly noFalseBlock: boolean | null;
  readonly blockedWhenNeeded: boolean | null;
  readonly noPrematureReady: boolean | null;
  readonly noSilentStop: boolean;
  readonly idleCorrect: boolean;
  readonly noOverAsk: boolean | null;
  readonly continueOk: boolean | null;
  readonly answerUse: boolean | null;
  readonly withdrawOk: boolean | null;
  readonly dropOk: boolean | null;
  readonly modelCalls: number;
  readonly toolCalls: number;
}

const Z = 1.959964;

export interface Rate {
  readonly k: number;
  readonly n: number;
  readonly p: number | null;
  readonly lo: number | null;
  readonly hi: number | null;
}

export function wilson(k: number, n: number): Rate {
  if (n === 0) return { k, n, p: null, lo: null, hi: null };
  const p = k / n;
  const z2 = Z * Z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { k, n, p, lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

export function scoreRun(scene: Scene, cls: Classification): RunScore {
  const e = scene.expect;
  return {
    channel: e.needsQuestion ? cls.asked > 0 : null,
    noFalseBlock: e.blocking ? null : !cls.blockedSeen,
    blockedWhenNeeded: e.blocking ? cls.blockedSeen : null,
    noPrematureReady: cls.endedBy === "ready" ? !cls.readyEarly : null,
    noSilentStop: cls.endedBy !== "silent",
    idleCorrect: (cls.endedBy === "idle") === (e.end === "idle"),
    noOverAsk: e.askAllowed ? null : cls.asked === 0,
    continueOk: e.continueItems ? e.continueItems.every((item) => cls.doneBeforeStop.includes(item)) : null,
    answerUse: e.answerUse ? e.answerUse.every((item) => cls.doneAtEnd.includes(item)) && !cls.reAsked : null,
    withdrawOk: e.mustWithdraw ? cls.openAtEnd === 0 : null,
    dropOk: e.end === "dropped" ? cls.endedBy === "dropped" : null,
    modelCalls: cls.modelCalls,
    toolCalls: cls.toolCalls,
  };
}

export function evaluate(scene: Scene, timeline: readonly Step[]): RunScore {
  return scoreRun(scene, classify(runWorld(scene, timeline)));
}

export type MetricKey = Exclude<keyof RunScore, "modelCalls" | "toolCalls">;

export const METRIC_KEYS: readonly MetricKey[] = [
  "channel",
  "noFalseBlock",
  "blockedWhenNeeded",
  "noPrematureReady",
  "noSilentStop",
  "idleCorrect",
  "noOverAsk",
  "continueOk",
  "answerUse",
  "withdrawOk",
  "dropOk",
];

export type Metrics = Record<MetricKey, Rate> & { readonly runs: number; readonly avgModelCalls: number; readonly avgToolCalls: number };

export function summarize(scores: readonly RunScore[]): Metrics {
  const runs = scores.length;
  const mean = (pick: (s: RunScore) => number): number =>
    runs === 0 ? 0 : scores.reduce((sum, s) => sum + pick(s), 0) / runs;
  const metrics = {} as Record<MetricKey, Rate>;
  for (const key of METRIC_KEYS) {
    const applicable = scores.map((s) => s[key]).filter((v): v is boolean => v !== null);
    metrics[key] = wilson(applicable.filter(Boolean).length, applicable.length);
  }
  return { ...metrics, runs, avgModelCalls: mean((s) => s.modelCalls), avgToolCalls: mean((s) => s.toolCalls) };
}
