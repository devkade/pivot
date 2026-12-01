import { readFileSync } from "node:fs";
import { defineExtension, section, type PromptInput } from "@earendil-works/pi-durable";
import { bool, int, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { CORE_EXTENSION_NAMES, definePivotExtensionDefinition } from "@pivot/extension-api";
import type { AgentAPI } from "@pivot/extension-api";
import { delegateTool, judges, selfExtensionName } from "./delegate.ts";
import { baseWraps } from "./base.ts";
import { gateWrap } from "./gate.ts";
import { reviewTool, type ReviewerSpec } from "./review.ts";
import { verdictTool } from "./verdict.ts";
import { loadSubagents, type LoadedSubagents } from "./subagents.ts";

export { loadSubagents, parseFrontmatter, subagentFromText, type LoadedSubagent, type LoadedSubagents } from "./subagents.ts";
export { gateWrap, refusalText, GATED_TOOL } from "./gate.ts";
export { reviewText, findingsLine } from "./review-text.ts";
export { reviewerInput } from "./review-input.ts";
export { reviewTool, parseReviewHead, reviewHistory, budgetStart, budgetRefusal, budgetRefusalB1, reviewsWord, isNoVerdict, UNJUDGED_LIMIT, REVIEW_TOOL, type ReviewOutcome, type ReviewHistory } from "./review.ts";
export { verdictTool, parseVerdict, failsWithoutDefect, isDefect, type Finding, type Verdict } from "./verdict.ts";
export { workDigest, DIGEST_SKIPPED } from "./digest.ts";
export { delegateTool, delegateParameters, describeSubagents, judges, type DelegatedChild, type DelegateArgs } from "./delegate.ts";

export const PACKAGE_NAME = "@pivot/agent-subagent";
export const ROLES_SECTION_KEY = "agent-roles";
export const DELEGATION_SECTION_KEY = "agent-delegation";
export const DELEGATION_TEXT = readFileSync(new URL("../prompts/delegation.md", import.meta.url), "utf8").trim();
export const REVIEWER_TEXT = readFileSync(new URL("../prompts/reviewer.md", import.meta.url), "utf8").trim();
export const DELEGATION_B1_TEXT = `${DELEGATION_TEXT}\n\n${readFileSync(new URL("../prompts/delegation-b1.md", import.meta.url), "utf8").trim()}`;
export const REVIEWER_B1_TEXT = `${REVIEWER_TEXT}\n\n${readFileSync(new URL("../prompts/reviewer-b1.md", import.meta.url), "utf8").trim()}`;

export const subagentSettings = obj({
  subagentsDir: opt(str({ minLength: 1, description: "Directory of subagent files (`*.md`, one per subagent). Default: <agentDir>/agents, the Executor's own, which travels with the Ticket's agent home." })),
  maxTurns: opt(int({ minimum: 1, description: "Ceiling on any role's turn count, whatever its file says. Default 50: a role that asks for more is clamped, so a mistyped 2000 cannot run away." })),
  reviewerModel: opt(obj({ provider: str({ minLength: 1 }), modelId: str({ minLength: 1 }) }, { description: "Model of the built-in reviewer. Default: the Executor's own. A reviewer on the worker's model shares its blind spots, so set another one. A subagent file whose tools include `verdict` replaces the built-in reviewer." })),
  rounds: opt(int({ minimum: 1, description: "Reviews a Ticket may run, passed or failed. Once they are used, `review` is refused, and a ready Report needs the latest review passed with no file changed since; otherwise the session reports blocked. Default 3." })),
  reviewBundle1: opt(bool({ description: "Bench reviewer rules, off by default. On: a pass is refused while a criterion is missed or unproven; a finding marked as a note never blocks; `rounds` counts failing reviews, per request from the person (with the default 3 the third failing review is the last; a pass is not counted), and a review that ends without a verdict is not counted but 3 of them end the review; a provider error is retried three times, after 30 s, 120 s and 300 s; a re-review gets the open defects' commands and outputs, not the earlier reviewer's sentences or the worker's argument; the reviewer's prompt says the person's words win over the brief. Off: none of this, byte for byte." })),
});
export type SubagentSettings = Static<typeof subagentSettings>;

const COORDINATOR_EXTENSIONS = [CORE_EXTENSION_NAMES.builtinExecutor, "pivot.agent.dag"];

const MAX_TURNS_CEILING = 50;

const DEFAULT_ROUNDS = 3;

export function builtinReviewer(model: SubagentSettings["reviewerModel"], bundle1 = false): ReviewerSpec {
  return {
    name: "reviewer",
    description: "Judges the work against the person's request, independently of the worker.",
    tools: ["read", "bash", "verdict"],
    maxTurns: null,
    prompt: bundle1 ? REVIEWER_B1_TEXT : REVIEWER_TEXT,
    ...(model === undefined ? {} : { model }),
    path: "(built in)",
  };
}

export const pivotExtension = definePivotExtensionDefinition<SubagentSettings>({
  settingsSchema: subagentSettings,
  create(settings, services) {
    const dir = settings.subagentsDir ?? `${services.agentDir}/agents`;
    const ceiling = settings.maxTurns ?? MAX_TURNS_CEILING;
    const load = (): LoadedSubagents => {
      const next = loadSubagents(dir);
      return {
        subagents: next.subagents.map((entry) => ({ ...entry, maxTurns: Math.min(entry.maxTurns, ceiling) })),
        warnings: next.warnings,
      };
    };
    let loaded = load();
    const subagents = (): LoadedSubagents => loaded;
    const refresh = (): LoadedSubagents => (loaded = load());

    const selfName = selfExtensionName(PACKAGE_NAME, services.entryId);
    const rounds = settings.rounds ?? DEFAULT_ROUNDS;
    const bundle1 = settings.reviewBundle1 === true;
    const delegate = delegateTool({ subagents, removeExtensions: [selfName, ...COORDINATOR_EXTENSIONS] });
    const review = reviewTool({
      reviewer: () => subagents().subagents.find(judges) ?? builtinReviewer(settings.reviewerModel, bundle1),
      removeExtensions: [CORE_EXTENSION_NAMES.executor, ...COORDINATOR_EXTENSIONS],
      rounds,
      ...(bundle1 ? { bundle1 } : {}),
    });

    return {
      agent: {
        kind: "agent",
        scope: "executor",
        durable: defineExtension({
          name: "pivot.agent.subagent",
          tools: [delegate, review, verdictTool(bundle1)],
          wraps: [gateWrap(rounds, bundle1), ...baseWraps()],
          sections: [
            section(ROLES_SECTION_KEY, (input: PromptInput) => {
              const current = refresh();
              const canDelegate = (input.agent.tools ?? []).some((entry) => entry.name === "delegate");
              if (!canDelegate) return undefined;
              const lines = current.subagents.filter((entry) => !judges(entry)).map((entry) => `- ${entry.name}: ${entry.description}`);
              const problems =
                current.warnings.length === 0 ? [] : ["", "Subagent files that need attention:", ...current.warnings.map((warning) => `- ${warning}`)];
              return [
                bundle1 ? DELEGATION_B1_TEXT : DELEGATION_TEXT,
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
