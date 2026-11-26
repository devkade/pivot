// allow-comment: a deterministic stand-in for a reviewer: the Executor states up front what will prove the work, and Pivot runs it before and after
import { defineExtension, section } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition, type AgentAPI } from "@pivot/extension-api";
import { checkGateWrap, checkTool } from "./checks.ts";

export { CHECK_KEY, CHECK_SECONDS, CHECK_TOOL, checkGateWrap, checkTool, judge, registeredChecks, type CheckEffects, type CheckRecord, type CheckRun } from "./checks.ts";

export const CHECKS_SECTION_KEY = "agent-checks";

export const CHECKS_TEXT = [
  "This Ticket has a check gate. Before you change anything, write one check (a test or a script) that shows the work is right, and register it with `check`: Pivot runs it then and accepts it only if it fails.",
  "Your `report` with state ready is accepted only when a registered check passes. If the request can be read more than one way, register one check per reading and say in its `interpretation` which reading it encodes.",
  "Changing a check's file after you registered it is recorded in your report. If no check can be written, report blocked or failed and say why.",
].join("\n");

export const checksSettings = obj({});

export const pivotExtension = definePivotExtensionDefinition({
  settingsSchema: checksSettings,
  create() {
    return {
      agent: {
        kind: "agent",
        scope: "executor",
        durable: defineExtension({
          name: "pivot.agent.checks",
          tools: [checkTool()],
          wraps: [checkGateWrap()],
          sections: [section(CHECKS_SECTION_KEY, () => CHECKS_TEXT)],
        }),
      } satisfies AgentAPI,
    };
  },
});
