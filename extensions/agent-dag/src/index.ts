import { defineExtension, section, type PromptInput } from "@earendil-works/pi-durable";
import { definePivotExtensionDefinition } from "@pivot/extension-api";
import type { AgentAPI } from "@pivot/extension-api";
import { dagSettings, DAG_SECTION, DAG_SECTION_KEY, graphTool, type DagSettings } from "./tool.ts";

export { audit, graphPath, parseGraph, readGraph, writeGraph, type AuditProblem, type Change, type CriterionNode, type GraphRead, type GraphValue, type Item } from "./graph.ts";
export { carryProgress, readProgress, writeProgress, progressPath, type NodeProgress, type Progress, type ProgressStatus } from "./progress.ts";
export { describeGraph, graphTool, graphParameters, DAG_SECTION, DAG_SECTION_KEY, dagSettings, type DagSettings } from "./tool.ts";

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
          sections:
            settings.graphSections === false
              ? []
              : [section(DAG_SECTION_KEY, (input: PromptInput) => ((input.agent.tools ?? []).some((entry) => entry.name === "graph") ? DAG_SECTION : undefined))],
        }),
      } satisfies AgentAPI,
    };
  },
});
