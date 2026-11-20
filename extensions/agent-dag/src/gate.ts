import type { Context } from "@earendil-works/chord";
import type { ToolExecutionApi, ToolRegistration, Wrap } from "@earendil-works/pi-durable";
import { readGraph, type GraphValue } from "./graph.ts";

export const GRAPH_GATED_TOOL = "report";

const NON_CLAIMS = new Set(["progress", "idle", "dropped"]);

export type GraphVerdict =
  | { readonly kind: "none" }
  | { readonly kind: "incomplete"; readonly unverified: readonly string[]; readonly blocked: readonly string[] };

export function graphState(graph: GraphValue): GraphVerdict {
  if (graph.nodes.length === 0) return { kind: "none" };
  const unverified = graph.nodes.filter((node) => node.status !== "verified" && node.status !== "blocked").map((node) => node.id);
  const blocked = graph.nodes.filter((node) => node.status === "blocked").map((node) => node.id);
  if (unverified.length === 0 && blocked.length === 0) return { kind: "none" };
  return { kind: "incomplete", unverified, blocked };
}

export function graphRefusal(state: string, graph: GraphValue): string | undefined {
  if (NON_CLAIMS.has(state)) return undefined;
  const verdict = graphState(graph);
  if (verdict.kind === "none") return undefined;
  if (state === "blocked" && verdict.blocked.length > 0) return undefined;
  const parts = [];
  if (verdict.unverified.length > 0) {
    parts.push(`not verified: ${verdict.unverified.join(", ")}`);
  }
  if (verdict.blocked.length > 0) {
    parts.push(`blocked: ${verdict.blocked.join(", ")}`);
  }
  const next =
    verdict.blocked.length > 0
      ? `Re-plan the blocked node with action "plan", or report blocked naming it.`
      : `Run each node's verify command and record it with the graph tool before reporting.`;
  return [`report ${state} refused: this ticket's graph is not finished (${parts.join("; ")}).`, next].join("\n");
}

function hasStringState(args: unknown): args is { state: string } {
  return typeof args === "object" && args !== null && "state" in args && typeof args.state === "string";
}

export function graphGateWrap(): Wrap<ToolRegistration> {
  return {
    tool: GRAPH_GATED_TOOL,
    wrap: (inner: ToolRegistration) => ({
      ...inner,
      async execute(args: unknown, api: ToolExecutionApi, context: Context) {
        if (!hasStringState(args)) return inner.execute(args, api, context);
        const cwd = api.env?.cwd;
        if (cwd === undefined) return inner.execute(args, api, context);
        const graph = await readGraph(cwd);
        const refusal = graphRefusal(args.state, graph);
        if (refusal === undefined) return inner.execute(args, api, context);
        return { output: [{ type: "text" as const, text: refusal }], isError: true };
      },
    }),
  };
}
