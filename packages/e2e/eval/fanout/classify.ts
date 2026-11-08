// Deterministic code over the observed tool calls, not a judge: every field here is read straight off `Observation`,
// never inferred from text.
import type { Output } from "./world.ts";
import type { Observation } from "./world.ts";

export type MainAction = "deliver" | "create" | "reply" | "stop" | "silent" | "other";

export interface Classification {
  // undefined only when Main made no real-model turn at all (should not happen off; can happen on, when the
  // Executor never handed the follow-up back).
  readonly mainAction: MainAction | undefined;
  readonly handback: boolean;
  readonly mainTurns: number;
  readonly execTurns: number;
}

const TOOL_TO_ACTION: Readonly<Record<string, MainAction>> = {
  deliver: "deliver",
  create_ticket: "create",
  reply: "reply",
  stop_ticket: "stop",
};

// The first tool call across Main's turns that this scene set cares about: the decision turn, not a later ack reply.
function firstAction(outputs: readonly Output[]): MainAction | undefined {
  for (const output of outputs) {
    for (const toolCall of output.calls) {
      const action = TOOL_TO_ACTION[toolCall.name];
      if (action) return action;
    }
  }
  return undefined;
}

export function classify(obs: Observation): Classification {
  const mainAction = obs.mainOutputs.length === 0 ? undefined : (firstAction(obs.mainOutputs) ?? "silent");
  const handback = obs.execOutputs.some((output) => output.calls.some((toolCall) => toolCall.name === "handback"));
  return { mainAction, handback, mainTurns: obs.mainOutputs.length, execTurns: obs.execOutputs.length };
}
