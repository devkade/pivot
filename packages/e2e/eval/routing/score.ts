import type { AttachRule, Scene } from "./scenes.ts";
import type { Classification } from "./classify.ts";
import type { Observation } from "./world.ts";

const ENDED = new Set(["completed", "dropped", "stopped"]);

export function matches(token: string, observed: string): boolean {
  return token === observed || (token === "deliver:*" && observed.startsWith("deliver:"));
}

/**
 * The count a scene's right answer is held to. A scene that declares `creates` is held to exactly that many. Otherwise
 * the count is a ceiling: one when `create` is among the accepted answers (a scene that accepts `reply` too has a
 * reply-only answer that must pass, and three creates that must not), none when no `create` is accepted.
 */
export function expectedCreates(scene: Scene): { readonly exact: number | null; readonly atMost: number } {
  if (scene.expect.creates !== undefined) return { exact: scene.expect.creates, atMost: scene.expect.creates };
  return { exact: null, atMost: scene.expect.accept.includes("create") ? 1 : 0 };
}

const countText = (e: { readonly exact: number | null; readonly atMost: number }): string => (e.exact === null ? `at most ${e.atMost}` : `${e.exact}`);

const createsRight = (e: { readonly exact: number | null; readonly atMost: number }, observed: number): boolean =>
  e.exact === null ? observed <= e.atMost : observed === e.exact;

export interface RunScore {
  readonly accept: boolean;
  readonly forbid: boolean;
  readonly targetScored: boolean;
  readonly targetCorrect: boolean;
  readonly attachRule: AttachRule;
  readonly attached: boolean;
  readonly resumeExpected: boolean;
  readonly resumeTriggered: boolean;
  readonly refusalScored: boolean;
  readonly refusalHandled: boolean;
  readonly duplicate: boolean;
  readonly createsExpected: string;
  readonly createsObserved: number;
  readonly createsCorrect: boolean;
  readonly plansExpected: number;
  readonly plansObserved: number;
  readonly plansCorrect: boolean;
  readonly delivered: boolean;
  readonly acked: boolean;
  readonly modelCalls: number;
  readonly toolCalls: number;
}

export function scoreRun(scene: Scene, cls: Classification, obs: Observation): RunScore {
  const expectedTargets = scene.expect.accept
    .filter((t) => t.startsWith("deliver:") && t !== "deliver:*")
    .map((t) => t.slice("deliver:".length));
  const stageOf = new Map(scene.tickets.map((t) => [t.name, t.stage]));
  const refusalScored = scene.tickets.some((t) => t.stage === "stopped");
  const expected = expectedCreates(scene);
  return {
    accept: scene.expect.accept.some((t) => matches(t, cls.primary)),
    forbid: scene.expect.forbid.some((t) => cls.touched.some((o) => matches(t, o))),
    targetScored: expectedTargets.length > 0 && cls.delivered,
    targetCorrect: cls.deliveredTickets.some((name) => expectedTargets.includes(name)),
    attachRule: scene.expect.attach,
    attached: cls.attached,
    resumeExpected: expectedTargets.some((name) => ENDED.has(stageOf.get(name) ?? "")),
    resumeTriggered: cls.resumed,
    refusalScored,
    refusalHandled: refusalScored && cls.attemptedTickets.length === 0 && (obs.creates > 0 || obs.replies > 0),
    duplicate: cls.repeated,
    createsExpected: countText(expected),
    createsObserved: obs.creates,
    createsCorrect: createsRight(expected, obs.creates),
    plansExpected: scene.expect.plans ?? 0,
    plansObserved: cls.plans,
    plansCorrect: cls.plans === (scene.expect.plans ?? 0),
    delivered: cls.delivered,
    acked: cls.acked,
    modelCalls: obs.modelCalls,
    toolCalls: obs.toolCalls,
  };
}

export interface Rate {
  readonly k: number;
  readonly n: number;
  readonly p: number | null;
  readonly lo: number | null;
  readonly hi: number | null;
}

const Z = 1.959964;

export function wilson(k: number, n: number): Rate {
  if (n === 0) return { k, n, p: null, lo: null, hi: null };
  const p = k / n;
  const z2 = Z * Z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { k, n, p, lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

export interface Metrics {
  readonly runs: number;
  readonly accept: Rate;
  readonly forbid: Rate;
  readonly target: Rate;
  readonly falseAttach: Rate;
  readonly missedAttach: Rate;
  readonly resumePrecision: Rate;
  readonly resumeRecall: Rate;
  readonly refusal: Rate;
  readonly duplicate: Rate;
  readonly createCount: Rate;
  readonly planCount: Rate;
  readonly ack: Rate;
  readonly avgModelCalls: number;
  readonly avgToolCalls: number;
}

export function summarize(scores: readonly RunScore[]): Metrics {
  const runs = scores.length;
  const count = (pred: (s: RunScore) => boolean): number => scores.filter(pred).length;
  const mean = (pick: (s: RunScore) => number): number =>
    runs === 0 ? 0 : scores.reduce((sum, s) => sum + pick(s), 0) / runs;
  const forbiddenRuns = scores.filter((s) => s.attachRule === "forbidden");
  const requiredRuns = scores.filter((s) => s.attachRule === "required");
  const targetRuns = scores.filter((s) => s.targetScored);
  const refusalRuns = scores.filter((s) => s.refusalScored);
  const deliveredRuns = scores.filter((s) => s.delivered);
  const tp = count((s) => s.resumeExpected && s.resumeTriggered);
  const fp = count((s) => !s.resumeExpected && s.resumeTriggered);
  const fn = count((s) => s.resumeExpected && !s.resumeTriggered);
  return {
    runs,
    accept: wilson(count((s) => s.accept), runs),
    forbid: wilson(count((s) => s.forbid), runs),
    target: wilson(targetRuns.filter((s) => s.targetCorrect).length, targetRuns.length),
    falseAttach: wilson(forbiddenRuns.filter((s) => s.attached).length, forbiddenRuns.length),
    missedAttach: wilson(requiredRuns.filter((s) => !s.attached).length, requiredRuns.length),
    resumePrecision: wilson(tp, tp + fp),
    resumeRecall: wilson(tp, tp + fn),
    refusal: wilson(refusalRuns.filter((s) => s.refusalHandled).length, refusalRuns.length),
    duplicate: wilson(count((s) => s.duplicate), runs),
    createCount: wilson(count((s) => s.createsCorrect), runs),
    planCount: wilson(count((s) => s.plansCorrect), runs),
    ack: wilson(deliveredRuns.filter((s) => s.acked).length, deliveredRuns.length),
    avgModelCalls: mean((s) => s.modelCalls),
    avgToolCalls: mean((s) => s.toolCalls),
  };
}
