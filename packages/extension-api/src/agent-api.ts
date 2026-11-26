import type { Extension } from "@earendil-works/pi-durable";

// A subagent one Executor conversation may run, one level deep (P8). Declared on the Executor's profile, never nested.
//
// A spec is a *role*: what the child does, and what it may do it with. `prompt` and `model` were added 2026-11-20
// (`.scratch/agent-manager-lessons`), because without them every child shares its parent's instructions and model — so
// "reviewer" was only a tool list, and a reviewer on the builder's model shares the builder's blind spot. Both are
// optional: a spec that names neither keeps the parent's, which is exactly what a spec without them did before.
export interface SubagentSpec {
  readonly name: string;
  readonly description: string;
  // Tool names the child may call; every one must be contributed to the same scope.
  readonly tools: readonly string[];
  // Tool rounds one child run may take. A count, never a duration.
  readonly maxTurns: number;
  // The child's instructions, replacing the parent's for its conversation. Absent: the parent's.
  readonly prompt?: string;
  // The child's model, resolved by the host against its model registry. Absent: the parent's.
  readonly model?: { readonly provider: string; readonly modelId: string };
}

// One agent capability: tools, prompt sections and subagent declarations joining Main's bundle or an Executor's
// conversation. The core's own period tools stay in its reserved bundles, so a Pivot whose settings name no agent
// entry is unchanged (issue 13's answer, B13).
export interface AgentAPI {
  readonly kind: "agent";
  // Which bundle the contribution joins: Main's session, the built-in Executor's Ticket conversation, or both when the
  // same capability belongs in either (the `skills` entry: a person's skills are the same in both roles).
  readonly scope: "main" | "executor" | "both";
  // A Durable extension: tools, prompt sections, hooks. pi-durable validates it; Pivot adds no shape (chord.ts).
  readonly durable: Extension;
  // `scope: "executor"` only: a subagent lives inside an Executor.
  readonly subagents?: readonly SubagentSpec[];
  // allow-comment: text the built-in Executor adds to a Ticket's first message (the skills list), so it is part of the task; `lead` goes before the brief
  readonly assignmentNote?: () => Promise<AssignmentNote | undefined>;
}

export interface AssignmentNote {
  readonly lead?: string;
  readonly text?: string;
}

// The core's own Durable extension in each role's bundle. An entry with `scope: "both"` gets one object for both roles;
// one that must behave differently in Main tells the roles apart at run time by which of these the calling
// conversation selects (`api.agent(context)` in a tool).
export const CORE_EXTENSION_NAMES = { main: "pivot.core", executor: "pivot.core.executor", builtinExecutor: "pivot.core.builtin-executor" } as const;

// "main" or "executor" for a conversation that selects the core's extension of that role; undefined for one that
// selects neither (a test Harness, a conversation outside Pivot).
export function agentRole(agent: { readonly extensions: readonly { readonly name: string }[] }): "main" | "executor" | undefined {
  for (const extension of agent.extensions) {
    if (extension.name === CORE_EXTENSION_NAMES.main) return "main";
    if (extension.name === CORE_EXTENSION_NAMES.executor) return "executor";
  }
  return undefined;
}
