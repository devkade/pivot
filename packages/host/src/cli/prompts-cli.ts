// `pnpm --filter @pivot/host run prompts`: print the composed text each role would get, from the loader a start uses.
import { CONFIG_EXIT_CODE, loadPivotConfig } from "../config.ts";
import { ConfigError } from "../config-error.ts";
import { loadPromptsFromConfig } from "../prompts.ts";
import { AGENT_DIR, BOT_DIR, SKILLS_DIR } from "../paths.ts";
import { describeSkills, loadSkills, skillsScope, type SkillsSettings } from "@pivot/agent-skills";

// Prints the composed text each role would get, from the same function the host starts with. Offline: it
// reads only the files under BOT_DIR and the settings file's own model ids, and builds no extension and no model.
try {
  const config = await loadPivotConfig();
  const result = await loadPromptsFromConfig(config, { botDir: BOT_DIR, agentDir: AGENT_DIR });
  console.log("== files ==");
  if (result.files.length === 0) console.log("(none)");
  for (const file of result.files) console.log(`${file.path}: ${file.chars} chars`);
  console.log("\n== main ==\n");
  console.log(result.main);
  console.log("\n== executor ==\n");
  console.log(result.executor);
  // The skill section is rendered by the same loader the running host uses, and reaches each role the entry's scope names
  // (a role without `read` or `bash` still gets none).
  const entry = config.entries.find((candidate) => candidate.entryId === "skills" && candidate.enabled !== false);
  const settings = entry?.settings as SkillsSettings | undefined;
  const scope = skillsScope(settings);
  const lines = entry === undefined ? [] : describeSkills(await loadSkills({ agentSkillsDir: SKILLS_DIR, ...(settings === undefined ? {} : { config: settings }) }));
  // The renderer adds one condition this listing cannot see: a conversation without `read` or `bash` gets no section.
  console.log("\n(the skills each role's prompt lists, when that role holds read or bash)");
  for (const role of ["main", "executor"] as const) {
    console.log(`\n== ${role} skills ==\n`);
    if (entry === undefined) console.log("(none: the skills entry is off)");
    else if (scope !== "both" && scope !== role) console.log(`(none: the skills entry serves ${scope}${settings?.scope === undefined ? ", its default" : ""})`);
    else if (lines.length === 0) console.log("(none)");
    else for (const line of lines) console.log(line);
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(`pivot: ${error.message}`);
  process.exitCode = CONFIG_EXIT_CODE;
}
