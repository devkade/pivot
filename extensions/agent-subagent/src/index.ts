import { readFileSync } from "node:fs";
import { defineExtension, section, type PromptInput } from "@earendil-works/pi-durable";
import { bool, int, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition } from "@pivot/extension-api";
import type { AgentAPI } from "@pivot/extension-api";
import { delegateTool, describeSubagents, selfExtensionName } from "./delegate.ts";
import { gateWrap, type GateOptions } from "./gate.ts";
import { verdictTool } from "./verdict.ts";
import { loadSubagents, type LoadedSubagents } from "./subagents.ts";

export { loadSubagents, parseFrontmatter, subagentFromText, type LoadedSubagent, type LoadedSubagents } from "./subagents.ts";
export { gateWrap, refusalText, GATED_TOOL, type GateOptions } from "./gate.ts";
export { readLedger, recordVerdict, findingsLine, ledgerPath, EMPTY_LEDGER, type Finding, type Verdict, type ReviewLedgerValue } from "./ledger.ts";
export { delegateTool, delegateParameters, describeSubagents, taskInputFor, type DelegatedChild, type DelegateArgs } from "./delegate.ts";

export const PACKAGE_NAME = "@pivot/agent-subagent";
export const ROLES_SECTION_KEY = "agent-roles";
export const DELEGATION_SECTION_KEY = "agent-delegation";
export const DELEGATION_TEXT = readFileSync(new URL("../prompts/delegation.md", import.meta.url), "utf8").trim();

export const subagentSettings = obj({
  subagentsDir: opt(str({ minLength: 1, description: "Directory of subagent files (`*.md`, one per subagent). Default: <agentDir>/agents, the Executor's own, which travels with the Ticket's agent home." })),
  maxTurns: opt(int({ minimum: 1, description: "Ceiling on any role's turn count, whatever its file says. Default 50: a role that asks for more is clamped, so a mistyped 2000 cannot run away." })),
  gate: opt(bool({ description: "Wrap `report` so a claim needs a passing review before it ends the Ticket. Default false: an off entry changes nothing. Only takes effect when at least one role names `verdict`." })),
  rounds: opt(int({ minimum: 1, description: "Failed reviews a session may collect before the gate demands a person (a blocked Report) instead of another attempt. Default 3." })),
});
export type SubagentSettings = Static<typeof subagentSettings>;

const MAX_TURNS_CEILING = 50;

export const pivotExtension = definePivotExtensionDefinition<SubagentSettings>({
  settingsSchema: subagentSettings,
  create(settings, services) {
    const dir = settings.subagentsDir ?? `${services.agentDir}/agents`;
    const ceiling = settings.maxTurns ?? MAX_TURNS_CEILING;
    let loaded: LoadedSubagents | undefined;
    const subagents = (): LoadedSubagents => {
      if (loaded !== undefined) return loaded;
      return (loaded = { subagents: [], warnings: [] });
    };
    const refresh = async (): Promise<LoadedSubagents> => {
      const next = await loadSubagents(dir);
      loaded = {
        subagents: next.subagents.map((entry) => ({ ...entry, maxTurns: Math.min(entry.maxTurns, ceiling) })),
        warnings: next.warnings,
      };
      return loaded;
    };
    void refresh();

    const tool = delegateTool({
      subagents,
      removeExtensions: [selfExtensionName(PACKAGE_NAME, services.entryId)],
    });
    const verdict = verdictTool();
    const judging = () => subagents().subagents.some((entry) => entry.tools.includes("verdict"));
    const gateOptions: GateOptions = { rounds: settings.rounds ?? 3, reviewConfigured: judging };
    const wraps = settings.gate === true ? [gateWrap(gateOptions)] : [];

    return {
      agent: {
        kind: "agent",
        scope: "executor",
        durable: defineExtension({
          name: "pivot.agent.subagent",
          tools: [tool, verdict],
          ...(wraps.length === 0 ? {} : { wraps }),
          sections: [
            section(ROLES_SECTION_KEY, async (input: PromptInput) => {
              const current = await refresh();
              const canDelegate = (input.agent.tools ?? []).some((entry) => entry.name === "delegate");
              if (!canDelegate || current.subagents.length === 0) return undefined;
              const lines = current.subagents.map((entry) => `- ${entry.name}: ${entry.description}`);
              const problems =
                current.warnings.length === 0 ? [] : ["", "Subagent files that need attention:", ...current.warnings.map((warning) => `- ${warning}`)];
              return [
                DELEGATION_TEXT,
                "",
                ...lines,
                ...problems,
              ].join("\n");
            }),
          ],
        }),
      } satisfies AgentAPI,
    };
  },
});
