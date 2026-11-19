import { CONFIG_EXIT_CODE, loadPivotConfig } from "./config.ts";
import { ConfigError } from "./config-error.ts";
import { loadPromptsFromConfig } from "./prompts.ts";
import { AGENT_DIR, BOT_DIR, SKILLS_DIR } from "./paths.ts";
import { describeSkills, loadSkills } from "@pivot/agent-skills";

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
  // The skill section is rendered by the same loader the running host uses, so this is what an Executor would get.
  const entry = config.entries.find((candidate) => candidate.entryId === "skills");
  const loaded = await loadSkills({ agentSkillsDir: SKILLS_DIR, ...(entry === undefined ? {} : { config: entry.settings as never }) });
  console.log("\n== executor skills ==\n");
  const lines = describeSkills(loaded);
  if (lines.length === 0) console.log("(none)");
  for (const line of lines) console.log(line);
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(`pivot: ${error.message}`);
  process.exitCode = CONFIG_EXIT_CODE;
}
