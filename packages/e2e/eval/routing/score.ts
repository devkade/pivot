import type { AttachRule, Scene } from "./scenes.ts";
import type { Classification } from "./classify.ts";
import type { Observation } from "./world.ts";

const ENDED = new Set(["completed", "dropped", "stopped"]);

export function matches(token: string, observed: string): boolean {
  return token === observed || (token === "deliver:*" && observed.startsWith("deliver:"));
}

/**
 * How many create_ticket calls the correct answer makes: the scene's own count, else one when `create` is the only action
 * `accept` allows. A scene that accepts `reply` as well is a scene where either answer is right, so its count is not
 * scored: a reply-only answer that the scene accepts must not fail it.
 */
export function expectedCreates(scene: Scene): number | null {
  if (scene.expect.creates !== undefined) return scene.expect.creates;
  return scene.expect.accept.length === 1 && scene.expect.accept[0] === "create" ? 1 : null;
}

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
  readonly createsExpected: number | null;
  readonly createsObserved: number;
  /** True when the scene does not score a count at all (several answers are right). */
  readonly createsCorrect: boolean;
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
    createsExpected: expectedCreates(scene),
    createsObserved: obs.creates,
    createsCorrect: expectedCreates(scene) === null || obs.creates === expectedCreates(scene),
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
    ack: wilson(deliveredRuns.filter((s) => s.acked).length, deliveredRuns.length),
    avgModelCalls: mean((s) => s.modelCalls),
    avgToolCalls: mean((s) => s.toolCalls),
  };
}
