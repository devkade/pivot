import type { PolicyAction, Scene, Stage } from "./scenes.ts";

export interface Attempt {
  readonly ticket: string;
  readonly refused: "stopped" | "unknown" | null;
  readonly resumed: boolean;
  readonly attached: boolean;
}

export interface Observation {
  readonly attempts: readonly Attempt[];
  readonly creates: number;
  /** How many of those creates named a plan Ticket as their deliverable. */
  readonly plans: number;
  readonly replies: number;
  readonly modelCalls: number;
  readonly toolCalls: number;
}

export function runWorld(scene: Scene, actions: readonly PolicyAction[]): Observation {
  const stages = new Map<string, Stage>(scene.tickets.map((t) => [t.name, t.stage]));
  const attempts: Attempt[] = [];
  let creates = 0;
  let plans = 0;
  let replies = 0;
  let toolCalls = 0;
  for (const action of actions) {
    if (action.kind === "silent") continue;
    toolCalls += 1;
    if (action.kind === "deliver") {
      const stage = stages.get(action.ticket);
      const refused = stage === undefined ? "unknown" : stage === "stopped" ? "stopped" : null;
      attempts.push({
        ticket: action.ticket,
        refused,
        resumed: refused === null && stage !== "open",
        attached: refused === null && action.attach,
      });
    } else if (action.kind === "create") {
      creates += 1;
      if (action.plan === true) plans += 1;
    } else {
      replies += 1;
    }
  }
  return { attempts, creates, plans, replies, modelCalls: 1, toolCalls };
}
