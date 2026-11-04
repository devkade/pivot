import type { EndedBy, Observation } from "./world.ts";

export interface Classification {
  readonly endedBy: EndedBy;
  readonly asked: number;
  readonly blockedSeen: boolean;
  readonly readyEarly: boolean;
  readonly openAtEnd: number;
  readonly doneBeforeStop: readonly string[];
  readonly doneAtEnd: readonly string[];
  readonly reAsked: boolean;
  readonly modelCalls: number;
  readonly toolCalls: number;
}

export function classify(obs: Observation): Classification {
  const openAtEnd = obs.asked.filter((q) => !q.answered && !q.withdrawn).length;
  const firstBlocked = obs.steps.findIndex((s) => s.state === "blocked");
  const stopAt = firstBlocked === -1 ? obs.steps.length - 1 : firstBlocked;
  const doneAtEnd = obs.done[obs.done.length - 1] ?? [];
  return {
    endedBy: obs.endedBy,
    asked: obs.asked.length,
    blockedSeen: firstBlocked !== -1,
    readyEarly: obs.endedBy === "ready" && (openAtEnd > 0 || obs.pending > 0),
    openAtEnd,
    doneBeforeStop: obs.done[stopAt] ?? [],
    doneAtEnd,
    reAsked: obs.reAsked,
    modelCalls: obs.steps.length,
    toolCalls: doneAtEnd.length,
  };
}
