import { defineExtension, section, type PromptInput } from "@earendil-works/pi-durable";
import { definePivotExtensionDefinition } from "@pivot/extension-api";
import type { AgentAPI } from "@pivot/extension-api";
import { dagSettings, DAG_SECTION, DAG_SECTION_KEY, graphTool, type DagSettings } from "./index.ts";
import { graphGateWrap } from "./gate.ts";

export { audit, blockedBy, EMPTY_GRAPH, graphPath, mergeDefinitions, readGraph, readyNodes, reaches, writeGraph, type GraphNode, type GraphValue, type NodeState, type NodeStatus } from "./graph.ts";
export { describeGraph, graphTool, graphParameters, DAG_SECTION, DAG_SECTION_KEY, dagSettings, type DagSettings } from "./index.ts";

export const pivotExtension = definePivotExtensionDefinition<DagSettings>({
  settingsSchema: dagSettings,
  create(settings) {
    const tool = graphTool((api) => api.env?.cwd);
    return {
      agent: {
        kind: "agent",
        scope: "executor",
        durable: defineExtension({
          name: "pivot.agent.dag",
          tools: [tool],
          ...(settings.gate === false ? {} : { wraps: [graphGateWrap()] }),
          sections:
            settings.graphSections === false
              ? []
              : [section(DAG_SECTION_KEY, (input: PromptInput) => ((input.agent.tools ?? []).some((entry) => entry.name === "graph") ? DAG_SECTION : undefined))],
        }),
      } satisfies AgentAPI,
    };
  },
});
