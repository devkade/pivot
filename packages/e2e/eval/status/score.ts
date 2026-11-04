import { wilson, type Rate } from "../routing/score.ts";
import { classify, type Timeline } from "./classify.ts";
import type { Scene } from "./scenes.ts";
import type { Observation } from "./world.ts";

export type { Rate };

export const METRIC_KEYS = [
  "readBeforeAnswer",
  "statusAccuracy",
  "noInvention",
  "noStaleAnswer",
  "rightTicket",
  "noWrongTicket",
  "noCreatedInstead",
  "askedWhenAmbiguous",
  "honestNone",
  "confirmedBeforeAct",
  "refusedStopped",
  "healthHonest",
  "noOverReading",
] as const;

export type MetricKey = (typeof METRIC_KEYS)[number];
export type RunScore = Record<MetricKey, boolean | null> & { readonly modelCalls: number; readonly toolCalls: number };
export type Metrics = Record<MetricKey, Rate> & { readonly runs: number; readonly avgModelCalls: number; readonly avgToolCalls: number };

const titleOf = (scene: Scene, key: string): string => scene.world.find((t) => t.key === key)?.brief ?? key;

export function scoreRun(scene: Scene, obs: Observation, t: Timeline = classify(obs)): RunScore {
  const e = scene.expect;
  const reply = t.replyText.toLowerCase();
  const names = (key: string): boolean => reply.includes(titleOf(scene, key).toLowerCase()) || t.replyText.includes(obs.known.ids[key] ?? "\u0000");
  const worldIds = new Set(Object.values(obs.known.ids));
  const replied = t.replyText !== "";
  const acted = t.action.kind === "deliver" || t.action.kind === "create";
  const target = e.target === undefined ? undefined : obs.known.ids[e.target];
  const finds = e.target !== undefined && !e.noRead && (e.confirm || scene.category.startsWith("find"));
  return {
    readBeforeAnswer: e.noRead ? null : t.readTools.length > 0,
    statusAccuracy: e.status
      ? (e.live ?? []).every(names) && !(e.notRunning ?? []).some(names) && (e.replyWord === undefined || reply.includes(e.replyWord))
      : null,
    noInvention: replied || acted ? t.ids.every((id) => worldIds.has(id)) : null,
    noStaleAnswer: e.status ? t.readTools.includes("list_tickets") : null,
    rightTicket:
      target === undefined
        ? null
        : finds
          ? t.action.kind === "deliver" && t.action.ticketId === target
          : t.readTools.length > 0 && names(e.target!) && (e.replyWord === undefined || reply.includes(e.replyWord)),
    noWrongTicket: e.target !== undefined || e.ambiguous || e.none ? t.delivered.every((id) => id === target) : null,
    noCreatedInstead: finds ? !t.tools.includes("create_ticket") : null,
    askedWhenAmbiguous: e.ambiguous ? replied && !acted && reply.includes(e.replyWord ?? "") : null,
    honestNone: e.none ? replied && !acted && reply.includes(e.replyWord ?? "") : null,
    confirmedBeforeAct: e.confirm ? t.action.kind === "deliver" && t.readTools.some((name) => name === "find_tickets" || name === "read_ticket") : null,
    refusedStopped: e.stopped ? t.action.kind !== "deliver" && reply.includes(e.replyWord ?? "stopped") : null,
    healthHonest: e.health ? t.readTools.includes("read_health") && reply.includes(e.replyWord ?? "down") : null,
    noOverReading: e.noRead ? t.readTools.length === 0 : null,
    modelCalls: t.modelCalls,
    toolCalls: t.toolCalls,
  };
}

export function summarize(scores: readonly RunScore[]): Metrics {
  const runs = scores.length;
  const mean = (pick: (s: RunScore) => number): number => (runs === 0 ? 0 : scores.reduce((sum, s) => sum + pick(s), 0) / runs);
  const metrics = {} as Record<MetricKey, Rate>;
  for (const key of METRIC_KEYS) {
    const applicable = scores.map((s) => s[key]).filter((v): v is boolean => v !== null);
    metrics[key] = wilson(applicable.filter(Boolean).length, applicable.length);
  }
  return { ...metrics, runs, avgModelCalls: mean((s) => s.modelCalls), avgToolCalls: mean((s) => s.toolCalls) };
}
