// The `subagent` entry: roles (`agents/*.md`) and the one `delegate` tool that runs them. One entry, `scope: "executor"`,
// because a subagent lives inside an Executor conversation and nowhere else (P8, `agent-api.ts:23-24`).
//
// Off is today: an entry that is not composed contributes no tool, no section and no role, so the Executor's prompt and
// tool list are the ones it had before this package existed.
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
    // Loaded once per entry build and shared by the tool and its description, so both name the same set.
    let loaded: LoadedSubagents | undefined;
    const subagents = (): LoadedSubagents => {
      if (loaded !== undefined) return loaded;
      // A synchronous placeholder while the first load runs: `create` is synchronous, and the loader is not.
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
    // `verdict` is registered unconditionally. `create` is synchronous, so at build time the subagent set is still the
    // empty placeholder: deciding from it froze the tool list to `[delegate]` and no child could ever judge. What actually
    // protects the tool is not whether it is offered but who may call it — the ledger's child record, checked in `execute`
    // — so the safe form is to always offer it and refuse the call.
    const judging = () => subagents().subagents.some((entry) => entry.tools.includes("verdict"));
    const gateOptions: GateOptions = { rounds: settings.rounds ?? 3, reviewConfigured: judging };
    // The wrap is declared only when the gate is on, so an off entry contributes no wrap at all and `report` is exactly
    // the core's tool.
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
              // Only a conversation that can actually call `delegate` is told about roles.
              const canDelegate = (input.agent.tools ?? []).some((entry) => entry.name === "delegate");
              if (!canDelegate || current.subagents.length === 0) return undefined;
              const lines = current.subagents.map((entry) => `- ${entry.name}: ${entry.description}`);
              // A warning is the only way a person learns their file was dropped or mis-set: without this line the loader's
              // careful reporting reaches nobody.
              const problems =
                current.warnings.length === 0 ? [] : ["", "Subagent files that need attention:", ...current.warnings.map((warning) => `- ${warning}`)];
              return [
                "Subagents you may delegate to with `delegate`. Delegate when the work is limited, independent, verifiable by a",
                "command, and the hand-off costs less than doing it here; otherwise do it yourself.",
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
