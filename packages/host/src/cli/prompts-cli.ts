// `pnpm --filter @pivot/host run prompts`: print the composed text each role would get, from the loader a start uses.
import { CONFIG_EXIT_CODE, loadPivotConfig } from "../config.ts";
import { ConfigError } from "../config-error.ts";
import { loadPromptsFromConfig } from "../prompts.ts";
import { AGENT_DIR, BOT_DIR, SKILLS_DIR } from "../paths.ts";
import { describeSkills, loadSkills, pivotExtension as skillsExtension, skillsScope, type SkillsSettings } from "@pivot/agent-skills";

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
  const listings = [];
  for (const entry of config.entries) {
    if (entry.definition !== skillsExtension || entry.enabled === false || (entry.provides && !entry.provides.includes("agent"))) continue;
    const settings = entry.settings as SkillsSettings;
    const lines = describeSkills(await loadSkills({ agentSkillsDir: SKILLS_DIR, config: settings }));
    listings.push({ scope: skillsScope(settings), isDefault: settings.scope === undefined, lines });
  }
  // The renderer adds one condition this listing cannot see: a conversation without `read` or `bash` gets no section.
  console.log("\n(the skills each role's prompt lists, when that role holds read or bash)");
  for (const role of ["main", "executor"] as const) {
    console.log(`\n== ${role} skills ==\n`);
    const listing = listings.find(({ scope }) => scope === "both" || scope === role);
    if (listing === undefined) {
      const other = listings[0];
      if (other === undefined) console.log("(none: the skills entry is off)");
      else console.log(`(none: the skills entry serves ${other.scope}${other.isDefault ? ", its default" : ""})`);
    } else if (listing.lines.length === 0) console.log("(none)");
    else for (const line of listing.lines) console.log(line);
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(`pivot: ${error.message}`);
  process.exitCode = CONFIG_EXIT_CODE;
}
