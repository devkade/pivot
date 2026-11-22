import type { Context } from "@earendil-works/chord";
import type { ToolExecutionApi, ToolRegistration, Wrap } from "@earendil-works/pi-durable";
import { audit, readGraph, type GraphRead } from "./graph.ts";

export const GRAPH_GATED_TOOL = "report";

export function graphRefusal(state: string, read: GraphRead): string | undefined {
  if (state !== "ready" || read.kind === "none") return undefined;
  if (read.kind === "unreadable") {
    return "report ready refused: `.pivot/graph.json` cannot be read as a criteria graph. Fix it with the graph tool's \"plan\" action, then report again.";
  }
  const problems = audit(read.graph);
  if (problems.length === 0) return undefined;
  return [`report ready refused: this ticket's criteria graph has problems.`, ...problems.map((problem) => `- ${problem.detail}`), `Fix them with the graph tool's "plan" action (with a reason), then report again.`].join("\n");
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
        if (!hasStringState(args) || args.state !== "ready") return inner.execute(args, api, context);
        const cwd = api.env?.cwd;
        if (cwd === undefined) return inner.execute(args, api, context);
        const refusal = graphRefusal(args.state, await readGraph(cwd));
        if (refusal === undefined) return inner.execute(args, api, context);
        return { output: [{ type: "text" as const, text: refusal }], isError: true };
      },
    }),
  };
}
