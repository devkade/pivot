import { CONFIG_EXIT_CODE, ConfigError, loadPivotConfig } from "./config.ts";
import { loadInstructionsFromConfig } from "./instructions.ts";
import { AGENT_DIR, BOT_DIR } from "./paths.ts";

// Prints the composed text each role would get, from the same function the host starts with (ADR 0013). Offline: it
// reads only the files under BOT_DIR and the settings file's own model ids, and builds no plugin and no model.
try {
  const config = await loadPivotConfig();
  const result = await loadInstructionsFromConfig(config, { botDir: BOT_DIR, agentDir: AGENT_DIR });
  console.log("== files ==");
  if (result.files.length === 0) console.log("(none)");
  for (const file of result.files) console.log(`${file.path}: ${file.chars} chars`);
  console.log("\n== main ==\n");
  console.log(result.main);
  console.log("\n== executor ==\n");
  console.log(result.executor);
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(`pivot: ${error.message}`);
  process.exitCode = CONFIG_EXIT_CODE;
}
