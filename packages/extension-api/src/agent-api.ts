import type { Extension } from "@earendil-works/pi-durable";

/** Counts only. Destinations, message content and delivery authority stay in Core. */
export interface ReplySummary {
  readonly ending: "text" | "loop";
  readonly unanswered: number;
}

/** One directive (at most 512 characters), or no suggestion. */
export type ReplyPolicy = (summary: ReplySummary) => string | undefined;

// A subagent one Executor conversation may run, one level deep (P8). Declared on the Executor's profile, never nested.
export interface SubagentSpec {
  readonly name: string;
  readonly description: string;
  // Tool names the child may call; every one must be contributed to the same scope.
  readonly tools: readonly string[];
  // Tool rounds one child run may take. A count, never a duration.
  readonly maxTurns: number;
}

// One agent capability: tools, prompt sections and subagent declarations joining Main's bundle or an Executor's
// conversation. The core's own period tools stay in its reserved bundles, so a Pivot whose settings name no agent
// entry is unchanged (issue 13's answer, B13).
export interface AgentAPI {
  readonly kind: "agent";
  // Which bundle the contribution joins: Main's session, the built-in Executor's Ticket conversation, or both when the
  // same capability belongs in either (the `skills` entry: a person's skills are the same in both roles).
  readonly scope: "main" | "executor" | "both";
  // Durable publishes the extension object unchanged. Main reads the optional policy from that same snapshot.
  readonly durable: Extension & { readonly replyPolicy?: ReplyPolicy };
  // `scope: "executor"` only: a subagent lives inside an Executor.
  readonly subagents?: readonly SubagentSpec[];
}

// The core's own Durable extension in each role's bundle. An entry with `scope: "both"` gets one object for both roles;
// one that must behave differently in Main tells the roles apart at run time by which of these the calling
// conversation selects (`api.agent(context)` in a tool).
export const CORE_EXTENSION_NAMES = { main: "pivot.core", executor: "pivot.core.executor" } as const;

// "main" or "executor" for a conversation that selects the core's extension of that role; undefined for one that
// selects neither (a test Harness, a conversation outside Pivot).
export function agentRole(agent: { readonly extensions: readonly { readonly name: string }[] }): "main" | "executor" | undefined {
  for (const extension of agent.extensions) {
    if (extension.name === CORE_EXTENSION_NAMES.main) return "main";
    if (extension.name === CORE_EXTENSION_NAMES.executor) return "executor";
  }
  return undefined;
}
