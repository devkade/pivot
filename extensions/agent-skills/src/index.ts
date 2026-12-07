// Skills as one entry (`.scratch/agent-entries`, decided 2026-11-12): the person's skill directories, rendered as a
// prompt section that names each skill and says to read it before the work. The section appears only in a conversation
// holding a tool that can open one (`read` or `bash`), so a role without either is not told about files it cannot read.
// The entry serves the Executor unless its settings name another scope: Main hands work out rather than doing it, and
// the list cost it one line per skill on every request.
import { defineExtension, section, type PromptInput } from "@earendil-works/pi-durable";
import { arr, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition } from "@pivot/extension-api";
import { formatSkillsForAssignment, formatSkillsForPrompt, loadSkills } from "./skills.ts";

export {
  describeSkills,
  formatSkillsForAssignment,
  formatSkillsForPrompt,
  loadSkills,
  parseSkillFile,
  type LoadedSkill,
  type LoadedSkills,
  type SkillsConfig,
} from "./skills.ts";

export const skillsSettings = obj({
  include: opt(arr(str({ minLength: 1 }), { description: "Names from a shared skills directory this entry may use; \"*\" allows every skill there not marked disable-model-invocation, and a name listed beside it still loads. Default: none, so only the agent's own directory contributes." })),
  paths: opt(arr(str({ minLength: 1 }), { description: "Extra directories to scan, before the agent's own. Default: the standard shared and agent directories." })),
  scope: opt(
    oneOf(["main", "executor", "both"] as const, {
      default: "executor",
      description: "Which role gets the skills list: main, executor, or both. Default executor, so Main's prompt carries no list.",
    }),
  ),
  readFirst: opt(str({ minLength: 1, description: "Name of one available skill a Ticket's first message opens with: read it first and follow its procedure. Default: none, and the message is unchanged." })),
});
export type SkillsSettings = Static<typeof skillsSettings>;

export const SKILLS_SECTION_KEY = "skills";

// The role the entry serves, read the same way by the host and by the prompts command.
export function skillsScope(settings: SkillsSettings | undefined): NonNullable<SkillsSettings["scope"]> {
  return settings?.scope ?? "executor";
}

// The tools that can open a skill body. A conversation with neither gets no section at all.
const READERS = ["read", "bash"] as const;

export const pivotExtension = definePivotExtensionDefinition<SkillsSettings>({
  settingsSchema: skillsSettings,
  create(settings, services) {
    const config: SkillsSettings = settings ?? {};
    return {
      agent: {
        kind: "agent",
        scope: skillsScope(config),
        durable: defineExtension({
          name: "pivot.skills",
          sections: [
            section(SKILLS_SECTION_KEY, async (input: PromptInput) => {
              const names = new Set((input.agent.tools ?? []).map((tool) => tool.name));
              if (!READERS.some((reader) => names.has(reader))) return undefined;
              const { skills } = await loadSkills({ agentSkillsDir: services.skillsDir, config });
              return formatSkillsForPrompt(skills);
            }),
          ],
        }) as never,
        // allow-comment: every skill goes to the Executor unfiltered; Main must not choose them
        assignmentNote: async () => {
          const { skills } = await loadSkills({ agentSkillsDir: services.skillsDir, config });
          const first = config.readFirst === undefined ? undefined : skills.find((skill) => skill.name === config.readFirst);
          const text = formatSkillsForAssignment(skills);
          return {
            ...(first === undefined ? {} : { lead: `Read the ${first.name} skill (${first.path}) first and follow its procedure.` }),
            ...(text === undefined ? {} : { text }),
          };
        },
      },
    };
  },
});
