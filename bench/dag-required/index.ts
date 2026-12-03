// The D-forced arm: a `report ready` is refused until the Ticket's work went through the graph. A plan of at least two
// nodes that passes the graph audit must be on disk, and at least one node must have been delegated to a subagent whose
// child finished with an answer. Bench-only: it wraps the Executor's `report` beside the review gate and adds one prompt
// section, so Pivot's code, its prompts and the R and D arms stay byte for byte as they are.
//
// Configured after the subagent and dag entries:
//   "dag-required": {"package": "@pivot-bench/dag-required", "settings": {}}
import type { Context } from "@earendil-works/chord/context";
import { defineExtension, section, type EntryRecord, type PromptInput, type ToolExecutionApi, type ToolRegistration, type Wrap } from "@earendil-works/pi-durable";
import type { ToolCall } from "@earendil-works/pi-ai";
import { int, obj, opt, type Static } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition, readGraph, type AgentAPI, type GraphValue } from "@pivot/extension-api";
import { audit } from "../../extensions/agent-dag/src/graph.ts";
import { entriesOf } from "../../extensions/agent-subagent/src/transcript.ts";

export const REFUSAL_PREFIX = "report ready refused (graph required):";
export const SECTION_KEY = "bench-dag-required";

export const dagRequiredSettings = obj({
  minNodes: opt(int({ minimum: 2, description: "Nodes the plan must have before a ready Report. Default 2." })),
});
export type DagRequiredSettings = Static<typeof dagRequiredSettings>;

export function sectionText(minNodes: number): string {
  return [
    "Required in this run: the graph and a builder.",
    "",
    "This run replaces the conditions above on when to plan a graph and when to delegate. Every Ticket plans its work with",
    `\`graph\` in at least ${minNodes} nodes, even when the request looks like one piece: split it into parts whose results`,
    "can be checked apart, such as building the deliverable and checking it against the request's own examples. At least",
    "one node is built by a subagent through `delegate` with that node's id as `node`, and its child must finish with an",
    "answer. A ready Report is refused until both hold; a blocked Report is not affected. The review gate applies as before.",
  ].join("\n");
}

// One finished delegation: a `delegate` call that named a node and whose result was not an error and carried the child's
// answer. delegate words the two ways a child can end without one; they are not an answer.
export interface Delegation {
  readonly node: string | undefined;
  readonly subagent: string | undefined;
  readonly isError: boolean;
  readonly text: string;
}

const UNANSWERED = [/^The .+ stopped this child before it answered\./, /^\S+ finished without an answer\./];

export function finished(delegation: Delegation): boolean {
  return !delegation.isError && delegation.node !== undefined && !UNANSWERED.some((pattern) => pattern.test(delegation.text.trim()));
}

export function missingForReady(graph: GraphValue | undefined, unreadable: boolean, delegations: readonly Delegation[], minNodes: number): string[] {
  const missing: string[] = [];
  if (unreadable) missing.push("`.pivot/graph.json` is not a graph the `graph` tool can read; plan again with `graph`");
  else if (graph === undefined) missing.push(`no graph plan: call \`graph\` with action "plan" and at least ${minNodes} nodes covering every item`);
  else {
    if (graph.nodes.length < minNodes) missing.push(`the plan has ${graph.nodes.length} node(s); split the work into at least ${minNodes}`);
    const problems = audit(graph);
    if (problems.length > 0) missing.push(`the plan does not pass the audit: ${problems.map((problem) => problem.detail).join("; ")}`);
  }
  const ids = new Set(graph?.nodes.map((node) => node.id) ?? []);
  const built = delegations.filter((entry) => finished(entry) && ids.has(entry.node!));
  if (built.length === 0) {
    const tried = delegations.filter((entry) => entry.node !== undefined && ids.has(entry.node));
    missing.push(
      tried.length === 0
        ? "no node of the current plan was delegated: call `delegate` with subagent `builder` and the node's id as `node`"
        : "no delegated node's child finished with an answer: delegate a node of the current plan again and let its child finish",
    );
  }
  return missing;
}

export function refusal(missing: readonly string[]): string | undefined {
  if (missing.length === 0) return undefined;
  return [`${REFUSAL_PREFIX} this run requires the work to go through the graph and a builder. Missing:`, ...missing.map((line) => `- ${line}`)].join("\n");
}

function textOf(content: readonly { type: string }[] | string): string {
  if (typeof content === "string") return content;
  return content.flatMap((part) => ("text" in part && part.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("\n");
}

export function delegationsOf(entries: readonly Pick<EntryRecord, "kind" | "model">[]): Delegation[] {
  const calls = new Map<string, ToolCall["arguments"]>();
  const out: Delegation[] = [];
  for (const entry of entries) {
    for (const message of entry.model ?? []) {
      if (message.role === "assistant") {
        for (const part of message.content) {
          if (part.type === "toolCall" && part.name === "delegate") calls.set(part.id, part.arguments);
        }
      } else if (message.role === "toolResult") {
        const args = calls.get(message.toolCallId);
        if (args === undefined) continue;
        out.push({
          node: typeof args.node === "string" ? args.node : undefined,
          subagent: typeof args.subagent === "string" ? args.subagent : undefined,
          isError: message.isError === true,
          text: textOf(message.content),
        });
      }
    }
  }
  return out;
}

export function dagRequiredWrap(minNodes: number): Wrap<ToolRegistration> {
  return {
    tool: "report",
    wrap: (inner: ToolRegistration): ToolRegistration => ({
      ...inner,
      async execute(args: unknown, api: ToolExecutionApi, context: Context) {
        const ready = typeof args === "object" && args !== null && "state" in args && args.state === "ready";
        if (!ready) return inner.execute(args, api, context);
        const cwd = api.env?.cwd;
        const read = cwd === undefined ? undefined : await readGraph(cwd);
        const graph = read?.kind === "graph" ? read.graph : undefined;
        const delegations = delegationsOf(await entriesOf(api, api.conversationId, context));
        const text = refusal(missingForReady(graph, read?.kind === "unreadable", delegations, minNodes));
        if (text === undefined) return inner.execute(args, api, context);
        return { output: [{ type: "text" as const, text }], isError: true };
      },
    }),
  };
}

export const pivotExtension = definePivotExtensionDefinition<DagRequiredSettings>({
  settingsSchema: dagRequiredSettings,
  create(settings) {
    const minNodes = settings.minNodes ?? 2;
    const text = sectionText(minNodes);
    const agent: AgentAPI = {
      kind: "agent",
      scope: "executor",
      durable: defineExtension({
        name: "pivot.bench.dag-required",
        wraps: [dagRequiredWrap(minNodes)],
        sections: [
          section(SECTION_KEY, (input: PromptInput) => {
            const tools = (input.agent.tools ?? []).map((entry) => entry.name);
            return tools.includes("graph") && tools.includes("delegate") && tools.includes("report") ? text : undefined;
          }),
        ],
      }),
    };
    return { agent };
  },
});
