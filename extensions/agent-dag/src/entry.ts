// The `dag` entry: the `graph` tool and the section that tells a coordinator how to plan. Off is today: an entry that is
// not composed contributes no tool and no section, so an Executor's prompt and tool list are the ones it had before.
import { defineExtension, section, type PromptInput } from "@earendil-works/pi-durable";
import { definePivotExtensionDefinition } from "@pivot/extension-api";
import type { AgentAPI } from "@pivot/extension-api";
import { dagSettings, DAG_SECTION, DAG_SECTION_KEY, graphTool, type DagSettings } from "./index.ts";

export { audit, blockedBy, EMPTY_GRAPH, graphPath, mergeDefinitions, readGraph, readyNodes, reaches, writeGraph, type GraphNode, type GraphValue, type NodeState, type NodeStatus } from "./graph.ts";
export { describeGraph, graphTool, graphParameters, DAG_SECTION, DAG_SECTION_KEY, dagSettings, type DagSettings } from "./index.ts";

export const pivotExtension = definePivotExtensionDefinition<DagSettings>({
  settingsSchema: dagSettings,
  create(settings) {
    // The graph lives in the Ticket's work directory, which is the conversation's cwd: that is the one durable place an
    // extension may write (B9), and the same directory its children work in.
    const tool = graphTool(process.cwd());
    return {
      agent: {
        kind: "agent",
        scope: "executor",
        durable: defineExtension({
          name: "pivot.agent.dag",
          tools: [tool],
          sections:
            settings.graphSections === false
              ? []
              : [section(DAG_SECTION_KEY, (input: PromptInput) => ((input.agent.tools ?? []).some((entry) => entry.name === "graph") ? DAG_SECTION : undefined))],
        }),
      } satisfies AgentAPI,
    };
  },
});
